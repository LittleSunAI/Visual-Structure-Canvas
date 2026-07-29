---
name: agent-dev-spec
description: Analyze a product idea or source brief into a source-anchored SPEC, resolve decisions, pass gates, route, and lock it. Use for “создай SPEC”, “разбери ТЗ”, product idea/specification work; never use it to implement code or start a TASK build.
---

# Create and lock a SPEC

1. Read `references/workflow.md` completely.
2. Use `spec_architect` for requirements and `decision_architect` only for real
   ambiguity or tradeoffs. Both roles remain read-only for product code.
3. Run deterministic gate, route, and lock only after blocking gaps are closed.
4. Bind the SPEC to current session/generation. TASK map entries must create
   explicit TASK→SPEC metadata; ambiguous legacy lookup is blocking.
5. Report created files, decisions, gaps, TASK map, route, and lock.
6. Stop after the SPEC lock; do not invoke any implementer.
