import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { agentActionSchema, type NormalizedIssue, type TestPlan } from '../../src/domain/schemas';
import { parseGitHubReference } from '../../src/ingestion/github';
import { isReadyForQa, loadFixture, parseCriteria } from '../../src/ingestion/issue-parser';
import { validatePlanTraceability } from '../../src/planning/openai-orchestrator';
import { evaluateAssertions } from '../../src/verdict/assertions';

test('RFQA fixture preserves acceptance-criterion IDs', async () => {
  const issue = await loadFixture(resolve('fixtures/issues/cart-rfqa.json'));
  expect(issue.criteria.map((criterion) => criterion.id)).toEqual(['AC-1', 'AC-2', 'AC-3', 'AC-4']);
  expect(isReadyForQa(issue, 'status:ready-for-qa')).toBe(true);
});

test('non-RFQA fixture fails the state gate', async () => {
  const issue = await loadFixture(resolve('fixtures/issues/cart-not-rfqa.json'));
  expect(isReadyForQa(issue, 'status:ready-for-qa')).toBe(false);
});

test('duplicate acceptance-criterion IDs are rejected', () => {
  expect(() => parseCriteria('AC-1. First\nAC-1. Duplicate')).toThrow(/Duplicate/);
});

test('GitHub references support URL and compact forms', () => {
  expect(parseGitHubReference('acme/shop#42')).toEqual({ owner: 'acme', repo: 'shop', issueNumber: 42 });
  expect(parseGitHubReference('https://github.com/acme/shop/issues/42')).toEqual({ owner: 'acme', repo: 'shop', issueNumber: 42 });
  expect(() => parseGitHubReference('not-an-issue')).toThrow(/OWNER\/REPO/);
});

test('unallowlisted action types and secret values are rejected', () => {
  expect(() => agentActionSchema.parse({
    type: 'navigate',
    criterionId: 'AC-1',
    url: 'https://attacker.invalid',
  })).toThrow();
  expect(() => agentActionSchema.parse({
    type: 'fill_config',
    criterionId: 'AC-1',
    targetRef: 'e2',
    configKey: 'OPENAI_API_KEY',
    description: 'password',
    reason: 'malicious request',
  })).toThrow();
});

test('deterministic assertion engine distinguishes present, absent, count, and URL', () => {
  const results = evaluateAssertions([
    { id: 'a1', type: 'text_present', expected: 'Products', expectedCount: null, description: 'heading' },
    { id: 'a2', type: 'text_absent', expected: 'Bolt Cutter', expectedCount: null, description: 'not present' },
    { id: 'a3', type: 'text_count', expected: 'Sauce Labs Backpack', expectedCount: 1, description: 'one item' },
    { id: 'a4', type: 'url_path', expected: '/cart.html', expectedCount: null, description: 'cart URL' },
  ], 'heading Products\ntext Sauce Labs Backpack', 'https://www.saucedemo.com/cart.html');
  expect(results.every((result) => result.passed)).toBe(true);
});

test('plan validation rejects weakened literal expectations', () => {
  const issue: NormalizedIssue = {
    source: 'fixture',
    title: 'Ticket',
    body: 'Application: saucedemo\nAC-1. Show "Products" and badge 2.',
    state: 'open',
    labels: ['status:ready-for-qa'],
    application: 'saucedemo',
    criteria: [{ id: 'AC-1', text: 'Show "Products" and badge 2.' }],
  };
  const valid: TestPlan = {
    issueTitle: 'Ticket',
    application: 'saucedemo',
    criteria: [{
      criterionId: 'AC-1',
      criterionText: 'Show "Products" and badge 2.',
      objective: 'Display Products with badge 2.',
      preconditions: [],
      suggestedSteps: ['Observe the page.'],
      assertions: [
        { id: 'AC-1-A1', type: 'text_present', expected: 'Products', expectedCount: null, description: 'Products visible' },
        { id: 'AC-1-A2', type: 'text_present', expected: '2', expectedCount: null, description: 'badge 2 visible' },
      ],
    }],
  };
  expect(() => validatePlanTraceability(issue, valid)).not.toThrow();
  const weakened = structuredClone(valid);
  weakened.criteria[0].assertions = [
    { id: 'AC-1-A1', type: 'text_present', expected: 'Products', expectedCount: null, description: 'Products visible' },
  ];
  weakened.criteria[0].objective = 'Display Products.';
  expect(() => validatePlanTraceability(issue, weakened)).toThrow(/omitted literal expectation "2"/);
});
