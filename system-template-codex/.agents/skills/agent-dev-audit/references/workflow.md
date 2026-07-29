# Audit suites

Run in order:

```text
python -B scripts/system_audit.py --strict
python -B scripts/self_test.py
python -B scripts/optimization_self_test.py
python -B scripts/model_routing_self_test.py
python -B scripts/model_execution_self_test.py
python -B scripts/model_execution_migration_test.py
node scripts/model_execution_ui_test.mjs
python -B scripts/migration_self_test.py
python -B scripts/codex_native_self_test.py
python -B scripts/skill_manifest_audit.py
python -B scripts/security_self_test.py
```

Also run installed Codex strict-config/model catalog checks when available,
verify the newest backup manifest and rollback instructions, scan staged native
files/logs for secrets, and regenerate package/report metadata from fresh
receipts. Any missing required check means changes required.
# Lifecycle audit

Validate install state, package ownership/merge metadata, empty archived
namespaces, current-session consistency, exact runtime cleanup allowlist,
transaction backup/rollback receipts, lifecycle self-test and lifecycle
security self-test. A clean package must contain no active work or runtime.
