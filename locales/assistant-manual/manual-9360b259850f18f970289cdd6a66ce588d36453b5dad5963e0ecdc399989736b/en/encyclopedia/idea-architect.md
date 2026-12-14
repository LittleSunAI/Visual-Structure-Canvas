# Developing ideas and preparing a plan

`tool_id: idea-architect`

## Purpose and when to use it

Refine an initial idea, create IDEA/TECHNICAL documentation, and prepare a completed standard or detailed plan. The Idea Map is enough for an open-ended conversation; developing an idea is not a required step in every short task.

## Entry, roles, and documents

A workspace belongs to a CAPSULE or GROUP subject and a project. Flow2 starts with FOUNDATION; legacy flow1 starts with IDEA. The main stages are FOUNDATION→IDEA→TECHNICAL. IDEA may be handed off to Implementation; TECHNICAL may lead to a standard or detailed plan, or to Implementation. Stage roles and the plan author/reviewer belong to their respective sessions. The model is resolved by Codex.resolveIdeaArchitectModel from the current selectedModelId/selectedReasoningEffort; plan-chain uses this path. Do not promise separate author/reviewer profiles for each stage when they are not available.

IDEA: IDEA.md, DECISIONS.md, NOTES.md, branches/**/*.md. TECHNICAL: TECH_CONTEXT.md, DECISIONS.md, RISKS_AND_GAPS.md, VERIFICATION.md, components/deep_analysis, final/TECHNICAL_DESIGN.md. Plan: PLAN.json, groups/steps, and verification documents for the relevant profile. The exact workspace/generation/revision and readiness are required.

## Settings

autonomyMode/autonomy_mode USER_LEADS/COLLABORATIVE/AI_LEADS/AUTONOMOUS; accessMode/access_mode partial/fullAccess. Initial creation uses COLLABORATIVE/partial. subjectType CAPSULE/GROUP, subjectId/subjectTitle/title, supportingRefs, basedOn/basedOnDocuments, and sourceSnapshot are inputs describing the initial idea/materials, not mutable status. flowVersion selects the native path; it is not a model setting. Plan profile standard/detailed specifies the preparation structure, not reasoning effort. Models/effort come from the current catalog; do not change user settings at your own discretion.

View state camera zoom/pan_x/pan_y, expanded_stage, hidden_documents, stage_documents, document_column_widths/document_row_heights, document_reading_preferences.font_size/brightness, global_toc_open control document presentation. Initial values are font_size18/brightness100. They do not authorize a stage transition or a change to the technical specification.

## Actions and availability

**Assistant access:** Reading and permitted control are through read_canvas_control/detail and control_canvas_execution. Check whether launch, its conditions, and individual responses are available in the current descriptor/issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

Native IdeaArchitectService/IPC methods: create a workspace/foundation, send a stage message, check readiness, prepare/commit a transition, create a plan, request an author/reviewer, and hand off a package/openImplementationChat. Whether a transition is allowed depends on the current stage contract, readiness, and revision—not on the selected tab. A SOURCE check and transactional commit cannot be replaced by a single “ready” message.

### Connected entry to the foundation and discussion

launch-options → prepare_canvas_work → launch_canvas_work. For new idea development: settingsOverride.action=new-discussion, subjectId of a selected capsule from subjects, and an optional title; workspaceId is not required. The general goal text becomes the initial idea for the foundation. One native workspace is created with initial COLLABORATIVE/partial settings, and its FOUNDATION stage starts using the saved model. For existing work: action=discussion (the default) and workspaceId address the foundation or an IDEA/TECHNICAL discussion; action=readiness separately checks IDEA/TECHNICAL readiness. FOUNDATION readiness is not checked. Settings are pinned in a snapshot; the existing PhaseQueueBoundary accepts them. A project pause is preserved. External material packages are not imported here; only the work's own materials are available.

FOUNDATION_START records the initial idea and copies of the foundation materials, then creates the first substantive versions of IDEA.md and DECISIONS.md. Accepted preparation and an unfinished transaction are preserved while waiting in the queue, during a pause, and when opening the workspace. Repeating new-discussion resumes the same work; it does not reset initial files changed by a person. A different idea requires a new assignment. Without a selected existing capsule, do not substitute a fictitious one or create one through file access. A foundation in STARTING/COMPLETED must not be launched again with a new passport; continue it through its existing native operation.

COMMITTED for FOUNDATION_START means the transition from the foundation to the first IDEA version. COMMITTED for an ordinary WORK means a saved discussion turn, which may include a question to the user. Neither event means IDEA_READY, a readiness check, authorization for TECHNICAL, or implementation. To continue after a stop, use the shared native controls for the same operation, not a new launch passport. The saved turn outcome allows the response to be published after a safe pause without submitting the prompt to the model again. If the outcome is missing or belongs to another operation after the native turn has completed, a retry is blocked until it is recovered.

For a request to “check idea readiness,” prepare a new one-time launch with action=readiness in the exact workspace. The check may update that stage's documents in a native transaction and return READY_TO_TRANSITION or NEEDS_WORK. Read the result section for the exact operation through read_canvas_control: data.readinessResult contains outcome/message, the checked sourceRevision, committedRevision, and published. This is a projection of its own native result, not a new assignment. published=false means the result has not yet been published. A completed queue alone does not mean readiness; do not replace a missing or damaged result with a successful result from another check. Even READY_TO_TRANSITION does not start the next tool or technical branch. Pause/stop/Continue apply to the same operation; rereading does not create another check.

Targeted continuation of an accepted FOUNDATION/WORK: `advance_canvas_work` read against the original draftRef returns a readiness check only for that same stage and completed version. Continue requires an active inTool=automatic or a new request from a person; route/answerOwner do not replace this requirement. Settings and profile are captured again before this stage. Once accepted, `stageReceipt` on the original assignment contains the address of the new readiness operation; read its result at that address while retaining the original assignment. A retry resumes the same launch, including when the receipt was lost, and does not lift a pause. A changed version requires a separate verification assignment. READY_TO_TRANSITION by itself does not authorize a technical branch or plan.

### Technical branch and plan

After a separate, agreed assignment, `action=technical` and workspaceId create one technical branch from the successfully checked current IDEA. Conversion, internal audit, and the first technical response run in the same existing native chain; a selected capsule, an open tab, or a retry after a lost ACK does not create a duplicate. The snapshot pins the checked revision/documents, instructions, and saved model. Access and autonomy settings are not substituted.

COMMITTED for the parent conversion does not mean the entire chain is complete. In the result section for the exact transition, `data.startupResult` contains the first technical response, its own operationId, and a published flag; a missing result must not be replaced by a status. After the entire queue is complete, `advance_canvas_work` may check readiness for that same TECHNICAL stage under the active inTool authorization. A manual pause is preserved.

After the current TECHNICAL stage passes its check, `action=plan`, workspaceId, and an explicitly agreed `profile=standard` or `detailed` start the standard plan-preparation process. The person chooses the depth profile; the model comes from saved settings. The source is the exact, checked set of technical documents; product code is not changed. The author, group checks, final review of the whole plan, and final test plan retain their own native lifecycle. The `plan-chain` receipt contains operationId, workspaceId, and planId for reading the result or controlling the operation. A retry resumes the same plan, does not reset edited documents, and does not lift a pause. PLAN_READY does not authorize implementation: handoff requires separate Implementation preparation with its own settings.

## Results, events, and responses

READY_TO_TRANSITION/NEEDS_WORK applies to a specific subject/version. COMMITTED for a transition may mean the next stage has started, not that it is complete. A READY plan must have matching current technical refs; stale refs do not pass. A user pause on downstream preparation of the final project remains in effect; reading the card does not lift it. On an event, read the relevant documents/questions by address, not every workspace.

## Example

“Develop the calculator idea; show me the result before the plan” → prepare and show the current result → continue only under active authorizations; the request to show the result does not itself add a pause.

“Show me the result and don’t move on to the plan until I’ve reviewed it” → prepare and show the result → wait for the person’s decision before transitioning.
update-settings accepts autonomy_mode/access_mode/confirm_full_access; fullAccess requires confirm_full_access=true as an explicit user decision. Workspace access and technical autonomy are stored separately with expectedWorkspaceSettingsRevision/expectedTechnicalSettingsRevision; these are not one shared revision for both areas.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the details below are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the current read from its owner.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Readiness/transition/plan prepared | Exact stage/workspace/generation/revision, check/artifact, and next contract | COMMITTED may mean a stage has started; apply the relevant wait before an authorized transition. |

## Sources and currency

Source baseline: 26.10.2026; event integration clarified 30.10.2026. `idea-architect/constants.js`, `idea-architect/store.js`, `idea-architect/service.js`, `idea-architect/phase-transition-service.js`, `idea-architect/plan-service.js`, `idea-architect/plan-chain-job.js`, `codex/chat-service.js`. The facts in this card were checked against code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant's new functions.


