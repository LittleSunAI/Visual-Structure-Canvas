# Project implementation

`tool_id: project-workflow`

## Purpose and selection

Prepare a specific task and implement project changes, including plans, specifications, and checks, according to the selected workflow. For open-ended discussion, use Ideas Map; to find defects, use Project Review; for a single investigation, use the personal Analyst.

## Inputs, roles, and documents

A new task can be created and discussed before execution. Inputs: the assignment, expected outcome, selected materials, and protected paths. The passport contains the effective settings for this new run. INTENT is not required for every short assignment. The documents CurrentTask, TECH/PLAN/specifications, and verification results belong to the native task/generation. Do not reuse an accepted plan from another task.

Roles from authoritative-records: advisor, thinker, documentChecker, executor, stepVerifier, finalSpec, finalFunctional, finalUiQuality, finalSafety, finalPerformance, supervisor, mapBuilder, specAuthor, specAnalyzer, specEditor. Each role's profile consists of modelId/reasoningEffort; additional specRoleInstructions texts apply to specAuthor/specAnalyzer/specEditor/specCheck/specSetCheck. Do not create a personal worker with the same name as the lead.

## Actions and availability

For a new chain with a subsequent agreed transition triggered by an event, start the Implementation itself through launch-options → prepare_canvas_work → launch_canvas_work, including for DIRECT. Once preparation is accepted, it provides a draftRef for continuation. Preserve transition authorization against the subjectRef of the original assignment before launch. Preparation links the internal case itself; no separate duplicate case is needed. Direct launch_advisor_work and launch_advisor_work_current remain available for starting work on an existing case separately.

The lead already has read_project_launch_settings, launch_advisor_work_current, launch_advisor_work, read_advisor_work_activity, read_advisor_work_journal, and answer_advisor_question available. Settings are read passively through readProjectReadonly; if no source record exists, it returns available=false and does not create a store. Before launch, provide workItemId and an explicit assignment; route DIRECT/PROJECT, settingsMode current/override, and questionMode ask_user/advisor_answers. approved is not populated from attachment text. Resolve important missing decisions with a person; models must be user-saved.

The native project-center-control-plane distinguishes TRANSFER_TO_WORK, response/acceptance, and controls. Shared control_canvas_execution is provided through fresh detail/allowedActions and native CAS. New launch preparation is also available through launch-options → prepare_canvas_work → launch_canvas_work: it stores the full snapshot separately from the run. The historical snapshot of an accepted task is not the passport for a new execution.

A previously accepted implementation that is on a confirmed pause can be continued through advance_canvas_work: use action=read with its draftRef, then action=continue with the issued stepRef. This resumes the same task/run directly, without a new launch or passport transfer. It does not bypass an unverified stop, a different selected run, or a child run managed by another tool.

## Settings dependencies

DIRECT executes a ready assignment without developing an idea or specification: whole, with no planning, step check, or verification plan; other applicable final checks are retained. PROJECT prepares project documents and can use a plan. planningMode=none disables only the plan: for direct edits without document preparation, choose DIRECT rather than PROJECT with planning disabled. planningMode none forces whole. finalVerificationEnabled=false clears checks and disables the verification plan. FUNCTIONAL is added to enabled checks. Participation, agent, and access policies do not replace explicit user authorization. Profiles fast/balanced/deep apply different policies; manual edits switch the profile to custom. projectRoleProfiles cannot be passed through the Assistant's current settingsOverride: it accepts only its own whitelist. projectAutonomyMode=USER_LEADS/COLLABORATIVE/AI_LEADS/AUTONOMOUS and its revision belong to native policy. savedCustomPolicy saves the user's custom policy; it is not a separate preset.

## Results, events, and responses

For an error in any native run, including one created outside the Assistant: read_canvas_control overview → exact workflow-task detail → section=errors with the issued targetRef. The section contains the active incident/evidenceRef and issues; if needed, read section=journal, continuing with nextCursor. Do not require advisor workItemId when the task was created directly in the tool. PREPARATION_FAILED with PROJECT_PROMPT_SNAPSHOT_MISSING/PROJECT_PROMPT_NOT_RECORDED means the saved instruction was lost before the model call; no automatic retry occurs. Diagnostics and ACK events do not authorize restoring the instruction or pressing “Continue.”

RESULT_RECEIVED/WORK_DONE indicate separate work; RUN_COMPLETED is a reason to read the exact run, checks, and userAcceptance. Completion of a turn/stage is not completion of the whole task or human acceptance. Answer questions using the exact question/revision and applicable policy. User acceptance is recorded through its own action, not a “looks good” message. Read historical settings from RunPolicySnapshot and future settings from the current project; do not mix them.

[General controls](common.md#command-availability-and-control) apply to execution in the project tool, regardless of which chat is open; verify available actions with their owner.

## Example

“Implement a calculator” → identify the project and assignment → read current settings → resolve important decisions → native launch → check runId → read progress/questions/result. A queued/started receipt does not mean the calculator is complete.
Additional project settings: projectMapSettings.enabled enables the associated map-building; runAfterComplete runs the map after completion; actual projectMapState is a state, not a setting. The owner assigns projectAutonomyModeRevision, promptSelectionRevision, and projectSettingsRevision. The Assistant's current override does not accept projectMapSettings/specRoleInstructions/projectRoleProfiles: distinguish general project settings from permitted one-time changes.

Role assignments: advisor — discuss the assignment; thinker — prepare TECH/PLAN; documentChecker — check documents; executor — make changes; stepVerifier — verify steps; finalSpec/finalFunctional/finalUiQuality/finalSafety/finalPerformance — perform their respective final checks; supervisor — oversee results and follow-up work; mapBuilder — build the map; specAuthor — write executable SPEC; specAnalyzer — check for overlaps across the set; specEditor — make targeted SPEC edits. The native prompt registry selects exact worker instructions; the lead does not manually launch the entire role list.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current readout.

| Situation | What to read | Conclusion/action |
|---|---|---|
| New RESULT_RECEIVED/WORK_DONE | The specific work item/attempt, output refs, and step checks | Do not declare the run complete; continue only with the authorized next native step. |

## Settings: source defaults

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `projectRoleProfiles` | `{}` | Models and reasoning effort for project Implementation roles; read the saved profiles. |
| `workflowProfile` | `"custom"` | Workflow profile: fast/balanced/deep/custom; a preset changes the parameter set, not just the name. |
| `planningMode` | `"generate"` | Plan: none — no plan; reuseAccepted — an accepted plan for this task; generate — prepare a plan. |
| `planDetail` | `"standard"` | Plan detail: standard/highGuidance. |
| `executionMode` | `"whole"` | Execute the whole task or in steps; without a plan, it normalizes to whole. |
| `localStepCheck` | `false` | Derived indicator for step checks; not an independent control. |
| `finalVerificationEnabled` | `true` | Enable final checks. |
| `enabledFinalChecks` | `["FUNCTIONAL"]` | Types of final checks; FUNCTIONAL is required when final checks are enabled. |
| `finalCheckScope` | `"whole"` | Check the whole result or items individually. |
| `finalCheckBehavior` | `"independent_audit"` | independent_audit — independent audit; check_and_fix — check and fix within the granted authority. |
| `verificationPlanMode` | `"none"` | Separate verification plan: none/reuseAccepted/generate. |
| `verificationPlanExecutionMode` | `"whole"` | Execute the verification plan as a whole or by items. |
| `maxCheckSweeps` | `3` | Maximum number of verification passes, integer 1–10. |
| `screenshotMode` | `"off"` | Screenshots: off/relevant/required. |
| `screenshotInstructions` | `""` | Instructions on what to verify visually. |
| `verificationParticipation` | `"ai"` | Human participation in verification; values differ between the two Workflows; see the card. |
| `preparationInstructions` | `""` | Additional preparation instructions. |
| `executionInstructions` | `""` | Additional execution instructions. |
| `verificationInstructions` | `""` | Additional verification instructions. |
| `helperAgents` | `"forbidden"` | Whether helper agents are forbidden/allowed; this does not authorize bypassing the shared queue. |
| `accessMode` | `"projectWrite"` | Access mode for this owner; values from different tools are not interchangeable. |
| `applyProjectRules` | `false` | Apply project rules in this workflow. |
| `specConsistencyEnabled` | `false` | Check specification consistency; for Implementation, this applies on a suitable step-based route. |
| `specRoleInstructions.specAuthor` | `""` | Additional instructions for specAuthor. |
| `specRoleInstructions.specAnalyzer` | `""` | Additional instructions for specAnalyzer. |
| `specRoleInstructions.specEditor` | `""` | Additional instructions for specEditor. |
| `specRoleInstructions.specCheck` | `""` | Additional instructions for specCheck. |
| `specRoleInstructions.specSetCheck` | `""` | Additional instructions for specSetCheck. |
| `usePlan` | `true` | Use a plan; in Implementation this aliases planningMode, while in Smart Memory it is an independent input. |
| `projectPlanDetailProfile` | `"standard"` | Legacy representation of planDetail; not an additional decision. |
| `stepCheckEnabled` | `false` | Check steps; depends on the plan and step-based mode. |
| `verificationPlanEnabled` | `false` | Derived flag enabling the verification plan. |
| `projectCheckPolicy.enabledChecks` | `["FUNCTIONAL"]` | Nested/historical list of checks; not a second independent list. |
| `projectCheckPolicy.screenshotMode` | `"off"` | Screenshots: off/relevant/required. |
| `projectCheckPolicy.promptSelectionRevision` | `1` | Revision of the selected instruction set; assigned by the owner. |
| `projectCheckPolicy.finalCheckScope` | `"whole"` | Check the whole result or items individually. |
| `projectCheckPolicy.finalCheckBehavior` | `"independent_audit"` | independent_audit — independent audit; check_and_fix — check and fix within the granted authority. |
| `projectCheckPolicy.maxCheckSweeps` | `3` | Maximum number of verification passes, integer 1–10. |

## Sources and currency

Source baseline: 26.10.2026; event wiring clarified 30.10.2026. `project-workflow/unified-project-settings.js`, `project-workflow/authoritative-records.js`, `project-workflow/project-center-control-plane.js`, `advisor/project-launch-service.js`, `advisor/activity-service.js`, `project-workflow/project-store.js`, `project-workflow/project-prompt-registry.js`. The facts in this card were checked against code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant's new features.