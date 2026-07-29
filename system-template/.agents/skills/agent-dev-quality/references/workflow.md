# Quality procedure

- Checks: `python -B scripts/run_checks.py --task <TASK>`.
- Context packs: `scripts/build_context_pack.py` for `technical_review`,
  `adversarial_review`, and `visual_review`.
- Review receipts: in `agent-routing`, pass `--thread-id` and `--event-log`
  bound to the locked slot. In `current-chat-only`, omit both and preserve
  `independence=single-session`.
- Final: `python -B scripts/final_verify.py <TASK>`.

Quick runs all active criteria and Quick project checks. Standard adds
Quick+Standard project checks and Technical Review; visual criteria always need
real actual images. Full runs all project checks plus Technical, applicable
Visual, and separate Adversarial Review. Rehash current artifacts/logs before
approval. Critical criteria and required project checks cannot be excepted.
