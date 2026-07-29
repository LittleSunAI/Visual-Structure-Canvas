---
name: agent-dev-build-full
description: Execute a locked TASK with the Full Sol profile: Sol root, planner, implementer, and reviewers plus Full verification. Use only for “build full”, “Full Sol”, maximum-reliability/high-risk implementation, architecture, security, or migration; do not fall back to Terra or Luna.
---

# Full Sol Build

1. Read `references/workflow.md` completely.
2. Require the locked `legacy-full-sol`/Full Sol role snapshot and
   `verification_level=full`; verification depth alone is insufficient.
3. Verify that every required role route explicitly names a Sol slot with its
   locked Reasoning. Use separate Technical, Visual when applicable, and
   Adversarial slots.
4. Require current session/generation/incarnation and a verified targeted task
   baseline before the first product write.
5. If Sol is unavailable, stop `BLOCKED`; never downgrade.
6. Run every criterion/check and the deterministic final verifier. Respect the
   three-cycle maximum.
