import { z } from 'zod';

export const criterionSchema = z.object({
  id: z.string().regex(/^AC-\d+$/),
  text: z.string().min(1),
});

export const normalizedIssueSchema = z.object({
  source: z.enum(['github', 'fixture']),
  number: z.number().int().positive().optional(),
  title: z.string().min(1),
  body: z.string().min(1),
  state: z.string().min(1),
  labels: z.array(z.string()),
  htmlUrl: z.string().min(1).optional(),
  application: z.string().min(1),
  criteria: z.array(criterionSchema).min(1),
});

export const plannedAssertionTypes = [
  'text_present', 'text_absent', 'text_count', 'accessible_name_prefix', 'url_path', 'cart_row_quantity',
] as const;

export const plannedAssertionSchema = z.object({
  id: z.string().min(1),
  type: z.enum(plannedAssertionTypes),
  expected: z.string().min(1),
  expectedCount: z.number().int().nonnegative().nullable().optional(),
  productName: z.string().trim().min(1).nullable().optional(),
  description: z.string().min(1),
}).refine(
  (assertion) => assertion.type !== 'cart_row_quantity'
    || (Boolean(assertion.productName) && /^\d+$/.test(assertion.expected)),
  'cart_row_quantity requires a productName and a whole-number quantity in expected.',
);

export const plannedCriterionSchema = z.object({
  criterionId: z.string().regex(/^AC-\d+$/),
  criterionText: z.string().min(1),
  objective: z.string().min(1),
  preconditions: z.array(z.string()),
  suggestedSteps: z.array(z.string().min(1)).min(1),
  assertions: z.array(plannedAssertionSchema).min(1),
});

export const testPlanSchema = z.object({
  issueTitle: z.string().min(1),
  application: z.string().min(1),
  criteria: z.array(plannedCriterionSchema).min(1),
});

export const agentActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('click'),
    criterionId: z.string(),
    targetRef: z.string().regex(/^e\d+$/),
    description: z.string().min(1),
    reason: z.string().min(1),
  }),
  z.object({
    type: z.literal('fill_config'),
    criterionId: z.string(),
    targetRef: z.string().regex(/^e\d+$/),
    configKey: z.enum(['DEMO_USERNAME', 'DEMO_PASSWORD']),
    description: z.string().min(1),
    reason: z.string().min(1),
  }),
  z.object({
    type: z.literal('press'),
    criterionId: z.string(),
    key: z.enum(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']),
    reason: z.string().min(1),
  }),
  z.object({
    type: z.literal('go_back'),
    criterionId: z.string(),
    reason: z.string().min(1),
  }),
  z.object({
    type: z.literal('finish_criterion'),
    criterionId: z.string(),
    outcome: z.enum(['ready_for_assertion', 'blocked']),
    summary: z.string().min(1),
  }),
]);

export const criterionResultSchema = z.object({
  criterionId: z.string(),
  status: z.enum(['PASS', 'FAIL', 'BLOCKED']),
  expected: z.array(z.string()),
  observed: z.array(z.string()),
  lastAction: z.string().optional(),
  evidence: z.array(z.string()),
  reason: z.string(),
});

export type Criterion = z.infer<typeof criterionSchema>;
export type NormalizedIssue = z.infer<typeof normalizedIssueSchema>;
export type PlannedAssertion = z.infer<typeof plannedAssertionSchema>;
export type PlannedCriterion = z.infer<typeof plannedCriterionSchema>;
export type TestPlan = z.infer<typeof testPlanSchema>;
export type AgentAction = z.infer<typeof agentActionSchema>;
export type CriterionResult = z.infer<typeof criterionResultSchema>;

export type RunStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED_NOT_RFQA';

export interface AssertionResult {
  assertionId: string;
  passed: boolean;
  expected: string;
  observed: string;
}

export interface TokenUsageRecord {
  model: string;
  purpose: 'planning' | 'action';
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd?: number;
}
