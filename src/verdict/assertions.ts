import type { AssertionResult, PlannedAssertion } from '../domain/schemas';

function occurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  const source = haystack.toLocaleLowerCase();
  const target = needle.toLocaleLowerCase();
  let count = 0;
  let index = 0;
  while ((index = source.indexOf(target, index)) !== -1) {
    count += 1;
    index += target.length;
  }
  return count;
}

export function evaluateAssertion(
  assertion: PlannedAssertion,
  snapshot: string,
  currentUrl: string,
): AssertionResult {
  const count = occurrences(snapshot, assertion.expected);
  switch (assertion.type) {
    case 'text_present':
      return {
        assertionId: assertion.id,
        passed: count > 0,
        expected: `Visible text contains "${assertion.expected}"`,
        observed: count > 0 ? `Found ${count} occurrence(s).` : 'Text was not present.',
      };
    case 'text_absent':
      return {
        assertionId: assertion.id,
        passed: count === 0,
        expected: `Visible text does not contain "${assertion.expected}"`,
        observed: count === 0 ? 'Text was absent.' : `Found ${count} occurrence(s).`,
      };
    case 'text_count': {
      const expectedCount = assertion.expectedCount ?? 1;
      return {
        assertionId: assertion.id,
        passed: count === expectedCount,
        expected: `"${assertion.expected}" appears ${expectedCount} time(s)`,
        observed: `Found ${count} occurrence(s).`,
      };
    }
    case 'url_path': {
      let observedPath = currentUrl;
      try {
        observedPath = new URL(currentUrl).pathname;
      } catch {
        // Preserve the raw value for an actionable failure report.
      }
      return {
        assertionId: assertion.id,
        passed: observedPath === assertion.expected,
        expected: `URL path equals "${assertion.expected}"`,
        observed: `URL path was "${observedPath}".`,
      };
    }
  }
}

export function evaluateAssertions(
  assertions: PlannedAssertion[],
  snapshot: string,
  currentUrl: string,
): AssertionResult[] {
  return assertions.map((assertion) => evaluateAssertion(assertion, snapshot, currentUrl));
}
