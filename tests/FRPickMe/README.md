# Pick Me (Fixed Route mode)

Specs for Pick Me in Fixed Route (FR) orgs: riders ask to be picked up at an
on-demand stop of a fixed route, and an operator or driver serves the request.
The full plan (feature inventory, positive / negative / edge case matrix,
phases, test data, known bugs) is in
[docs/pickme-test-plan.md](../../docs/pickme-test-plan.md).

**Status:** planning done (2026-12-04). No tests yet. P0 starts once the test
data and access in the plan's section 4 are available.

## Rules for this folder

- Every Pick Me task lives here and in `pages/FRPickMe/`, never in the
  ASAP or Settings folders.
- One phase per PR (plan section 3). Each phase covers positive, negative and
  edge cases.
- Tag `@fr-pickme`; test IDs `PM-<AREA>-NNN` (plan section 2).
- `@prod` only for read-only tests, proven with a write guard like
  `tests/ASAPOperationMode` uses. Anything that creates, assigns or rejects a
  request is staging-only (`@crud`) and cleans up after itself.
- Requests created by tests use a unique rider name (`QA-PM-<timestamp>-<worker>`)
  and a safe phone number only: creating a request sends an SMS.
- Never change the org's operation mode. Pick Me settings changed by a test are
  restored in the same test, in a serial project.
