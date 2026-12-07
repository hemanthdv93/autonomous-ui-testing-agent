import type { AssertionResult, PlannedAssertion } from '../domain/schemas';
import { evaluateAssertions } from './assertions';

export interface AssertionObservation {
  currentUrl: string;
  snapshot: string;
}

export interface StableAssertionOutcome<TObservation extends AssertionObservation> {
  state: 'PASS' | 'FAIL' | 'UNSTABLE';
  observation: TObservation;
  assertions: AssertionResult[];
  sampleCount: number;
}

export interface StabilityOptions {
  timeoutMs: number;
  pollMs: number;
  requiredConsecutive?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function resultKey(results: AssertionResult[]): string {
  return JSON.stringify(results.map((result) => ({
    assertionId: result.assertionId,
    passed: result.passed,
    observed: result.observed,
  })));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/**
 * A pass requires consecutive matching observations. A mismatch is reported as
 * a product failure only after the full web-first wait window and only if the
 * final mismatch was stable across consecutive observations.
 */
export async function waitForStableAssertions<TObservation extends AssertionObservation>(
  assertions: PlannedAssertion[],
  initialObservation: TObservation,
  takeObservation: () => Promise<TObservation>,
  options: StabilityOptions,
): Promise<StableAssertionOutcome<TObservation>> {
  const required = options.requiredConsecutive ?? 2;
  if (!Number.isInteger(required) || required < 2) {
    throw new Error('requiredConsecutive must be an integer of at least 2.');
  }
  const sleep = options.sleep ?? delay;
  const now = options.now ?? Date.now;
  const deadline = now() + Math.max(0, options.timeoutMs);
  let observation = initialObservation;
  let results = evaluateAssertions(assertions, observation.snapshot, observation.currentUrl);
  let samples = 1;
  let trailingPasses = results.every((result) => result.passed) ? 1 : 0;
  let trailingFailures = trailingPasses === 0 ? 1 : 0;
  let previousFailureKey = trailingFailures ? resultKey(results) : undefined;

  while (now() < deadline) {
    await sleep(Math.max(0, options.pollMs));
    observation = await takeObservation();
    results = evaluateAssertions(assertions, observation.snapshot, observation.currentUrl);
    samples += 1;

    if (results.every((result) => result.passed)) {
      trailingPasses += 1;
      trailingFailures = 0;
      previousFailureKey = undefined;
      if (trailingPasses >= required) {
        return { state: 'PASS', observation, assertions: results, sampleCount: samples };
      }
      continue;
    }

    trailingPasses = 0;
    const failureKey = resultKey(results);
    trailingFailures = failureKey === previousFailureKey ? trailingFailures + 1 : 1;
    previousFailureKey = failureKey;
  }

  return {
    state: trailingFailures >= required ? 'FAIL' : 'UNSTABLE',
    observation,
    assertions: results,
    sampleCount: samples,
  };
}
