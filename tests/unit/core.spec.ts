import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { agentActionSchema, plannedAssertionSchema, type NormalizedIssue, type PlannedAssertion, type TestPlan } from '../../src/domain/schemas';
import { parseGitHubReference } from '../../src/ingestion/github';
import { isReadyForQa, loadFixture, parseCriteria } from '../../src/ingestion/issue-parser';
import { validatePlanTraceability } from '../../src/planning/openai-orchestrator';
import { evaluateAssertions, observableTexts } from '../../src/verdict/assertions';
import { waitForStableAssertions } from '../../src/verdict/stability';
import { assertCredentialFillAllowed } from '../../src/browser/credential-policy';
import { loadConfig } from '../../src/config';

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

test('text assertions use exact accessibility values instead of snapshot substrings', () => {
  const snapshot = [
    '- generic [ref=e1]: Products',
    '- text: $29.99',
    '- button "Add to cart" [ref=e2]',
    '- generic: 2',
    '- link "Sauce Labs Backpack" [ref=e3]',
  ].join('\n');
  expect(observableTexts(snapshot)).toEqual([
    'Products',
    '$29.99',
    'Add to cart',
    '2',
    'Sauce Labs Backpack',
  ]);
  const results = evaluateAssertions([
    { id: 'exact', type: 'text_present', expected: '2', description: 'badge' },
    { id: 'substring', type: 'text_present', expected: '29', description: 'must not match price substring' },
    { id: 'ref', type: 'text_present', expected: 'e2', description: 'must not match a ref' },
    { id: 'badge-prefix', type: 'accessible_name_prefix', expected: 'Cart, 2', description: 'scoped badge' },
  ], snapshot, 'https://www.saucedemo.com/inventory.html');
  expect(results.map((result) => result.passed)).toEqual([true, false, false, false]);

  const badgeResults = evaluateAssertions([
    { id: 'one', type: 'accessible_name_prefix', expected: 'Cart, 1', description: 'one item' },
    { id: 'ten', type: 'accessible_name_prefix', expected: 'Cart, 10', description: 'ten items' },
  ], '- button "Cart, 1 items" [ref=e4]', 'https://www.saucedemo.com/cart.html');
  expect(badgeResults.map((result) => result.passed)).toEqual([true, false]);
});

test('cart quantities match the named rows even when unrelated text preserves the global count', () => {
  const snapshot = [
    '- main:',
    '  - generic:',
    '    - generic: QTY',
    '    - generic: Description',
    '    - generic:',
    '      - generic: "1"',
    '      - generic:',
    '        - button "View details for Sauce Labs Backpack":',
    '          - generic: Sauce Labs Backpack',
    '    - generic:',
    '      - generic: "2"',
    '      - generic:',
    '        - button "View details for Sauce Labs Bike Light":',
    '          - generic: Sauce Labs Bike Light',
    '  - generic: "1"',
  ].join('\n');
  const cartUrl = 'https://www.saucedemo.com/cart.html';
  const quantities: PlannedAssertion[] = ['Sauce Labs Backpack', 'Sauce Labs Bike Light'].map((productName) => ({
    id: productName,
    type: 'cart_row_quantity',
    productName,
    expected: '1',
    description: 'Verify the quantity in the named product row.',
  }));

  const originalChecks: PlannedAssertion[] = [
    ...quantities.map((assertion): PlannedAssertion => ({
      id: assertion.id,
      type: 'text_present',
      expected: assertion.productName!,
      description: 'Verify product presence.',
    })),
    { id: 'count', type: 'text_count', expected: '1', expectedCount: 2, description: 'Count quantities on the page.' },
  ];
  expect(evaluateAssertions(originalChecks, snapshot, cartUrl).every((result) => result.passed)).toBe(true);
  const results = evaluateAssertions(quantities, snapshot, cartUrl);
  expect(results.map((result) => result.passed)).toEqual([true, false]);
  expect(results[1].observed).toBe('Cart row quantity was "2".');

  const correctSnapshot = snapshot.replace('      - generic: "2"', '      - generic: "1"');
  expect(evaluateAssertions(quantities, correctSnapshot, cartUrl).every((result) => result.passed)).toBe(true);
  expect(plannedAssertionSchema.safeParse({ ...quantities[0], productName: null }).success).toBe(false);
});

test('assertions require stable consecutive observations', async () => {
  const assertion = [{ id: 'a1', type: 'text_present' as const, expected: 'Ready', description: 'ready state' }];
  let clock = 0;
  const observations = [
    { snapshot: 'text Loading', currentUrl: 'https://example.test/' },
    { snapshot: 'text Ready', currentUrl: 'https://example.test/' },
    { snapshot: 'text Ready', currentUrl: 'https://example.test/' },
  ];
  let index = 1;
  const outcome = await waitForStableAssertions(
    assertion,
    observations[0],
    async () => observations[Math.min(index++, observations.length - 1)],
    {
      timeoutMs: 10,
      pollMs: 1,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    },
  );
  expect(outcome.state).toBe('PASS');
  expect(outcome.sampleCount).toBe(3);
});

test('a stable mismatch becomes fail only after the assertion window', async () => {
  const assertion = [{ id: 'a1', type: 'text_present' as const, expected: 'Ready', description: 'ready state' }];
  let clock = 0;
  const observation = { snapshot: 'text Loading', currentUrl: 'https://example.test/' };
  const outcome = await waitForStableAssertions(
    assertion,
    observation,
    async () => observation,
    {
      timeoutMs: 3,
      pollMs: 1,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    },
  );
  expect(outcome.state).toBe('FAIL');
  expect(clock).toBeGreaterThanOrEqual(3);
});

test('credential handles are scoped to their named login fields and one use', () => {
  const config = loadConfig({
    demoBaseUrl: 'https://www.saucedemo.com/',
    demoUsername: 'configured-user',
    demoPassword: 'configured-password',
  });
  const observation = {
    currentUrl: 'https://www.saucedemo.com/',
    snapshot: '- textbox "Username" [ref=e2]\n- textbox "Password" [ref=e3]',
    refs: new Set(['e2', 'e3']),
    hash: 'observation-hash',
  };
  expect(() => assertCredentialFillAllowed('DEMO_USERNAME', 'e2', observation, config, new Set())).not.toThrow();
  expect(() => assertCredentialFillAllowed('DEMO_PASSWORD', 'e2', observation, config, new Set())).toThrow(/Password textbox/);
  expect(() => assertCredentialFillAllowed(
    'DEMO_USERNAME',
    'e2',
    { ...observation, currentUrl: 'https://www.saucedemo.com/inventory.html' },
    config,
    new Set(),
  )).toThrow(/login page/);
  expect(() => assertCredentialFillAllowed(
    'DEMO_USERNAME',
    'e2',
    observation,
    config,
    new Set(['DEMO_USERNAME'] as const),
  )).toThrow(/already been filled/);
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
        { id: 'AC-1-A2', type: 'accessible_name_prefix', expected: 'Cart, 2', expectedCount: null, description: 'badge 2 visible' },
      ],
    }],
  };
  expect(() => validatePlanTraceability(issue, valid)).not.toThrow();
  const mentionedOnlyOutsideAssertions = structuredClone(valid);
  mentionedOnlyOutsideAssertions.criteria[0].assertions = [
    { id: 'AC-1-A1', type: 'text_present', expected: 'Products', expectedCount: null, description: 'Products visible with badge 2' },
  ];
  mentionedOnlyOutsideAssertions.criteria[0].objective = 'Display Products with badge 2.';
  mentionedOnlyOutsideAssertions.criteria[0].suggestedSteps = ['Observe badge 2.'];
  expect(() => validatePlanTraceability(issue, mentionedOnlyOutsideAssertions)).toThrow(/Assertions.*"2"/);
  const unscopedBadge = structuredClone(valid);
  unscopedBadge.criteria[0].assertions[1].type = 'text_present';
  unscopedBadge.criteria[0].assertions[1].expected = '2';
  expect(() => validatePlanTraceability(issue, unscopedBadge)).toThrow(/accessible_name_prefix/);

  const quantityIssue: NormalizedIssue = {
    ...issue,
    body: 'Application: saucedemo\nAC-1. "A" and "B" appear with quantity 1 each.',
    criteria: [{ id: 'AC-1', text: '"A" and "B" appear with quantity 1 each.' }],
  };
  const quantityPlan: TestPlan = {
    issueTitle: 'Ticket',
    application: 'saucedemo',
    criteria: [{
      criterionId: 'AC-1',
      criterionText: '"A" and "B" appear with quantity 1 each.',
      objective: 'Verify quantities.',
      preconditions: [],
      suggestedSteps: ['Observe both items.'],
      assertions: [
        { id: 'q1', type: 'text_present', expected: 'A', description: 'A visible' },
        { id: 'q2', type: 'text_present', expected: 'B', description: 'B visible' },
        { id: 'q3', type: 'text_present', expected: '1', description: 'first quantity' },
        { id: 'q4', type: 'text_present', expected: '1', description: 'second quantity' },
      ],
    }],
  };
  expect(() => validatePlanTraceability(quantityIssue, quantityPlan)).toThrow(/cart_row_quantity/);
  quantityPlan.criteria[0].assertions = [
    { id: 'q1', type: 'text_present', expected: 'A', description: 'A visible' },
    { id: 'q2', type: 'text_present', expected: 'B', description: 'B visible' },
    { id: 'q3', type: 'text_count', expected: '1', expectedCount: 2, description: 'both quantities' },
  ];
  expect(() => validatePlanTraceability(quantityIssue, quantityPlan)).toThrow(/cart_row_quantity/);
  quantityPlan.criteria[0].assertions = [
    { id: 'q1', type: 'cart_row_quantity', productName: 'A', expected: '1', description: 'quantity in A row' },
    { id: 'q2', type: 'cart_row_quantity', productName: 'B', expected: '1', description: 'quantity in B row' },
  ];
  expect(() => validatePlanTraceability(quantityIssue, quantityPlan)).not.toThrow();
  const weakened = structuredClone(valid);
  weakened.criteria[0].assertions = [
    { id: 'AC-1-A1', type: 'text_present', expected: 'Products', expectedCount: null, description: 'Products visible' },
  ];
  weakened.criteria[0].objective = 'Display Products.';
  expect(() => validatePlanTraceability(issue, weakened)).toThrow(/omitted literal expectation "2"/);
});
