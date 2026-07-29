# Ownership и merge matrix

| Категория | Примеры | Strategy | Replace condition |
|---|---|---|---|
| Managed block | `AGENTS.md`, `.gitignore` | `managed-block` | markers valid; user text preserved |
| Structured config | `agent-system.config.json`, `.codex/config.toml` | `structured-merge` | owned keys only; unknown fields preserved |
| Package-owned | `scripts/*.py`, system docs/templates | `replace-owned` | missing or actual hash equals installed hash |
| Namespace | `docs/tasks`, `docs/specs`, `docs/agent-system` | `namespace-add` | parents are directories; siblings untouched |
| Generated state | install/session state, receipts | `generated` | written only by validated transaction |
| User-owned | product, tests, assets, unknown docs/scripts | `preserve-user` | never automatically replaced or deleted |
| Historical work | completed/archived TASK/SPEC | `preserve-history` | explicit source reference only |
| Runtime | entries from `runtime-ownership.json` | manifest cleanup policy | validated identifiers and containment |

Directory-wide ownership is forbidden. File/directory collision, malformed
managed markers, binary text merge, symlink/junction escape and
case-insensitive duplicate are blocking conflicts.
