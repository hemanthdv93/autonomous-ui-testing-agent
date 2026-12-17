import type { AssertionResult, PlannedAssertion } from '../domain/schemas';

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function unquote(value: string): string {
  const trimmed = value.trim().replace(/\s+\[ref=[^\]]+\]\s*$/, '').replace(/:$/, '').trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/**
 * Extract user-visible accessibility names and text nodes from a Playwright
 * accessibility snapshot. Refs, prices containing the same digit, and other
 * snapshot metadata are deliberately excluded from exact-text assertions.
 */
export function observableTexts(snapshot: string): string[] {
  const values: string[] = [];
  for (const line of snapshot.split(/\r?\n/)) {
    const textNode = line.match(/^\s*-\s+(?:text|generic|paragraph|listitem)(?:\s+\[[^\]]+\])*\s*:\s*(.+?)\s*$/i);
    if (textNode) {
      const value = normalizeText(unquote(textNode[1]));
      if (value) values.push(value);
      continue;
    }

    const accessibleName = line.match(/^\s*-\s+[a-z][\w-]*(?:\s+[a-z][\w-]*)*\s+"((?:\\"|[^"])*)"(?:\s|:|$)/i);
    if (accessibleName) {
      const value = normalizeText(accessibleName[1].replace(/\\"/g, '"'));
      if (value) values.push(value);
      continue;
    }

    // Small hand-written snapshots are useful in unit tests and adapters.
    const simple = line.match(/^\s*(?:heading|text|generic|paragraph|link|button)\s+(.+?)\s*$/i);
    if (simple) {
      const value = normalizeText(unquote(simple[1]));
      if (value) values.push(value);
    }
  }
  return values;
}

export function observableAccessibleNames(snapshot: string): string[] {
  const values: string[] = [];
  for (const line of snapshot.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s+[a-z][\w-]*(?:\s+[a-z][\w-]*)*\s+"((?:\\"|[^"])*)"(?:\s|:|$)/i);
    if (!match) continue;
    const value = normalizeText(match[1].replace(/\\"/g, '"'));
    if (value) values.push(value);
  }
  return values;
}

function accessibleNamePrefixOccurrences(snapshot: string, expected: string): number {
  const target = normalizeText(expected).toLocaleLowerCase();
  if (!target) return 0;
  return observableAccessibleNames(snapshot).filter((value) => {
    const normalized = value.toLocaleLowerCase();
    if (!normalized.startsWith(target)) return false;
    const nextCharacter = normalized[target.length];
    return nextCharacter === undefined || !/[a-z0-9]/i.test(nextCharacter);
  }).length;
}

function occurrences(snapshot: string, expected: string): number {
  const target = normalizeText(expected).toLocaleLowerCase();
  if (!target) return 0;
  return observableTexts(snapshot)
    .filter((value) => value.toLocaleLowerCase() === target)
    .length;
}

interface SnapshotNode {
  indentation: number;
  text: string | undefined;
  children: SnapshotNode[];
}

function containsText(node: SnapshotNode, expected: string): boolean {
  return node.text?.toLocaleLowerCase() === expected
    || node.children.some((child) => containsText(child, expected));
}

function cartQuantityResult(assertion: PlannedAssertion, snapshot: string): AssertionResult {
  const nodes: SnapshotNode[] = [];
  const ancestors: SnapshotNode[] = [];
  for (const line of snapshot.split(/\r?\n/)) {
    const match = line.match(/^( *)- /);
    if (!match) continue;
    const indentation = match[1].length;
    while (ancestors.length && ancestors[ancestors.length - 1].indentation >= indentation) {
      ancestors.pop();
    }
    const node: SnapshotNode = { indentation, text: observableTexts(line)[0], children: [] };
    ancestors[ancestors.length - 1]?.children.push(node);
    ancestors.push(node);
    nodes.push(node);
  }

  // SauceDemo groups cart rows with the QTY and Description headings. Each
  // row has a quantity followed by a separate product description subtree.
  const productName = normalizeText(assertion.productName ?? '').toLocaleLowerCase();
  const cart = nodes.find((node) => node.children[0]?.text === 'QTY' && node.children[1]?.text === 'Description');
  const rows = cart?.children.slice(2).filter((row) => containsText(row, productName)) ?? [];
  const quantity = rows.length === 1 ? rows[0].children[0]?.text : undefined;
  let observed = 'No matching cart row was present.';
  if (rows.length > 1) observed = `Found ${rows.length} matching cart rows.`;
  if (rows.length === 1) {
    observed = quantity && /^\d+$/.test(quantity)
      ? `Cart row quantity was "${quantity}".`
      : 'The matching cart row had no readable quantity.';
  }
  return {
    assertionId: assertion.id,
    passed: quantity === assertion.expected,
    expected: `Cart row for "${assertion.productName}" has quantity "${assertion.expected}"`,
    observed,
  };
}

export function evaluateAssertion(
  assertion: PlannedAssertion,
  snapshot: string,
  currentUrl: string,
): AssertionResult {
  if (assertion.type === 'cart_row_quantity') return cartQuantityResult(assertion, snapshot);
  const count = occurrences(snapshot, assertion.expected);
  switch (assertion.type) {
    case 'text_present':
      return {
        assertionId: assertion.id,
        passed: count > 0,
        expected: `Visible accessibility text equals "${assertion.expected}"`,
        observed: count > 0 ? `Found ${count} exact occurrence(s).` : 'Exact text was not present.',
      };
    case 'text_absent':
      return {
        assertionId: assertion.id,
        passed: count === 0,
        expected: `Visible accessibility text does not equal "${assertion.expected}"`,
        observed: count === 0 ? 'Exact text was absent.' : `Found ${count} exact occurrence(s).`,
      };
    case 'text_count': {
      const expectedCount = assertion.expectedCount ?? 1;
      return {
        assertionId: assertion.id,
        passed: count === expectedCount,
        expected: `"${assertion.expected}" appears ${expectedCount} time(s)`,
        observed: `Found ${count} exact occurrence(s).`,
      };
    }
    case 'accessible_name_prefix': {
      const prefixCount = accessibleNamePrefixOccurrences(snapshot, assertion.expected);
      return {
        assertionId: assertion.id,
        passed: prefixCount > 0,
        expected: `An accessibility name starts with "${assertion.expected}" at a token boundary`,
        observed: prefixCount > 0
          ? `Found ${prefixCount} matching accessibility name(s).`
          : 'No matching accessibility name was present.',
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
