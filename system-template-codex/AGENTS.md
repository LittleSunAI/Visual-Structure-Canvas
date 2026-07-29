<!-- AGENT-DEV-SYSTEM:BEGIN -->
# Managed Agent Development for OpenAI Codex

Version: **2.1.0-codex**

## Purpose and boundaries

This repository contains a product and its agent-development control plane.
Product files implement user behavior. The control plane is `AGENTS.md`,
`.codex/`, `.agents/skills/`, `agent-system.config.json`, `scripts/`, and the
workflow material under `docs/`.

Never treat control-plane work as permission to change product code, product
tests, locked requirements, reference screenshots, or completed SPEC/TASK.

## Project lifecycle

- Use only `docs/agent-system/current-session.json` and its explicit active TASK.
- Do not read completed/archived work without an explicit source reference.
- Do not import old decisions or review verdicts into a new TASK automatically.
- Never mutate lifecycle state without a validated Preview plan and verified
  affected-path backup.
- Never use blind unzip, `git reset --hard`, `git clean`, or project-wide
  destructive Git commands.
- Before the first implementation write, create a task baseline with
  `scripts/create_task_baseline.py`.
- Context with a stale session, generation, incarnation, lock, or route is
  rejected. Lifecycle commands are implemented by `scripts/project_lifecycle.py`.

Detailed procedures live in `.agents/skills/*/SKILL.md`; use `/skills`, an
explicit `$agent-dev-*` mention, or the matching skill description. Architecture,
schemas, and quality details live under `docs/architecture`, `docs/templates`,
`docs/quality`, and `docs/verification-policy`.

## Phase boundaries

- SPEC/idea work creates, gates, routes, and locks documents only, then stops.
- Pre-build audit is read-only and stops with `PRE_BUILD_PASSED` or
  `PRE_BUILD_CHANGES_REQUIRED`.
- Product implementation begins only through Smart Build or Full Sol Build.
- A decision change is explicit, updates affected locks/evidence, and stops by
  default.
- Existing/copied projects use the resume workflow before any build.
- No **fully verified** completion claim is valid without the deterministic
  `final-verdict.json`. A task whose explicit verification level is None may
  finish only as `executed_unverified`, unless a stricter project policy applies.

For a Visual Structure Canvas Task Center job, the read-only analysis and the
later user-approved execution are separate requests. The approved execution is
an explicit build authorization and may orchestrate the gated phases
sequentially in one background job, as defined by
`CAPSULE-APP-CODEX-CONTEXT-RU.md`. Execution-level lifecycle gates, locks and
baselines remain mandatory. Review and final verdict are mandatory only when
required by the selected verification level or an explicit project policy; any
applicable blocker stops the job.

Locked SPEC/TASK content is immutable. If product content, acceptance criteria,
brief, contract, or reference screenshots must change, return to the applicable
planning phase and issue a new lock. Never silently weaken a criterion or check.

## Two independent axes

Always record separately:

1. verification level — None, Quick, Standard, or Full;
2. model execution — execution mode, profile, role model and Reasoning.

Verification precedence is:

```text
explicit TASK override
→ non-auto project policy
→ explicit contract level
→ automatic risk routing
→ mandatory safety escalation
```

- None: do not run the verification route; report `executed_unverified` and
  never call the result verified.
- Quick: all active criteria, Quick project checks, no independent review, one
  automatic repair cycle.
- Standard: all active criteria, Quick+Standard checks, real visual evidence
  when applicable, Technical Review, two repair cycles.
- Full: all criteria and project checks, Visual Reviewer when applicable,
  Technical Review plus Adversarial Review, three cycles.

Full verification never selects a model. Full Sol remains a compatibility
profile that explicitly assigns Sol to every role.

## Model routing and truthfulness

`model_execution` is the source of truth. Resolve the immutable role matrix
into `routing.json` before work. `agent-routing` invokes the exact generated
execution slot recorded for each role; never guess a model from risk score.
Only a valid structured refusal can use the recorded upward chain:

```text
Luna → Terra → Sol
Terra → Sol
Sol → BLOCKED
```

In `current-chat-only`, do not invoke project custom agents. Execute each role
contract sequentially in the root session and record `executor=root-session`,
null slot/thread/model when runtime metadata is absent, and
`independence=single-session` for review passes.

Root resolves every required role, passes its signed role packet to the locked
slot, and does not replace the returned role artifact with an unrecorded
decision. With `agents.max_depth=1`, root performs escalation by starting the
next sibling slot.

Never claim a requested or actual model unless orchestration/runtime evidence
records it. If actual model metadata is unavailable, store `null`/unknown. Two
Sol review contexts are independent reviews, not cross-model review.

## Context packs

Before every role, generate its logical role pack:

```text
context/<role_id>.json
context/<role_id>.md
```

Include the locked contract, linked requirements/gaps/decisions, direct
dependencies, deterministic changed-file manifest, and fresh evidence summary
needed by that role. Do not routinely load the entire SPEC/repository, successful
command output, or the first reviewer's prose into adversarial review. Record a
needed expansion with `scripts/record_context_expansion.py`.

## Evidence and review invariants

- Execute real checks; preserve redacted full stdout/stderr under
  `evidence/machine/logs/` and keep their hashes in receipts.
- Any source, contract, route, policy, screenshot, manual artifact, or log change
  makes dependent evidence stale.
- Visual approval requires actual PNG/JPEG screenshots, reference images,
  viewport, dimensions, and hashes. HTML/CSS or prose is not visual evidence.
- Reviewers are read-only and never edit product code.
- Adversarial review receives contract, changed files, and fresh evidence, but
  not the first reviewer's prose.
- Critical/non-waivable criteria cannot be deferred or waived. Required project
  checks cannot be skipped.
- The final verifier independently validates locks, routing, evidence freshness,
  required reviews, exceptions, and current file hashes.

## Safe migration

Before control-plane migration, create and verify a SHA-256 backup inside
`docs/migration-backups/`. Reject absolute, traversal, drive/UNC, symlink, and
junction escapes. Preserve product code, tests, active/completed work, and old
receipts. Reissued locks must prove unchanged product content; old evidence is
historical until revalidated.

Only safe legacy/cache artifacts may be removed after verified backup:

```text
.opencode/  opencode.json  .pytest_cache/  .mypy_cache/  .ruff_cache/
__pycache__/  *.pyc  *.pyo
```

Legacy Copilot customization under `.github/agents`, `.github/prompts`,
`.github/instructions`, `.github/skills`, and `.github/copilot-instructions.md`
may be archived only when unrelated `.github` files are preserved.

## Reporting

Keep chat reports compact: outcome, verification level, implementation tier,
fallback/actual-model truth, changed files, check summary, receipt/final-verdict
paths, and blockers. Full command logs and detailed reports stay in files.
<!-- AGENT-DEV-SYSTEM:END -->
