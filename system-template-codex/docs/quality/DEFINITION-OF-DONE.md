# Definition of Done

A task is complete only when all requirements below are true.

## Contract

- `brief.md` and `contract.json` contain no placeholders.
- Every criterion is atomic, observable, and uses one primary verification type.
- `execution_profile` is fixed before lock.
- The locked contract, control plane, and visual references have not changed.

## Implementation and tests

- Changes stay within scope and preserve compatibility.
- Automated and integration commands pass with current source fingerprints.
- Required project-wide checks pass.
- Manual-reproducible criteria have fresh `evidence/manual/AC-XX.json` receipts.
- Tests, assertions, expected outputs, baselines, and tolerances were not weakened merely to pass.

## Visual quality

- Every required state has a valid actual screenshot at the recorded viewport.
- Reference images match the hashes captured at task lock unless updates were explicitly authorized.
- Clipping, overlap, hierarchy, readability, interaction states, responsiveness, and runtime errors were inspected.
- An independent `VISUAL_APPROVED` receipt exists.

## Independent review

- A separate Reviewer evaluates every criterion and current evidence.
- The review is bound to the current contract, source fingerprint, and machine receipt.
- The final verifier returns `PASSED`.

Model confidence, a chat statement, or a human-readable report without receipts is not completion evidence.


## Quality exceptions

A criterion may be unresolved only with a valid user-authorized receipt:

- `defer` requires an existing follow-up TASK and produces `PASSED_WITH_DEBT`;
- `waive` records explicit accepted risk and produces `ACCEPTED_WITH_WAIVER`.

Critical/non-waivable criteria and required project checks cannot use exceptions. An exception is not a passing test.
