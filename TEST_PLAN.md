# Test Plan and Strategy

## Objective

Build a small autonomous functional-testing agent that reads a GitHub issue in Ready for QA, generates a plan at runtime, controls a browser through semantic observations, and reports evidence-backed outcomes without allowing an LLM to invent a pass.

## System architecture

1. **Ingestion:** Read a GitHub REST response or GitHub-shaped fixture.
2. **Normalization:** Validate issue title, body, state, labels, application key, and unique AC IDs.
3. **RFQA gate:** Require open state and exact `status:ready-for-qa` label before any model or browser request.
4. **Planning:** Ask the primary model for a strict JSON plan. Validate the plan against a local schema and the source ACs.
5. **Execution:** Open a fresh in-memory Playwright CLI session and repeatedly provide the latest accessibility snapshot to the action model.
6. **Assertion:** When the model signals readiness, execute the planned generic assertions in code.
7. **Reporting:** Persist observations, screenshots, action logs, assertion details, token usage, model fallback data, and the final verdict.

## Why a hand-written controller

The flow needs fewer than ten model/browser tools and a small amount of state. A general agent framework would add dependencies and obscure the controls a reviewer needs to inspect. The explicit controller makes timeouts, retries, verdict precedence, and evidence requirements visible in ordinary TypeScript.

## OpenAI integration

The runtime uses the OpenAI Responses API.

- `gpt-6-luna` is the low-cost primary model.
- `gpt-6.1-terra` is the cost-conscious fallback.
- Planning uses strict Structured Outputs.
- Action selection uses strict function tools and requires exactly one function call.
- Primary output is attempted twice before a fallback.
- Repeated no-progress actions trigger one fallback decision for the current criterion.
- Model usage and fallback reasons are recorded.

The planner must preserve the issue title, application key, criterion order, criterion IDs, exact criterion text, quoted literals, and numeric expectations. Every quoted or numeric expectation must be represented in the executable assertion list; mentioning it only in an objective or step is insufficient.

## Prompt strategy

Stable instructions define the security boundary. The issue and browser snapshot are wrapped in explicit untrusted-data markers.

The planning prompt requires:

- one plan per AC;
- semantic steps rather than selectors;
- observable assertions;
- preservation of quoted names and numbers;
- explicit absence checks for negative cases;
- no credentials.

The action prompt requires exactly one allowlisted function:

- `click`
- `fill_config`
- `press`
- `go_back`
- `finish_criterion`

There is no arbitrary URL, shell, JavaScript evaluation, upload, direct secret, or verdict tool.

Logs contain concise observable action summaries, not private chain-of-thought. Example: `Found "Add to cart" by accessibility ref and clicked it.`

## Browser execution

The project-local Playwright CLI is invoked through Node's `spawn` API using an argument array and `shell: false`. Each run receives a unique in-memory session.

Playwright generates accessibility snapshots with short refs such as `e12`. The model selects from the current snapshot; code rejects refs not found in that same observation. The controller re-observes after every state-changing action and before recovery.

The browser adapter compares every observed URL with the configured origin. Cross-origin navigation blocks the run.

### Popup recovery

The runner inspects accessibility snapshots for dialogs before requesting a model action and during assertion sampling. On `/inventory.html`, it will dismiss a single dialog named `Cart help` if it contains exactly one enabled `Dismiss cart help` button with a Playwright ref. The runner clicks that ref directly, logs the dismissal in `actions.jsonl`, and takes a fresh snapshot before continuing. The dismissal counts toward the action limits and is attempted once per criterion.

An unrecognized dialog, multiple dialogs, or an ambiguous dismissal button blocks the criterion and saves the blocking observation. If `Cart help` appears during assertion sampling, the runner interrupts the checks and returns to the action loop. If the dialog remains or returns after dismissal, the criterion is `BLOCKED`.

## Secrets

The model requests `DEMO_USERNAME` or `DEMO_PASSWORD` through `fill_config`; it never receives the value. Code permits each handle once, only on the configured login path, and only for the matching semantically named Username or Password textbox. Exact configured values are removed from all stored text. Screenshots are captured at criterion boundaries, normally after login rather than while credentials are visible.

The OpenAI and GitHub tokens remain environment variables and are never browser tool options.

## Assertions and verdicts

Supported assertion types include the following:

- exact normalized accessibility text present;
- exact normalized accessibility text absent;
- exact normalized accessibility text count;
- accessibility-name prefix at a token boundary, used to scope values such as cart badges;
- `cart_row_quantity`, which finds a SauceDemo cart row by `productName` and checks that row's quantity against `expected`;
- exact URL path.

For a criterion such as “quantity 1 each,” the planner must produce a separate quantity check for each named product. The regression test gives the bike light quantity 2 and places a second `1` elsewhere on the page. The row check reports the bike light's actual quantity and fails.

Assertions are generated from the ticket but executed by code against live observations. Passing requires consecutive matching observations. A mismatch becomes `FAIL` only after the bounded assertion window and only when it remains stable; a changing result is `BLOCKED`. The action model cannot directly return `PASS` or `FAIL`.

Criterion verdicts:

- `PASS`: all planned assertions passed.
- `FAIL`: at least one planned assertion contradicted observed browser state.
- `BLOCKED`: the criterion could not be verified.

Overall precedence is `FAIL`, then `BLOCKED`, then `PASS`. `SKIPPED_NOT_RFQA` is a trigger result rather than a test verdict.

## Loop controls

Defaults, configurable through environment variables:

- 10 action decisions per criterion;
- 30 action decisions per run;
- four-second web-first assertion window, sampled every 250 ms;
- 15-second Playwright command timeout;
- 45-second model request timeout;
- four-minute whole-run timeout;
- two primary-model attempts;
- one Terra recovery decision after repeated no-progress behavior.

A repeated action signature against the same URL/snapshot hash is no progress. If the fallback also repeats it, the criterion becomes `BLOCKED`.

The acceptance criteria form one sequential flow. After a `FAIL` or `BLOCKED` criterion, dependent criteria are marked `BLOCKED` rather than producing misleading cascade failures from an invalid prerequisite state.

## Failure classification

A product failure requires a usable browser observation and a deterministic assertion mismatch. The following are blocked conditions instead:

- missing API or demo configuration;
- invalid model schema;
- exhausted action limit;
- browser launch or command failure;
- target network outage;
- cross-origin navigation;
- stale or missing element ref;
- run timeout.

Reports include the AC ID, expected and observed results, last action, reason, and evidence paths.

## Evidence strategy

Each run writes:

- `issue.json`
- `plan.json` when planning succeeds
- `actions.jsonl`
- `observations/*.yml`
- `screenshots/*.png`
- `AC-*-assertions.json`
- `report.json`
- `report.md`

Sequential accessibility observations are retained even when screenshot or tracing fails, preventing a missing visual artifact from erasing the observed assertion data.

Playwright traces can be generated locally for debugging, but trace directories are ignored by Git because raw browser traces may retain form-input values. Submitted evidence uses redacted text artifacts and criterion-boundary screenshots instead.

## Verification strategy

1. Unit-test ingestion, RFQA gating, GitHub-reference parsing, action schemas, plan traceability, and assertions.
2. Verify non-RFQA input exits before model/browser creation.
3. Run the valid fixture and retain actual evidence.
4. Run the deliberate-failure fixture without implementation changes and retain actual evidence.
5. Run a blocked preflight and retain its actionable report.
6. Run a live GitHub issue to demonstrate authenticated ingestion.

Fixture, live, deliberate-failure, and blocked results are labeled distinctly. Evidence is never fabricated when credentials or network access are absent.

## Trade-offs

- Accessibility snapshots are more reproducible and token-efficient than screenshot-only control, but canvas-only interfaces would require a separately reviewed vision tool.
- A public demo application can be unavailable; this is why network failures are blocked rather than failed.
- Luna is economical but may need recovery. Terra is bounded to failed decisions rather than silently taking over the whole run.
- Assertions currently cover the chosen flow. New assertion types should be added as reviewed code, not generated executable logic.
- A webhook is intentionally deferred so the core ticket-to-evidence path remains easy to run locally.

## Production improvements

- Verify signed GitHub webhook payloads and queue runs idempotently.
- Execute each run in an isolated container with outbound-domain controls.
- Add a representative evaluation corpus and model-promotion thresholds.
- Record latency, fallback rate, false-pass rate, and per-run cost.
- Add artifact retention and PII scanning.
- Support authenticated test environments through a secret vault rather than `.env`.
