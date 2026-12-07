# Evidence

Actual execution artifacts are written under `evidence/runs/<run-id>/`.

Run artifacts are not globally ignored so reviewed evidence can be included in the assessment submission. Review each run for secrets or environment-specific data before committing it; remove unreviewed runs from the submission.

Raw Playwright trace directories are ignored by Git because browser traces can preserve form-input values. Committed evidence uses redacted action logs, accessibility observations, criterion-boundary screenshots, assertion records, and final reports.

Do not copy or fabricate evidence. If a key, browser, GitHub issue, or network dependency is unavailable, retain the generated `BLOCKED` report and state the exact blocker.

Expected files for a completed live run:

```text
issue.json
plan.json
actions.jsonl
observations/
screenshots/
AC-*-assertions.json
report.json
report.md
```
