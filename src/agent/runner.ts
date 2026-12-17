import type { AppConfig } from '../config';
import type {
  AgentAction,
  CriterionResult,
  NormalizedIssue,
  PlannedCriterion,
  RunStatus,
} from '../domain/schemas';
import { EvidenceWriter, type RunReport } from '../evidence/writer';
import { isReadyForQa } from '../ingestion/issue-parser';
import { OpenAIOrchestrator } from '../planning/openai-orchestrator';
import { PlaywrightCliBrowser, type BrowserObservation } from '../browser/playwright-cli';
import { assertCredentialFillAllowed, type CredentialConfigKey } from '../browser/credential-policy';
import { inspectPopup } from '../browser/popup-policy';
import { waitForStableAssertions } from '../verdict/stability';

export interface RunOptions {
  dryRun?: boolean;
}

export interface RunOutcome {
  status: RunStatus;
  runId: string;
  reportJson: string;
  reportMarkdown: string;
}

function actionSignature(action: AgentAction): string {
  switch (action.type) {
    case 'click': return `click:${action.targetRef}`;
    case 'fill_config': return `fill_config:${action.targetRef}:${action.configKey}`;
    case 'press': return `press:${action.key}`;
    case 'go_back': return 'go_back';
    case 'finish_criterion': return `finish:${action.outcome}`;
  }
}

function expectedDescriptions(criterion: PlannedCriterion): string[] {
  return criterion.assertions.map((assertion) => assertion.description);
}

function blockedResult(criterion: PlannedCriterion, reason: string, lastAction?: string): CriterionResult {
  return {
    criterionId: criterion.criterionId,
    status: 'BLOCKED',
    expected: expectedDescriptions(criterion),
    observed: [],
    lastAction,
    evidence: [],
    reason,
  };
}

function statusFromCriteria(criteria: CriterionResult[]): RunStatus {
  if (criteria.some((criterion) => criterion.status === 'FAIL')) return 'FAIL';
  if (criteria.some((criterion) => criterion.status === 'BLOCKED')) return 'BLOCKED';
  return 'PASS';
}

async function finalize(
  writer: EvidenceWriter,
  config: AppConfig,
  issue: NormalizedIssue,
  details: {
    status: RunStatus;
    criteria: CriterionResult[];
    blocker?: string;
    orchestrator?: OpenAIOrchestrator;
    traceEvidence?: string[];
  },
): Promise<RunOutcome> {
  const report: Omit<RunReport, 'runId' | 'startedAt' | 'finishedAt'> = {
    status: details.status,
    source: issue.source,
    issueTitle: issue.title,
    issueUrl: issue.htmlUrl,
    rfqaLabel: config.rfqaLabel,
    primaryModel: config.primaryModel,
    fallbackModel: config.fallbackModel,
    fallbackUsed: details.orchestrator?.fallbackUsed ?? false,
    fallbackReasons: details.orchestrator?.fallbackReasons ?? [],
    tokenUsage: details.orchestrator?.usage ?? [],
    estimatedCostUsd: details.orchestrator?.estimatedCostUsd() ?? 0,
    criteria: details.criteria,
    blocker: details.blocker,
    traceEvidence: details.traceEvidence ?? [],
  };
  const paths = await writer.finalize(report);
  return {
    status: details.status,
    runId: writer.runId,
    reportJson: paths.json,
    reportMarkdown: paths.markdown,
  };
}

async function captureCriterionEvidence(
  writer: EvidenceWriter,
  browser: PlaywrightCliBrowser,
  config: AppConfig,
  criterionId: string,
  sequence: number,
  observation: BrowserObservation,
): Promise<string[]> {
  const evidence = [await writer.writeObservation(criterionId, sequence, observation.snapshot)];
  const loginPath = new URL(config.demoBaseUrl).pathname;
  const observationPath = new URL(observation.currentUrl).pathname;
  if (observationPath === loginPath) {
    await writer.log(criterionId, 'Screenshot skipped on the login page to keep configured credentials out of image evidence.');
    return evidence;
  }
  const screenshot = writer.screenshotPath(criterionId, sequence);
  try {
    await browser.screenshot(screenshot);
    evidence.push(writer.projectRelative(screenshot));
  } catch (error) {
    await writer.log(criterionId, 'Screenshot capture failed; the accessibility observation was preserved.', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return evidence;
}

async function executeBrowserAction(
  action: AgentAction,
  observation: BrowserObservation,
  browser: PlaywrightCliBrowser,
  config: AppConfig,
  writer: EvidenceWriter,
  usedCredentialKeys: Set<CredentialConfigKey>,
): Promise<string> {
  switch (action.type) {
    case 'click':
      await browser.click(action.targetRef, observation);
      await writer.log(action.criterionId, `Found "${action.description}" by accessibility ref and clicked it.`, {
        targetRef: action.targetRef,
        reason: action.reason,
      });
      return `Clicked ${action.description} (${action.targetRef}).`;
    case 'fill_config': {
      assertCredentialFillAllowed(action.configKey, action.targetRef, observation, config, usedCredentialKeys);
      const value = action.configKey === 'DEMO_USERNAME' ? config.demoUsername : config.demoPassword;
      if (!value) throw new Error(`${action.configKey} is not configured.`);
      await browser.fill(action.targetRef, value, observation);
      usedCredentialKeys.add(action.configKey);
      await writer.log(action.criterionId, `Filled "${action.description}" from ${action.configKey} [redacted].`, {
        targetRef: action.targetRef,
        configKey: action.configKey,
        reason: action.reason,
      });
      return `Filled ${action.description} from ${action.configKey} [redacted].`;
    }
    case 'press':
      await browser.press(action.key);
      await writer.log(action.criterionId, `Pressed ${action.key}.`, { reason: action.reason });
      return `Pressed ${action.key}.`;
    case 'go_back':
      await browser.goBack();
      await writer.log(action.criterionId, 'Navigated back once.', { reason: action.reason });
      return 'Navigated back once.';
    case 'finish_criterion':
      return `Model signaled ${action.outcome}: ${action.summary}`;
  }
}

export async function executeRun(
  issue: NormalizedIssue,
  config: AppConfig,
  options: RunOptions = {},
): Promise<RunOutcome> {
  const writer = await EvidenceWriter.create(config, issue);
  await writer.log(undefined, 'Issue ingestion completed.', {
    source: issue.source,
    criterionIds: issue.criteria.map((criterion) => criterion.id),
  });

  if (!isReadyForQa(issue, config.rfqaLabel)) {
    const blocker = `Issue is not open with the required label "${config.rfqaLabel}"; browser launch was skipped.`;
    await writer.log(undefined, blocker);
    return finalize(writer, config, issue, { status: 'SKIPPED_NOT_RFQA', criteria: [], blocker });
  }
  if (issue.application !== 'saucedemo') {
    const blocker = `Application key "${issue.application}" is not allowlisted.`;
    await writer.log(undefined, blocker);
    return finalize(writer, config, issue, { status: 'BLOCKED', criteria: [], blocker });
  }
  if (options.dryRun) {
    const blocker = 'Dry-run preflight completed after ingestion and RFQA validation; model and browser were intentionally not launched.';
    await writer.log(undefined, blocker);
    return finalize(writer, config, issue, { status: 'BLOCKED', criteria: [], blocker });
  }
  if (!config.openaiApiKey) {
    const blocker = 'OPENAI_API_KEY is missing. Ingestion passed, but runtime planning cannot be verified.';
    await writer.log(undefined, blocker);
    return finalize(writer, config, issue, { status: 'BLOCKED', criteria: [], blocker });
  }

  const orchestrator = new OpenAIOrchestrator(config);
  let plan;
  try {
    plan = await orchestrator.createPlan(issue);
    await writer.writePlan(plan);
    await writer.log(undefined, 'Runtime plan generated and traceability validated.', {
      criterionIds: plan.criteria.map((criterion) => criterion.criterionId),
    });
  } catch (error) {
    const blocker = `Planning failed: ${error instanceof Error ? error.message : String(error)}`;
    await writer.log(undefined, blocker);
    return finalize(writer, config, issue, { status: 'BLOCKED', criteria: [], blocker, orchestrator });
  }

  if (!config.demoUsername || !config.demoPassword) {
    const blocker = 'DEMO_USERNAME or DEMO_PASSWORD is missing. The plan was generated, but credentials were never sent to the model and browser execution was not launched.';
    await writer.log(undefined, blocker);
    return finalize(writer, config, issue, { status: 'BLOCKED', criteria: [], blocker, orchestrator });
  }

  const sessionName = `qa-${writer.runId}`.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80);
  const browser = new PlaywrightCliBrowser(config, sessionName);
  const criteriaResults: CriterionResult[] = [];
  const traceEvidence: string[] = [];
  const deadline = Date.now() + config.runTimeoutMs;
  let traceStarted = false;
  let totalActions = 0;
  const usedCredentialKeys = new Set<CredentialConfigKey>();
  let priorNonPass: { criterionId: string; status: 'FAIL' | 'BLOCKED' } | undefined;

  try {
    await browser.open();
    await writer.log(undefined, 'Opened a fresh isolated Playwright CLI session.', { sessionName });
    try {
      await browser.startTracing();
      traceStarted = true;
    } catch (error) {
      await writer.log(undefined, 'Trace recording could not start; sequential observations and screenshots remain enabled.', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    for (let criterionIndex = 0; criterionIndex < plan.criteria.length; criterionIndex += 1) {
      const criterion = plan.criteria[criterionIndex];
      if (priorNonPass) {
        criteriaResults.push(blockedResult(
          criterion,
          `Not executed because sequential prerequisite ${priorNonPass.criterionId} ended with ${priorNonPass.status}.`,
        ));
        continue;
      }
      const history: string[] = [];
      const seen = new Set<string>();
      let result: CriterionResult | undefined;
      let lastAction: string | undefined;
      let dismissedPopup = false;

      for (let localActions = 0; localActions < config.maxActionsPerCriterion; localActions += 1) {
        if (Date.now() > deadline) {
          result = blockedResult(criterion, `Overall run timeout of ${config.runTimeoutMs} ms was exceeded.`, lastAction);
          break;
        }
        if (totalActions >= config.maxActionsPerRun) {
          result = blockedResult(criterion, `Overall action limit of ${config.maxActionsPerRun} was reached.`, lastAction);
          break;
        }

        let observation: BrowserObservation;
        try {
          observation = await browser.snapshot();
        } catch (error) {
          result = blockedResult(criterion, `Browser observation failed: ${error instanceof Error ? error.message : String(error)}`, lastAction);
          break;
        }

        const popup = inspectPopup(observation.snapshot, observation.currentUrl);
        if (popup.kind === 'blocked' || (popup.kind === 'dismiss' && dismissedPopup)) {
          const reason = popup.kind === 'blocked'
            ? popup.reason
            : 'The Cart help dialog was still present or reappeared after dismissal.';
          await writer.log(criterion.criterionId, reason);
          const evidence = await captureCriterionEvidence(writer, browser, config, criterion.criterionId, totalActions, observation);
          result = { ...blockedResult(criterion, reason, lastAction), evidence };
          break;
        }
        if (popup.kind === 'dismiss') {
          totalActions += 1;
          lastAction = `click:${popup.ref}`;
          try {
            await browser.click(popup.ref, observation);
          } catch (error) {
            result = blockedResult(criterion, `Cart help dismissal failed: ${error instanceof Error ? error.message : String(error)}`, lastAction);
            break;
          }
          dismissedPopup = true;
          const note = 'Dismissed the known Cart help dialog.';
          history.push(note);
          await writer.log(criterion.criterionId, note, { targetRef: popup.ref });
          continue;
        }

        let action: AgentAction;
        try {
          action = await orchestrator.decide({
            issueTitle: issue.title,
            plan,
            criterion,
            snapshot: observation.snapshot,
            currentUrl: observation.currentUrl,
            actionHistory: history,
          });
          let signature = `${observation.hash}:${actionSignature(action)}`;
          if (seen.has(signature)) {
            action = await orchestrator.decide({
              issueTitle: issue.title,
              plan,
              criterion,
              snapshot: observation.snapshot,
              currentUrl: observation.currentUrl,
              actionHistory: history,
              recoveryNote: 'The primary model repeated an action against an unchanged page. Choose a different safe action or block the criterion.',
            }, true);
            signature = `${observation.hash}:${actionSignature(action)}`;
            if (seen.has(signature)) {
              result = blockedResult(criterion, 'Primary and fallback models repeated an action without meaningful page change.', lastAction);
              break;
            }
          }
          seen.add(signature);
        } catch (error) {
          result = blockedResult(criterion, `Model action selection failed: ${error instanceof Error ? error.message : String(error)}`, lastAction);
          break;
        }

        totalActions += 1;
        lastAction = actionSignature(action);
        if (action.type === 'finish_criterion') {
          await writer.log(criterion.criterionId, `Model signaled ${action.outcome}.`, { summary: action.summary });
          if (action.outcome === 'blocked') {
            const evidence = await captureCriterionEvidence(writer, browser, config, criterion.criterionId, totalActions, observation);
            result = {
              ...blockedResult(criterion, action.summary, lastAction),
              evidence,
            };
            break;
          }

          let stable;
          let dialogObservation: BrowserObservation | undefined;
          let dialogBlocker: string | undefined;
          try {
            stable = await waitForStableAssertions(
              criterion.assertions,
              observation,
              async () => {
                const next = await browser.snapshot();
                const popupDuringCheck = inspectPopup(next.snapshot, next.currentUrl);
                if (popupDuringCheck.kind !== 'none') {
                  dialogObservation = next;
                  if (popupDuringCheck.kind === 'blocked') dialogBlocker = popupDuringCheck.reason;
                  throw new Error('A dialog interrupted assertion sampling.');
                }
                return next;
              },
              {
                timeoutMs: Math.min(config.assertionTimeoutMs, Math.max(0, deadline - Date.now())),
                pollMs: config.assertionPollMs,
              },
            );
          } catch (error) {
            if (dialogObservation && !dialogBlocker) continue;
            const evidence = await captureCriterionEvidence(
              writer, browser, config, criterion.criterionId, totalActions, dialogObservation ?? observation,
            );
            result = {
              ...blockedResult(
                criterion,
                dialogBlocker ?? `Assertion observation failed: ${error instanceof Error ? error.message : String(error)}`,
                lastAction,
              ),
              evidence,
            };
            break;
          }

          const assertions = stable.assertions;
          await writer.writeJson(`${criterion.criterionId}-assertions.json`, assertions);
          const evidence = await captureCriterionEvidence(
            writer,
            browser,
            config,
            criterion.criterionId,
            totalActions,
            stable.observation,
          );
          await writer.log(criterion.criterionId, `Assertion state settled as ${stable.state}.`, {
            samples: stable.sampleCount,
          });

          if (stable.state === 'UNSTABLE') {
            result = {
              criterionId: criterion.criterionId,
              status: 'BLOCKED',
              expected: assertions.map((assertion) => assertion.expected),
              observed: assertions.map((assertion) => assertion.observed),
              lastAction,
              evidence,
              reason: 'The observable assertion state did not remain stable across consecutive observations.',
            };
            break;
          }

          const passed = stable.state === 'PASS';
          result = {
            criterionId: criterion.criterionId,
            status: passed ? 'PASS' : 'FAIL',
            expected: assertions.map((assertion) => assertion.expected),
            observed: assertions.map((assertion) => assertion.observed),
            lastAction,
            evidence,
            reason: passed
              ? 'Every planned observable assertion passed.'
              : 'At least one planned observable assertion contradicted the acceptance criterion.',
          };
          await writer.log(criterion.criterionId, `Deterministic verdict: ${result.status}.`, {
            failedAssertions: assertions.filter((assertion) => !assertion.passed).map((assertion) => assertion.assertionId),
          });
          break;
        }

        try {
          const actionSummary = await executeBrowserAction(
            action,
            observation,
            browser,
            config,
            writer,
            usedCredentialKeys,
          );
          history.push(actionSummary);
        } catch (error) {
          result = blockedResult(criterion, `Browser action failed: ${error instanceof Error ? error.message : String(error)}`, lastAction);
          break;
        }
      }

      if (!result) {
        result = blockedResult(criterion, `Per-criterion action limit of ${config.maxActionsPerCriterion} was reached.`, lastAction);
      }
      criteriaResults.push(result);
      if (result.status !== 'PASS') {
        priorNonPass = { criterionId: result.criterionId, status: result.status };
      }
    }
  } catch (error) {
    const reason = `Browser launch or controller failure: ${error instanceof Error ? error.message : String(error)}`;
    await writer.log(undefined, reason);
    for (const criterion of plan.criteria.slice(criteriaResults.length)) {
      criteriaResults.push(blockedResult(criterion, reason));
    }
  } finally {
    if (traceStarted) {
      try {
        const copied = await browser.stopTracing(writer.traceDirectory);
        traceEvidence.push(...copied.map((path) => writer.projectRelative(path)));
      } catch (error) {
        await writer.log(undefined, 'Trace recording could not be finalized.', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await browser.close();
  }

  const status = statusFromCriteria(criteriaResults);
  return finalize(writer, config, issue, {
    status,
    criteria: criteriaResults,
    blocker: status === 'BLOCKED' ? 'One or more criteria could not be verified.' : undefined,
    orchestrator,
    traceEvidence,
  });
}
