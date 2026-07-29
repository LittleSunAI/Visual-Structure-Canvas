---
name: agent-dev-resume
description: Safely inspect, clean, upgrade, relock, and continue a copied or existing project under this Codex control plane. Use for “продолжи проект”, “resume project”, migration from OpenCode/Copilot, or when active locks/evidence may belong to an older control-plane version; do not use to implement product work.
---

# Resume an existing project

1. Read `references/workflow.md` completely.
2. Work read-only through inventory, backup verification, detection, strict
   audit, lock comparison, and migration planning.
3. Apply cleanup/relock only after a verified backup and only through the
   deterministic scripts named in the reference.
4. Preserve completed work, historical routes/evidence, custom profiles,
   task-type assignments, TASK overrides and unknown future fields. A migrated
   locked TASK receives pending reroute; never rewrite its snapshot silently.
5. Inspect installation/session health through `scripts/project_lifecycle.py`.
   Repair/update/adoption must use its Preview plan and transaction wrapper;
   do not invoke blind overlay or cleanup directly.
6. Reject stale session/generation/incarnation context and stop with exactly
   `MIGRATION_READY` or `MIGRATION_CHANGES_REQUIRED`.
