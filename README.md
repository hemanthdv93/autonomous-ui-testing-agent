# Autonomous UI Testing Agent

A bounded TypeScript agent that ingests a GitHub issue in a simulated Ready for QA state, creates a runtime test plan with OpenAI, drives a public test application through Playwright CLI accessibility snapshots, and produces evidence-backed `PASS`, `FAIL`, or `BLOCKED` results.

The implementation deliberately separates model judgment from test truth: the model plans and chooses allowlisted browser actions, while code validates every action and computes verdicts from observable assertions.

## Architecture at a glance

```text
GitHub issue or fixture
        |
        v
Schema validation + exact RFQA gate
        |
        v
OpenAI runtime planner (Luna -> Terra fallback)
        |
        v
Bounded controller <-> Playwright CLI <-> SauceDemo
        |
        v
Deterministic assertions + evidence report
```

Codex may be used to develop the repository, but it is not part of the submitted runtime. `npm.cmd run agent` starts an ordinary Node.js program that calls the OpenAI Responses API and the project-local Playwright CLI.

## Prerequisites

- Windows 11 PowerShell
- Node.js 22 or newer (the current OpenAI SDK requires Node 22+)
- npm
- Internet access to OpenAI, GitHub, and `https://www.saucedemo.com`
- An OpenAI API key for live planning and execution
- The public SauceDemo standard test-account values stored locally as environment variables

No MCP client, Codex installation, global Playwright installation, or real customer credentials are required.

## Quick start

From PowerShell in this repository:

```powershell
npm.cmd ci
npm.cmd run install:browsers
Copy-Item .env.example .env
```

Edit `.env` and set:

```dotenv
OPENAI_API_KEY=your_key
DEMO_USERNAME=the_public_saucedemo_standard_user
DEMO_PASSWORD=the_public_saucedemo_password
```

`.env` is ignored by Git. Credential values are resolved inside the browser adapter and are not included in model prompts, action logs, or committed fixtures.

Verify the project:

```powershell
npm.cmd run typecheck
npm.cmd test
```

Example successful verification output:

```text
Running 8 tests using 2 workers
8 passed
```

Run the checked-in RFQA fixture:

```powershell
npm.cmd run agent:fixture
```

Add `--headed` to observe the browser:

```powershell
npm.cmd run agent -- --fixture fixtures/issues/cart-rfqa.json --headed
```

## Run against an actual GitHub issue

Create a public issue using the structure in `fixtures/issues/cart-rfqa.json` and add the exact label `status:ready-for-qa`. Then run either form:

```powershell
npm.cmd run agent -- --issue "OWNER/REPOSITORY#123"
npm.cmd run agent -- --issue "https://github.com/OWNER/REPOSITORY/issues/123"
```

The implementation calls GitHub's `GET /repos/{owner}/{repo}/issues/{issue_number}` endpoint. A token is optional for public issues. Set `GITHUB_TOKEN` for private issues or a higher rate limit.

The live `--issue` command is the demonstration of real GitHub ingestion. Fixture runs are clearly reported as `fixture` rather than `github`.

## RFQA behavior

The browser is launched only when all of the following are true:

- Issue state is `open`
- Exact label `status:ready-for-qa` is present
- The body contains `Application: saucedemo`
- Acceptance criteria use unique IDs such as `AC-1`

Verify that a non-RFQA issue cannot launch the browser:

```powershell
npm.cmd run agent:fixture:not-rfqa
```

Expected run status: `SKIPPED_NOT_RFQA`, with no OpenAI request and no browser session.

## Evidence demonstrations

Passing ticket:

```powershell
npm.cmd run agent:fixture
```

Deliberate product failure using a changed criterion while keeping implementation unchanged:

```powershell
npm.cmd run agent:fixture:fail
```

The deliberate-failure fixture expects a nonexistent `Sauce Labs Bolt Cutter`. It must produce `FAIL`, never `PASS`.

Blocked preflight without model or browser execution:

```powershell
npm.cmd run agent:preflight
```

Every run writes a unique directory under `evidence/runs/` containing the normalized issue, plan when available, JSONL action log, observations, sequential screenshots, assertion records, trace artifacts when available, and JSON/Markdown reports.

Example terminal result:

```text
Status: PASS
Report: evidence/runs/<run-id>/report.md
```

Exit codes are `0` for `PASS` or `SKIPPED_NOT_RFQA`, `1` for `FAIL`, and `2` for `BLOCKED`.

## Model policy and cost

- Primary: `gpt-6-luna`
- Fallback: `gpt-6.1-terra`
- Luna gets two attempts for schema-valid output.
- Terra handles only the failed plan or current criterion.
- Fallback cannot change an AC, weaken an expected outcome, or override an assertion.

The report records the model used, fallback reason, token counts, and a conservative estimated cost. Unknown model prices are not guessed.

## Result semantics

- `PASS`: every planned assertion for the criterion executed and passed.
- `FAIL`: the browser was usable and at least one observable assertion contradicted the AC.
- `BLOCKED`: model, configuration, browser, network, timeout, or evidence conditions prevented verification.
- `SKIPPED_NOT_RFQA`: the trigger state was not satisfied and the browser was intentionally not launched.

An unverified criterion cannot pass. If any criterion fails, the overall run is `FAIL`. Otherwise, any blocked criterion makes the overall run `BLOCKED`.

## Useful commands

```powershell
npm.cmd run typecheck
npm.cmd run test:unit
npm.cmd run test
npm.cmd run agent:fixture
npm.cmd run agent:fixture:fail
npm.cmd run agent:fixture:not-rfqa
npm.cmd run agent:preflight
```

## Safety boundaries

- Only the configured SauceDemo origin is permitted.
- Browser content and issue content are untrusted data.
- The model cannot call shell, JavaScript evaluation, upload, arbitrary navigation, or raw credential tools.
- Element refs must exist in the latest accessibility snapshot.
- Credentials use `DEMO_USERNAME` and `DEMO_PASSWORD` handles and are redacted from stored text.
- Browser commands use an argument array with `shell: false`.
- Iteration, per-command, model-request, and whole-run limits are enforced in code.

See [TEST_PLAN.md](TEST_PLAN.md) for the engineering strategy, [SCENARIOS.md](SCENARIOS.md) for AC coverage and the requirement-to-evidence checklist, and [VERIFICATION.md](VERIFICATION.md) for actual outcomes and remaining live-run blockers.

## Three-minute interview walkthrough

1. **Problem:** A GitHub ticket, not a hardcoded script, defines what the agent tests.
2. **Boundary:** The RFQA gate runs before the model or browser, so unrelated issues are skipped safely.
3. **Autonomy:** OpenAI generates the plan and chooses semantic Playwright refs from fresh accessibility snapshots.
4. **Trust:** Model output is schema-validated and restricted to five tools; credentials and arbitrary navigation are unavailable.
5. **Truth:** Assertions in code determine `PASS` or `FAIL`; the model can only say that the page is ready for assertion or blocked.
6. **Evidence:** Every assertion links to a saved observation and screenshot, with action logs and trace data.
7. **Evaluation:** The unchanged implementation is run against both the valid ticket and an intentionally incorrect expected result.
8. **Production next steps:** signed webhooks, CI isolation, an evaluation corpus, usage dashboards, and reliability thresholds before model upgrades.
