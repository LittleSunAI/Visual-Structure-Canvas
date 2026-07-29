# SPEC workflow

Create `docs/specs/active/SPEC-XXX` from `docs/templates/SPEC` with `source.md`,
`overview.md`, atomic source-anchored `requirements.json`, `gaps.json`,
`decisions.md`, `system-impact.md`, `test-strategy.md`, and `task-map.json`.
Do not invent missing product choices. Group blocking questions. When ready run:

```text
python -B scripts/route_work.py --spec <SPEC>
python -B scripts/spec_gate.py <SPEC> --phase ready
python -B scripts/lock_spec.py <SPEC>
python -B scripts/spec_gate.py <SPEC> --phase locked
```

The lock freezes product content and routing. Implementation needs a separate
build request.
# Session binding

New SPEC state records the current session and generation. TASK planning writes
an explicit `source_spec_id`, SPEC lock hash, task-map entry hash and source
generation. Automatic lookup searches active work only and must be unique.
