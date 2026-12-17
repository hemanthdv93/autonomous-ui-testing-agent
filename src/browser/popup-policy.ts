type PopupDecision =
  | { kind: 'none' }
  | { kind: 'dismiss'; ref: string }
  | { kind: 'blocked'; reason: string };

export function inspectPopup(snapshot: string, currentUrl: string): PopupDecision {
  const lines = snapshot.split(/\r?\n/);
  const dialogs = lines
    .map((line, index) => ({ match: line.match(/^( *)- (dialog|alertdialog)(?=\s|:|$)/), line, index }))
    .filter(({ match }) => match !== null);
  if (dialogs.length === 0) return { kind: 'none' };

  const [dialog] = dialogs;
  if (dialogs.length !== 1
    || new URL(currentUrl).pathname !== '/inventory.html'
    || !/^ *- dialog "Cart help"(?=\s|:|$)/.test(dialog.line)) {
    return { kind: 'blocked', reason: 'An unrecognized dialog appeared. No dialog action was taken.' };
  }

  const indentation = dialog.match![1].length;
  const dismissRefs: string[] = [];
  for (const line of lines.slice(dialog.index + 1)) {
    if (!line.trim()) continue;
    if (line.search(/\S/) <= indentation) break;
    const button = line.match(/^ *- button "Dismiss cart help"(?=\s|:|$).*?\[ref=(e\d+)\]/);
    if (button && !line.includes('[disabled]')) dismissRefs.push(button[1]);
  }
  if (dismissRefs.length !== 1) {
    return { kind: 'blocked', reason: 'The Cart help dialog had no unique enabled dismissal button.' };
  }
  return { kind: 'dismiss', ref: dismissRefs[0] };
}
