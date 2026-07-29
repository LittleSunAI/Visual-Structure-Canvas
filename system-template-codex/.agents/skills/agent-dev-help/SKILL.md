---
name: agent-dev-help
description: Explain which agent-dev skill or workflow phrase to use and what mode it selects. Use for “что написать”, “какой skill выбрать”, command migration help, or workflow guidance; never run scripts, change state, or start implementation.
---

# Workflow help

Answer briefly with one recommended `$agent-dev-*` skill, an example user phrase,
and the expected stop condition. Explain `/skills` when useful. Distinguish
verification level from model tier. Do not execute commands or mutate files.

Core mapping: resume → `$agent-dev-resume`; SPEC → `$agent-dev-spec`; pre-build
audit → `$agent-dev-prebuild`; Smart Build → `$agent-dev-build-smart`; Full Sol
→ `$agent-dev-build-full`; checks/review → `$agent-dev-quality`; status/levels/
stop/retry/change → `$agent-dev-control`; setup/upgrade/audit → `$agent-dev-audit`.
