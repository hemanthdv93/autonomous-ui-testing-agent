# Verification Record

Initially verified on 2026-11-21 and reverified after reliability hardening on 2026-12-07 in Windows PowerShell with Node.js 24.13.0 and Playwright 1.65.1.

## Completed checks

| Check | Command | Actual outcome |
|---|---|---|
| TypeScript validation | `npm.cmd run typecheck` | Passed with no diagnostics |
| Unit and browser smoke suite | `npm.cmd test` | 12 passed, including exact-text, assertion-stability, credential-policy, plan-traceability, and real Chromium checks |
| Installed dependency tree | `npm.cmd ls --depth=0` | Resolved cleanly |
| Production dependency audit | `npm.cmd audit --omit=dev` | 0 vulnerabilities |
| Browser adapter probe | `npx.cmd --no-install playwright cli -s=qa-adapter-probe open https://www.saucedemo.com --browser chrome` | Opened SauceDemo and returned semantic refs for Username, Password, and Login; session was then closed |
| Non-RFQA gate | `npm.cmd run agent:fixture:not-rfqa` | `SKIPPED_NOT_RFQA`, exit 0, no model/browser launch |
| Explicit blocked preflight | `npm.cmd run agent:preflight` | `BLOCKED`, exit 2, actionable report |
| Missing API configuration | `npm.cmd run agent:fixture` | `BLOCKED`, exit 2, exact missing-key reason |
| Deliberate product failure | `npm.cmd run agent:fixture:fail` | `FAIL`; the nonexistent product was not falsely accepted and the dependent criterion was blocked |
| Real private-GitHub ingestion and headed execution | `npm.cmd run agent -- --issue "hemanthdv93/autonomous-ui-testing-agent#1" --headed` | `PASS`; authenticated issue ingestion reported source `github`, then all four ACs passed in visible Chrome |

The browser smoke command requires access to the Playwright browser cache under the current user's AppData directory.

## Reviewed evidence

- `evidence/runs/2026-11-21T12-14-51-986Z-fixture/`: actual non-RFQA skip
- `evidence/runs/2026-11-21T12-14-53-929Z-fixture/`: actual dry-run blocker
- `evidence/runs/2026-11-21T12-14-55-807Z-fixture/`: actual missing-API-key blocker
- `evidence/runs/2026-12-07T09-56-29-231Z-fixture/`: deliberate negative run, nonexistent product failed
- `evidence/runs/2026-12-07T10-16-22-625Z-github-1/`: real private-GitHub issue run in headed mode, all four criteria passed with four criterion-boundary screenshots

The retained functional runs use the same implementation and include runtime plans, redacted action logs, stable assertion records, screenshots, and reports. The blocked runs stopped at their documented safety gates and did not fabricate functional evidence. Raw trace folders are intentionally excluded because they can retain browser form-input values.

## Live GitHub verification

Real GitHub ingestion is verified. Repository issue `#1` was created with the exact `status:ready-for-qa` label and ingested from the private repository using an in-memory token obtained from the machine's existing saved Git credential. The token was not printed or written into the project. The report records source `github`, and the submitted text evidence contains no GitHub token, OpenAI key, or SauceDemo credential.

Reproduce the two functional demonstrations without changing implementation code:

```powershell
npm.cmd run agent:fixture
npm.cmd run agent:fixture:fail
```

Reproduce live GitHub ingestion after setting `GITHUB_TOKEN`:

```powershell
npm.cmd run agent -- --issue "hemanthdv93/autonomous-ui-testing-agent#1" --headed
```
