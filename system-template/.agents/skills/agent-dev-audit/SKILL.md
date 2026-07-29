---
name: agent-dev-audit
description: Set up, upgrade, detect, and strictly audit this Codex-native control plane, including skills, custom-agent TOML, routing, migration, rollback, security, and package layout. Use for “audit system”, “setup/upgrade control plane”, or validating an installation; do not implement product features.
---

# Audit the control plane

1. Read `references/workflow.md` completely.
2. Keep audit/dry-run phases read-only; mutation requires a verified backup and
   explicit upgrade/apply step.
3. Validate all 15 role contracts, 36 generated execution slots, exact builtin
   matrices, install state, current session, runtime ownership, lifecycle
   transaction invariants, migration idempotency and package hashes; run every
   suite in an isolated copy.
4. Store full outputs and a compact machine-readable summary.
5. Do not claim PASS when a required suite is skipped or stale.
