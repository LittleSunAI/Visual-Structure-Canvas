# Resume workflow

1. Run `python -B scripts/prepare_codex_migration.py` for a read-only plan.
2. Verify the newest `docs/migration-backups/codex-native-*/MANIFEST.json`.
3. Apply cleanup only with its exact plan digest and verified backup receipt.
4. Run `python -B scripts/upgrade_system.py`, then
   `python -B scripts/detect_project.py` and
   `python -B scripts/system_audit.py --strict`.
5. Inspect active SPEC/TASK source, requirements, brief, contract, references,
   state, locks, routing, and evidence. Never alter product content.
6. For control-plane-only drift, back up old locks, reroute, rerun gates, issue
   new locks, and write migration receipts. If product content changed, stop.
7. Preserve Model Execution profiles/assignments/overrides. For a locked legacy
   TASK, create pending reroute and retain the immutable old route; mark evidence
   stale only after confirmed reroute/relock.
8. Retain historical evidence and select the next dependency-ready TASK without
   starting it.
# Lifecycle v2 boundary

Start with read-only `project_lifecycle.py --action inspect`. Install, repair,
update, adoption and rollback require a plan hash, fresh project fingerprint,
verified affected-path backup and lifecycle transaction. Validate
`current-session.json`; archived/completed context is never resumed implicitly.
