---
name: agent-dev-quality
description: Run or inspect TASK checks, visual evidence, Technical/Adversarial review, quality exceptions, and deterministic final verification. Use for “проверь”, “review”, “visual check”, “final verify”, or evidence inspection; do not edit product code while acting as a reviewer.
---

# Quality workflow

1. Read `references/workflow.md` completely.
2. Determine the locked/resolved verification level and active exceptions.
3. Run only the applicable checks/reviews using the exact locked role routes.
   In `current-chat-only`, record separate sequential passes with
   `independence=single-session`, never independent-agent review.
4. Reviewers remain read-only; fixes return to the implementer in a new cycle.
5. Never replace actual screenshots or command execution with prose.
6. End with the deterministic final-verdict path and its exact verdict.
