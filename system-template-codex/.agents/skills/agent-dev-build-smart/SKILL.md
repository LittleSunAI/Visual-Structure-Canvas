---
name: agent-dev-build-smart
description: Implement a locked TASK using its immutable Model Execution v2 role routes and independently selected Quick/Standard/Full verification depth. Use for “build”, “реализуй TASK”, “smart build”, or ordinary scoped implementation; do not use for specification-only work or force-Full-Sol requests.
---

# Smart Build

1. Read `references/workflow.md` completely.
2. Verify the locked TASK, execution mode, effective profile hash, exact role
   routes, current session/generation/incarnation and verification level as
   separate facts.
3. Build each required signed role packet. In `agent-routing`, invoke only its
   recorded execution slot. In `current-chat-only`, execute sequentially in the
   root session and do not create project custom-agent threads.
4. Permit only the route's structured upward escalation and record configured,
   selected and actually observed truth without guessing.
5. Before the first product write, create and verify the targeted task baseline
   with `scripts/create_task_baseline.py`.
6. Execute all active criteria and applicable project checks, create fresh
   evidence, run reviews required by the verification level, then run the final
   verifier.
7. Repair within the level's cycle limit; otherwise stop with the blocker.
