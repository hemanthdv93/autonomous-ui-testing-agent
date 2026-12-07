# Autonomous QA Agent Run

- Run ID: 2026-12-07T09-56-29-231Z-fixture
- Status: **FAIL**
- Source: fixture
- Issue: [RFQA] Cart deliberate failure demonstration
- Primary model: gpt-6-luna
- Fallback model: gpt-6.1-terra
- Fallback used: false
- Estimated model cost: $0.002779

## Criteria

### AC-1: PASS

- Reason: Every planned observable assertion passed.
- Last action: finish:ready_for_assertion
- Expected: Visible accessibility text equals "Products"
- Observed: Found 1 exact occurrence(s).
- Evidence: evidence/runs/2026-12-07T09-56-29-231Z-fixture/observations/AC-1-004.yml, evidence/runs/2026-12-07T09-56-29-231Z-fixture/screenshots/AC-1-004.png

### AC-2: PASS

- Reason: Every planned observable assertion passed.
- Last action: finish:ready_for_assertion
- Expected: Visible accessibility text equals "Sauce Labs Backpack"; Visible accessibility text equals "Sauce Labs Bike Light"; An accessibility name starts with "Cart, 2" at a token boundary
- Observed: Found 2 exact occurrence(s).; Found 2 exact occurrence(s).; Found 1 matching accessibility name(s).
- Evidence: evidence/runs/2026-12-07T09-56-29-231Z-fixture/observations/AC-2-007.yml, evidence/runs/2026-12-07T09-56-29-231Z-fixture/screenshots/AC-2-007.png

### AC-3: FAIL

- Reason: At least one planned observable assertion contradicted the acceptance criterion.
- Last action: finish:ready_for_assertion
- Expected: Visible accessibility text equals "Sauce Labs Bolt Cutter"; Visible accessibility text equals "1"
- Observed: Exact text was not present.; Found 2 exact occurrence(s).
- Evidence: evidence/runs/2026-12-07T09-56-29-231Z-fixture/observations/AC-3-009.yml, evidence/runs/2026-12-07T09-56-29-231Z-fixture/screenshots/AC-3-009.png
