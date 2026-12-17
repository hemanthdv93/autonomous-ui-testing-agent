import OpenAI from 'openai';
import type { FunctionTool } from 'openai/resources/responses/responses';
import type { AppConfig } from '../config';
import {
  agentActionSchema,
  plannedAssertionTypes,
  testPlanSchema,
  type AgentAction,
  type NormalizedIssue,
  type PlannedCriterion,
  type TestPlan,
  type TokenUsageRecord,
} from '../domain/schemas';
import { ACTION_INSTRUCTIONS, actionInput, PLANNER_INSTRUCTIONS, plannerInput } from './prompts';

const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['issueTitle', 'application', 'criteria'],
  properties: {
    issueTitle: { type: 'string' },
    application: { type: 'string' },
    criteria: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['criterionId', 'criterionText', 'objective', 'preconditions', 'suggestedSteps', 'assertions'],
        properties: {
          criterionId: { type: 'string' },
          criterionText: { type: 'string' },
          objective: { type: 'string' },
          preconditions: { type: 'array', items: { type: 'string' } },
          suggestedSteps: { type: 'array', minItems: 1, items: { type: 'string' } },
          assertions: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'type', 'expected', 'expectedCount', 'productName', 'description'],
              properties: {
                id: { type: 'string' },
                type: { type: 'string', enum: plannedAssertionTypes },
                expected: { type: 'string' },
                expectedCount: { type: ['integer', 'null'], minimum: 0 },
                productName: { type: ['string', 'null'] },
                description: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
} as const;

const commonFields = {
  criterionId: { type: 'string', description: 'The exact active AC ID.' },
  reason: { type: 'string', description: 'One short observable reason for this action.' },
};

const ACTION_TOOLS: FunctionTool[] = [
  {
    type: 'function',
    name: 'click',
    description: 'Click one element from the latest accessibility snapshot.',
    strict: true,
    parameters: {
      type: 'object', additionalProperties: false,
      required: ['criterionId', 'targetRef', 'description', 'reason'],
      properties: {
        ...commonFields,
        targetRef: { type: 'string', pattern: '^e[0-9]+$' },
        description: { type: 'string' },
      },
    },
  },
  {
    type: 'function',
    name: 'fill_config',
    description: 'Fill a field with an allowlisted configured value without exposing the value.',
    strict: true,
    parameters: {
      type: 'object', additionalProperties: false,
      required: ['criterionId', 'targetRef', 'configKey', 'description', 'reason'],
      properties: {
        ...commonFields,
        targetRef: { type: 'string', pattern: '^e[0-9]+$' },
        configKey: { type: 'string', enum: ['DEMO_USERNAME', 'DEMO_PASSWORD'] },
        description: { type: 'string' },
      },
    },
  },
  {
    type: 'function',
    name: 'press',
    description: 'Press one allowlisted navigation key.',
    strict: true,
    parameters: {
      type: 'object', additionalProperties: false,
      required: ['criterionId', 'key', 'reason'],
      properties: {
        ...commonFields,
        key: { type: 'string', enum: ['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] },
      },
    },
  },
  {
    type: 'function',
    name: 'go_back',
    description: 'Go back once in the current browser session.',
    strict: true,
    parameters: {
      type: 'object', additionalProperties: false,
      required: ['criterionId', 'reason'],
      properties: commonFields,
    },
  },
  {
    type: 'function',
    name: 'finish_criterion',
    description: 'Signal that deterministic assertions can run, or that the criterion is blocked.',
    strict: true,
    parameters: {
      type: 'object', additionalProperties: false,
      required: ['criterionId', 'outcome', 'summary'],
      properties: {
        criterionId: { type: 'string' },
        outcome: { type: 'string', enum: ['ready_for_assertion', 'blocked'] },
        summary: { type: 'string' },
      },
    },
  },
];

const PRICE_PER_MILLION: Record<string, { input: number; output: number }> = {
  'gpt-6-luna': { input: 0.10, output: 0.50 },
  'gpt-6.1-terra': { input: 1.00, output: 5.00 },
};

function estimateCost(model: string, inputTokens: number, outputTokens: number): number | undefined {
  const price = PRICE_PER_MILLION[model];
  if (!price) return undefined;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

function literalExpectations(text: string): string[] {
  const quoted = [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const numbers = [...text.matchAll(/\b\d+\b/g)].map((match) => match[0]);
  return [...new Set([...quoted, ...numbers])];
}

function isExplicitCountExpectation(text: string, literal: string): boolean {
  const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:appears?|occurs?|listed|shown)\\s+${escaped}\\s+times|${escaped}\\s+(?:times|occurrences?)`, 'i').test(text);
}

function assertionCoversLiteral(criterionText: string, assertions: PlannedCriterion['assertions'], literal: string): boolean {
  const normalized = literal.toLocaleLowerCase();
  const numeric = Number(literal);
  if (!Number.isInteger(numeric)) {
    return assertions.some((assertion) => assertion.expected.toLocaleLowerCase() === normalized
      || (assertion.type === 'cart_row_quantity' && assertion.productName?.toLocaleLowerCase() === normalized));
  }
  const numericToken = new RegExp(`(^|\\D)${literal}(\\D|$)`);
  if (assertions.some((assertion) => numericToken.test(assertion.expected))) return true;
  return isExplicitCountExpectation(criterionText, literal)
    && assertions.some((assertion) => assertion.type === 'text_count' && assertion.expectedCount === numeric);
}

function validateScopedBadgeAssertions(criterionText: string, assertions: PlannedCriterion['assertions']): void {
  if (!/\bbadge\b/i.test(criterionText)) return;
  for (const literal of [...criterionText.matchAll(/\b\d+\b/g)].map((match) => match[0])) {
    const numericToken = new RegExp(`(^|\\D)${literal}(\\D|$)`);
    const candidates = assertions.filter((assertion) => numericToken.test(assertion.expected));
    if (!candidates.some((assertion) => assertion.type === 'accessible_name_prefix')) {
      throw new Error(`Badge expectation "${literal}" must use accessible_name_prefix with its containing control name.`);
    }
  }
}

function validateCartQuantityAssertions(criterionText: string, assertions: PlannedCriterion['assertions']): void {
  const match = criterionText.match(/\bquantity\s+(\d+)(\s+each\b)?/i);
  if (!match) return;
  const expectedQuantity = match[1];
  const products = [...new Set([...criterionText.matchAll(/"([^"]+)"/g)].map((item) => item[1]))];
  if (products.length !== 1 && !match[2]) return;
  for (const product of products) {
    const covered = assertions.some((assertion) => assertion.type === 'cart_row_quantity'
      && assertion.productName?.toLocaleLowerCase() === product.toLocaleLowerCase()
      && assertion.expected === expectedQuantity);
    if (!covered) {
      throw new Error(`Quantity ${expectedQuantity} for "${product}" must use a cart_row_quantity assertion.`);
    }
  }
}

export function validatePlanTraceability(issue: NormalizedIssue, plan: TestPlan): void {
  if (plan.issueTitle !== issue.title) throw new Error('Plan changed the issue title.');
  if (plan.application !== issue.application) throw new Error('Plan changed the application key.');
  const expectedIds = issue.criteria.map((criterion) => criterion.id);
  const actualIds = plan.criteria.map((criterion) => criterion.criterionId);
  if (JSON.stringify(expectedIds) !== JSON.stringify(actualIds)) {
    throw new Error(`Plan criterion IDs do not match the issue: expected ${expectedIds.join(', ')}.`);
  }
  const assertionIds = new Set<string>();
  for (let index = 0; index < issue.criteria.length; index += 1) {
    const source = issue.criteria[index];
    const planned = plan.criteria[index];
    if (planned.criterionText !== source.text) {
      throw new Error(`Plan changed the text of ${source.id}.`);
    }
    for (const literal of literalExpectations(source.text)) {
      if (!assertionCoversLiteral(source.text, planned.assertions, literal)) {
        throw new Error(`Assertions for ${source.id} omitted literal expectation "${literal}".`);
      }
    }
    validateScopedBadgeAssertions(source.text, planned.assertions);
    validateCartQuantityAssertions(source.text, planned.assertions);
    for (const assertion of planned.assertions) {
      if (assertionIds.has(assertion.id)) throw new Error(`Duplicate assertion ID: ${assertion.id}`);
      assertionIds.add(assertion.id);
    }
  }
}

export interface ActionDecisionInput {
  issueTitle: string;
  plan: TestPlan;
  criterion: PlannedCriterion;
  snapshot: string;
  currentUrl: string;
  actionHistory: string[];
  recoveryNote?: string;
}

export class OpenAIOrchestrator {
  private readonly client: OpenAI;
  readonly usage: TokenUsageRecord[] = [];
  fallbackUsed = false;
  fallbackReasons: string[] = [];

  constructor(private readonly config: AppConfig) {
    if (!config.openaiApiKey) throw new Error('OPENAI_API_KEY is required for live planning.');
    this.client = new OpenAI({ apiKey: config.openaiApiKey });
  }

  async createPlan(issue: NormalizedIssue): Promise<TestPlan> {
    const failures: string[] = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        return await this.requestPlan(issue, this.config.primaryModel);
      } catch (error) {
        failures.push(`primary attempt ${attempt}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.fallbackUsed = true;
    this.fallbackReasons.push('Primary model could not produce a traceable plan after two attempts.');
    try {
      return await this.requestPlan(issue, this.config.fallbackModel);
    } catch (error) {
      failures.push(`fallback: ${error instanceof Error ? error.message : String(error)}`);
      throw new Error(`No model produced a valid plan. ${failures.join(' | ')}`);
    }
  }

  async decide(input: ActionDecisionInput, forceFallback = false): Promise<AgentAction> {
    if (forceFallback) {
      this.fallbackUsed = true;
      this.fallbackReasons.push(input.recoveryNote ?? `Recovery requested for ${input.criterion.criterionId}.`);
      return this.requestAction(input, this.config.fallbackModel);
    }
    const failures: string[] = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        return await this.requestAction(input, this.config.primaryModel);
      } catch (error) {
        failures.push(`primary attempt ${attempt}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.fallbackUsed = true;
    this.fallbackReasons.push(`Primary model returned invalid actions twice for ${input.criterion.criterionId}.`);
    try {
      return await this.requestAction(input, this.config.fallbackModel);
    } catch (error) {
      failures.push(`fallback: ${error instanceof Error ? error.message : String(error)}`);
      throw new Error(`No model produced a valid action. ${failures.join(' | ')}`);
    }
  }

  estimatedCostUsd(): number {
    return this.usage.reduce((sum, entry) => sum + (entry.estimatedCostUsd ?? 0), 0);
  }

  private recordUsage(model: string, purpose: 'planning' | 'action', response: OpenAI.Responses.Response): void {
    const inputTokens = response.usage?.input_tokens ?? 0;
    const outputTokens = response.usage?.output_tokens ?? 0;
    this.usage.push({
      model,
      purpose,
      inputTokens,
      outputTokens,
      estimatedCostUsd: estimateCost(model, inputTokens, outputTokens),
    });
  }

  private async requestPlan(issue: NormalizedIssue, model: string): Promise<TestPlan> {
    const response = await this.client.responses.create({
      model,
      reasoning: { effort: this.config.planningEffort },
      instructions: PLANNER_INSTRUCTIONS,
      input: plannerInput(issue),
      text: {
        format: {
          type: 'json_schema',
          name: 'runtime_test_plan',
          strict: true,
          schema: PLAN_SCHEMA,
        },
      },
      max_output_tokens: 4_000,
      store: false,
    }, { timeout: this.config.modelRequestTimeoutMs });
    this.recordUsage(model, 'planning', response);
    if (!response.output_text) throw new Error('Model returned no plan text.');
    const plan = testPlanSchema.parse(JSON.parse(response.output_text));
    validatePlanTraceability(issue, plan);
    return plan;
  }

  private async requestAction(input: ActionDecisionInput, model: string): Promise<AgentAction> {
    const response = await this.client.responses.create({
      model,
      reasoning: { effort: this.config.actionEffort },
      instructions: ACTION_INSTRUCTIONS,
      input: actionInput(input),
      tools: ACTION_TOOLS,
      tool_choice: 'required',
      parallel_tool_calls: false,
      max_output_tokens: 800,
      store: false,
    }, { timeout: this.config.modelRequestTimeoutMs });
    this.recordUsage(model, 'action', response);
    const calls = response.output.filter((item) => item.type === 'function_call');
    if (calls.length !== 1) throw new Error(`Expected one function call, received ${calls.length}.`);
    const call = calls[0];
    const parsed = agentActionSchema.parse({
      type: call.name,
      ...JSON.parse(call.arguments),
    });
    if (parsed.criterionId !== input.criterion.criterionId) {
      throw new Error(`Action referenced ${parsed.criterionId}; active criterion is ${input.criterion.criterionId}.`);
    }
    return parsed;
  }
}
