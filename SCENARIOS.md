# Test Scenarios

## Application and reset

- Application: SauceDemo
- Flow: login -> Products -> cart
- Reset: every run uses a unique in-memory Playwright CLI session and closes it afterward
- Test data: public demo-account values supplied through local environment variables

The ticket determines product names, quantities, negative behavior, and expected observations.

## RFQA fixture mapping

| Criterion | Scenario | Runtime-generated action intent | Expected observable evidence |
|---|---|---|---|
| AC-1 | Authenticate with the configured standard test account | Identify username/password fields semantically, fill through secret handles, activate Login | Products text and/or inventory URL in the final observation; screenshot after login |
| AC-2 | Add two ticket-named products | Resolve each product's Add to cart control from the current snapshot | Both quoted product expectations preserved and the cart control accessibility name begins `Cart, 2` |
| AC-3 | Review the cart | Resolve and open the cart from the current page | Each named product has its own cart row with the expected quantity |
| AC-4 | Negative removal case | Resolve the Backpack Remove control in the cart | Backpack absent, Bike Light present, and the cart control accessibility name begins `Cart, 1` |

## Trigger scenarios

| Scenario | Input | Expected outcome |
|---|---|---|
| RFQA fixture | Open issue with `status:ready-for-qa` | Model planning and browser execution may start |
| Non-RFQA fixture | Open issue with `status:in-progress` | `SKIPPED_NOT_RFQA`; no model or browser launch |
| Closed issue | Closed issue even if labeled RFQA | `SKIPPED_NOT_RFQA` |
| Invalid issue | Missing application key or AC IDs | Ingestion error; no model or browser launch |

## Popup recovery scenarios

| Scenario | Setup | Expected outcome |
|---|---|---|
| Known Cart help dialog | The inventory page shows one `Cart help` dialog with a unique enabled `Dismiss cart help` button. | The runner logs the dismissal, opens the cart using a fresh observation, and verifies the bike light quantity. |
| Unrecognized confirmation | The inventory page shows a `Confirm purchase` alert dialog. | The runner reports `BLOCKED` and captures the dialog. The confirmation is left untouched. |

`tests/popup-recovery.spec.ts` exercises both scenarios using Chromium snapshots and clicks on controlled test pages. The test supplies model responses locally. Run it with `npm.cmd test -- tests/popup-recovery.spec.ts`.

## Deliberate failure

`cart-deliberate-failure.json` changes AC-3 to require a nonexistent `Sauce Labs Bolt Cutter`. No implementation code changes between the normal and deliberate-failure runs.

Expected result:

- Plan preserves `Sauce Labs Bolt Cutter`.
- Browser flow reaches the cart.
- The row-scoped quantity check cannot find a cart row for the Bolt Cutter.
- AC-3 and the overall run become `FAIL`.
- Dependent AC-4 becomes `BLOCKED` because its sequential prerequisite failed; it is not reported as a second product defect.
- The report includes the expected text, observed absence, last action, and observation/screenshot paths.

## Blocked scenario

`npm.cmd run agent:preflight` intentionally stops after successful RFQA validation. It produces an actionable `BLOCKED` report and proves the system does not claim a pass without model and browser execution.

Natural blocked conditions also include missing API configuration, target network failure, browser failure, invalid repeated model actions, and timeouts.

## Requirement-to-evidence checklist

| Requirement | Evidence |
|---|---|
| GitHub/fixture ingestion | `issue.json`, source field, live issue URL when applicable |
| RFQA validation | `actions.jsonl`, skipped non-RFQA report |
| Dynamic plan | `plan.json` generated at runtime |
| Preserved AC IDs | Issue, plan, assertion records, and report use the same IDs |
| Semantic UI control | Playwright accessibility observations and ref-based action logs |
| Bounded execution | Configured limits and blocked reports |
| Pass/fail truth | Per-criterion assertion JSON and final report |
| Visual evidence | Sequential criterion-boundary PNGs |
| Actionable failures | Expected, observed, last action, reason, and evidence paths |
| Cost and fallback visibility | Token usage, estimated cost, fallback flag, and fallback reasons in `report.json` |
