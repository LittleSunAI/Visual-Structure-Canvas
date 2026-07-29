# Full Sol procedure

Validate the locked TASK and its already locked Full Sol role snapshot; do not
reroute after locking. Assert every required role has `model=sol`, an explicit
Reasoning and a generated Sol slot, and assert Full verification. Follow the
Smart Build evidence sequence, but invoke only those locked Sol slots.
Technical and Adversarial reviews must be separate contexts;
Visual review is required for active visual criteria. Do not call two Sol
contexts cross-model review. `final_verify.py` is the only completion authority.
Spawn every named custom agent with `fork_turns="none"`; full-history forks
inherit the parent agent type and cannot prove the requested role ran.
Record separate completed `change_planning` and selected implementation role
receiver threads with `record_agent_run.py`. Full Sol has no runtime fallback; missing receiver
identity is `BLOCKED`. Technical and Adversarial review receipts must also have
distinct non-empty thread IDs present in a hashed raw Codex JSONL saved under
`TASK/evidence/runtime/`. Visual Reviewer uses a third distinct review thread
when visual review applies.
# Lifecycle pre-write gate

Full Sol does not bypass lifecycle isolation. Require current
session/generation/incarnation and a verified targeted baseline before any
product write. Never restore product with repository-wide Git commands.
