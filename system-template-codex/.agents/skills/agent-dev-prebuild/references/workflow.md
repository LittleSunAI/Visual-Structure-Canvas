# Pre-build procedure

Run `python -B scripts/pre_build_audit.py --spec <SPEC>`. Then use a fresh
`system_analyst` context to inspect the locked source/overview/requirements,
unresolved gaps, task-map coverage, dependency cycles, architecture/security
impact, test strategy, packaging/deployment criteria, reference assets, and
verification escalation. Compare semantic findings with the machine report.
Never modify locked files; list exact remediation and stop.

