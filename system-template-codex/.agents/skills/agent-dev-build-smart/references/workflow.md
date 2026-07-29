# Smart Build procedure

Run the locked task gate and read the already locked `routing.json`; do not
rewrite routing after `plan-lock.json` exists. Select the logical implementation
role from the locked process profile and build `context/<role_id>.md`.
In `agent-routing`, invoke exactly its `execution_slot`; if it returns a valid
structured escalation, follow only its locked `allowed_escalation`. In
`current-chat-only`, execute the packet in root and record no project child.
Keep the locked role matrix immutable. Persist actual spawn attempts and the
non-empty receiver thread IDs with `record_agent_run.py`; failed attempts and
the final completed upward fallback live in the runtime receipt, not in a
rewritten `routing.json`. Save the original Codex JSONL under
`TASK/evidence/runtime/`, pass its relative path as `raw_event_log`, and retain
it unchanged. Root prose, a regex-shaped invented ID, or an empty receiver list
is not evidence.

After implementation run `run_checks.py`. For Standard/Full, execute
`technical_review`; for active visual criteria execute `visual_review` on real
screenshots; for Full separately execute `adversarial_review` without
first-review prose. In agent routing, `write_review.py` receives the event log
and bound thread ID. In current-chat-only it receives neither and records
`single-session`. Only `final_verify.py` establishes completion.

When spawning a named custom agent, use a fresh no-history fork
(`fork_turns="none"`); a full-history fork inherits the parent agent type and is
not evidence that the requested role ran.
# Lifecycle pre-write gate

The locked TASK must match current `session_id`, generation and
`task_incarnation_id`. Before the first product write, run
`create_task_baseline.py` for the exact planned paths and preserve its verified
receipt. Stale context or historical TASK location is blocking.
