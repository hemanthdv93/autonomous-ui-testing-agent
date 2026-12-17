import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mock } from 'node:test';
import { executeRun } from '../src/agent/runner';
import { PlaywrightCliBrowser, type BrowserObservation } from '../src/browser/playwright-cli';
import { loadConfig } from '../src/config';
import type { AgentAction, NormalizedIssue, TestPlan } from '../src/domain/schemas';
import { OpenAIOrchestrator, type ActionDecisionInput } from '../src/planning/openai-orchestrator';

const criterion = {
  id: 'AC-1',
  text: 'When the cart is opened, "Sauce Labs Bike Light" appears with quantity 1.',
};

const issue: NormalizedIssue = {
  source: 'fixture',
  title: 'Cart popup recovery',
  body: criterion.text,
  state: 'open',
  labels: ['status:ready-for-qa'],
  application: 'saucedemo',
  criteria: [criterion],
};

const plan: TestPlan = {
  issueTitle: issue.title,
  application: issue.application,
  criteria: [{
    criterionId: criterion.id,
    criterionText: criterion.text,
    objective: 'Open the cart and check the bike light quantity.',
    preconditions: [],
    suggestedSteps: ['Open the cart.'],
    assertions: [{
      id: 'bike-light-quantity',
      type: 'cart_row_quantity',
      productName: 'Sauce Labs Bike Light',
      expected: '1',
      description: 'The bike light cart row has quantity 1.',
    }],
  }],
};

const cart = `
  <main>
    <div role="group">
      <div>QTY</div>
      <div>Description</div>
      <div role="group">
        <div>1</div>
        <div role="group"><div>Sauce Labs Bike Light</div></div>
      </div>
    </div>
  </main>
`;

for (const scenario of [
  {
    title: 'dismisses Cart help and continues to a passing cart check',
    popup: `<dialog open aria-label="Cart help">
      <button onclick="this.closest('dialog').close()">Dismiss cart help</button>
    </dialog>`,
    expectedStatus: 'PASS',
  },
  {
    title: 'blocks at an unfamiliar confirmation without clicking it',
    popup: `<div role="alertdialog" aria-label="Confirm purchase">
      <button onclick="location.href='/confirmed'">Confirm</button>
    </div>`,
    expectedStatus: 'BLOCKED',
  },
]) {
  test(scenario.title, async ({ page }, testInfo) => {
    const requestedPaths: string[] = [];
    const baseUrl = 'https://example.test';
    await page.route(`${baseUrl}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      requestedPaths.push(path);
      const body = path === '/inventory.html'
        ? `<a href="/cart.html">Cart, 1 item</a>${scenario.popup}`
        : cart;
      await route.fulfill({ contentType: 'text/html', body });
    });

    // Use real Chromium snapshots and ref-based clicks through Playwright Test.
    // Stub the CLI process boundary and model so the test needs no external services.
    mock.method(PlaywrightCliBrowser.prototype, 'open', async () => { await page.goto(`${baseUrl}/inventory.html`); });
    mock.method(PlaywrightCliBrowser.prototype, 'snapshot', async (): Promise<BrowserObservation> => {
      const snapshot = await page.ariaSnapshot({ mode: 'ai' });
      return {
        snapshot,
        currentUrl: page.url(),
        refs: new Set([...snapshot.matchAll(/\[ref=(e\d+)\]/g)].map((match) => match[1])),
        hash: snapshot,
      };
    });
    mock.method(PlaywrightCliBrowser.prototype, 'click', async (ref: string) => {
      await page.locator(`aria-ref=${ref}`).click();
    });
    mock.method(PlaywrightCliBrowser.prototype, 'screenshot', async (path: string) => { await page.screenshot({ path }); });
    mock.method(PlaywrightCliBrowser.prototype, 'startTracing', async () => {});
    mock.method(PlaywrightCliBrowser.prototype, 'stopTracing', async () => []);
    mock.method(PlaywrightCliBrowser.prototype, 'close', async () => {});
    mock.method(OpenAIOrchestrator.prototype, 'createPlan', async () => plan);
    const decide = mock.method(OpenAIOrchestrator.prototype, 'decide', async (input: ActionDecisionInput): Promise<AgentAction> => {
      expect(input.snapshot).not.toMatch(/- (?:dialog|alertdialog)\b/);
      if (new URL(input.currentUrl).pathname === '/cart.html') {
        return { type: 'finish_criterion', criterionId: criterion.id, outcome: 'ready_for_assertion', summary: 'The cart is open.' };
      }
      const cartRef = input.snapshot.match(/link "Cart, 1 item".*?\[ref=(e\d+)\]/)?.[1];
      if (!cartRef) throw new Error('The cart link was absent from the fresh snapshot.');
      return { type: 'click', criterionId: criterion.id, targetRef: cartRef, description: 'Cart', reason: 'Open the cart.' };
    });

    try {
      const config = loadConfig({
        demoBaseUrl: `${baseUrl}/`,
        evidenceRoot: testInfo.outputPath('evidence'),
        openaiApiKey: 'local-test-api-key',
        demoUsername: 'local-test-username',
        demoPassword: 'local-test-password',
        headless: true,
      });
      const outcome = await executeRun(issue, config);
      const report = await readFile(outcome.reportMarkdown, 'utf8');
      expect(outcome.status, report).toBe(scenario.expectedStatus);
      if (scenario.expectedStatus === 'PASS') {
        expect(requestedPaths).toContain('/cart.html');
        expect(decide.mock.callCount()).toBe(2);
        expect(report).toContain('Cart row quantity was "1".');
      } else {
        expect(requestedPaths).not.toContain('/cart.html');
        expect(requestedPaths).not.toContain('/confirmed');
        expect(decide.mock.callCount()).toBe(0);
        expect(report).toContain('An unrecognized dialog appeared.');
      }
    } finally {
      mock.restoreAll();
    }
  });
}
