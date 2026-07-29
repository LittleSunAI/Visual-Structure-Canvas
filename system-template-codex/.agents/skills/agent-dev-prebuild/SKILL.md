---
name: agent-dev-prebuild
description: Perform the deterministic and semantic read-only audit of a locked SPEC before implementation. Use for “pre-build audit”, “проверь перед сборкой”, coverage/dependency/security/packaging review; never change product code or locked SPEC content.
---

# Pre-build audit

1. Read `references/workflow.md` completely.
2. Run deterministic audit first, then a fresh semantic read-only pass.
3. Validate exact source lock, coverage, dependencies, gaps, security,
   packaging, verification levels, and TASK readiness.
4. Do not repair or implement during this workflow.
5. End with exactly `PRE_BUILD_PASSED` or `PRE_BUILD_CHANGES_REQUIRED`.

