# Verification Record

Verified on 2026-11-21 in Windows PowerShell with Node.js 24.13.0 and Playwright 1.65.1.

## Completed checks

| Check | Command | Actual outcome |
|---|---|---|
| TypeScript validation | `npm.cmd run typecheck` | Passed with no diagnostics |
| Unit and browser smoke suite | `npm.cmd test` | 8 passed, including a real Chromium launch |
| Installed dependency tree | `npm.cmd ls --depth=0` | Resolved cleanly |
| Production dependency audit | `npm.cmd audit --omit=dev` | 0 vulnerabilities |
| Browser adapter probe | `npx.cmd --no-install playwright cli -s=qa-adapter-probe open https://www.saucedemo.com --browser chrome` | Opened SauceDemo and returned semantic refs for Username, Password, and Login; session was then closed |
| Non-RFQA gate | `npm.cmd run agent:fixture:not-rfqa` | `SKIPPED_NOT_RFQA`, exit 0, no model/browser launch |
| Explicit blocked preflight | `npm.cmd run agent:preflight` | `BLOCKED`, exit 2, actionable report |
| Missing API configuration | `npm.cmd run agent:fixture` | `BLOCKED`, exit 2, exact missing-key reason |

The browser smoke command requires access to the Playwright browser cache under the current user's AppData directory.

## Reviewed evidence

- `evidence/runs/2026-11-21T12-14-51-986Z-fixture/`: actual non-RFQA skip
- `evidence/runs/2026-11-21T12-14-53-929Z-fixture/`: actual dry-run blocker
- `evidence/runs/2026-11-21T12-14-55-807Z-fixture/`: actual missing-API-key blocker

These are fixture results, not live GitHub results. They contain no model-generated plan, functional verdict, or screenshots because execution stopped at the documented safety gates.

## Still unverified in this environment

A live passing agent run and the deliberate product-failure run require `OPENAI_API_KEY`, `DEMO_USERNAME`, and `DEMO_PASSWORD`. Those values were unavailable, so no `PASS` or `FAIL` evidence was fabricated. Real GitHub ingestion also remains unverified because no public assessment issue was created or supplied.

After local secrets are configured, reproduce the two required functional demonstrations without changing implementation code:

```powershell
npm.cmd run agent:fixture
npm.cmd run agent:fixture:fail
```

For live GitHub ingestion:

```powershell
npm.cmd run agent -- --issue "OWNER/REPOSITORY#123"
```
