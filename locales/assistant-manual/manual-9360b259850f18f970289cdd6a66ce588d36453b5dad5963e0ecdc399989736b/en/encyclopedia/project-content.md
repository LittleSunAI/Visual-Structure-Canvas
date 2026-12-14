# Project Content / Population

`tool_id: project-content`

## Purpose and selection

Search for existing text and media, evaluate them, prepare and review materials, and apply them separately. Do not confuse finding a file with reviewing the quality of its contents, or creating text with implementing it.

## Inputs, roles, documents

Task: title, settings, requirements, selectedMaterialIds, instructionIds, groups; additional fields: materialRequirements/importAssignments. The materials catalog, instructions, imported resources, and operation input/result/receipt remain with the owner. Roles: advisor, analyst, editor, material-reviewer, executor, implementation-reviewer. executor uses the associated native Workflow, not a separate arbitrary Content model turn.

## Settings and inputs

settings.analysisTypes = text/image/audio/video, initially []; without a selected type, analyse/discuss must not be presented as configured work. settings.fixMode immediate/collect, initially collect; settings.roleProfiles[role] = modelId/reasoningEffort override the saved selectProfiles. Native records the promptRef revision. requirements/materialRequirements/groups define requirements at the task/material/group level. For text: language/style/structure/theme, length.unit characters/words/paragraphs with min/max≥0 and min≤max, and typography as a requirement for actual rendering. Requirements are layered task→groups→material; undefined or an empty string inherits, null clears, and incompatible groups require an explicit decision. A literal instruction checks the exact text and the fragment address. Semantic preferences and typography cannot be verified by a length count alone. This is an open content object, not a universally required questionnaire. importAssignments links a verified importRef to scope task/material/group/new.

The operations discuss/discover/evaluate/prepare/apply/prepare-and-apply/import/receive have different inputs. Evaluate: kind errors/quality/balance; scope project/materials, explicit materialIds/catalogRevision for materials, and text/criteria as free-form content. Prepare: agreed selection, groups/tasks, fixMode, and selected refs. Receive link/file accepts 1–100 HTTP(S) resources with type text/image/audio/video, title/usage, and optional scope; file here means a resource address, not an arbitrary absolute path. Search receiving has a separate native route: method link/file and searches 1–100 with query≤4000, type, and exact scope; connectivity is determined by DiscussionRunner.supports and readContentSearchTurn. A pure search-receive-plan does not perform IO or launch anything. method generate is currently rejected: no generation provider is connected. Image preparation requires an actually assigned, owned image; supported formats are png/jpeg/jpg/webp. Audio/video require an actually assigned, owned replacement, with no generation or semantic decoding. Evaluation of selected materials currently supports targeted text findings; image/audio/video must not be silently substituted with an evaluation of the whole project.

## Actions and accessibility

Assistant's addressed entry point: `read_canvas_control(view="launch-options", toolId="project-content")` → `prepare_canvas_work` → `launch_canvas_work`. For a new task, explicitly agree on `analysisTypes` (a non-empty set of text/image/audio/video) and `fixMode` (immediate/collect); `requirements` is an optional object of requirements appropriate to the task. The standard owner records the other settings, saved role models, and selected instruction revision. Substituting roleProfiles through this entry point is prohibited. Submission creates a separate native task and one discuss operation for its advisor; it does not automatically apply materials. The receipt addresses `content-task`/taskId; the queue and immutable input are addressed separately by operationId. Reconfirming does not create a second conversation. If the draft was changed manually, the outcome is unknown, or the instruction selection changed, do not silently recreate the task. This entry point does not yet accept an external set of materials; importing and subsequent execution require their own provided commands.

**Assistant access:** reading and permitted control are through read_canvas_control/detail and control_canvas_execution. Check whether launch, conditions, and individual responses are available in the current descriptor or issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

Native project-content:save/read/command, execution-context/command; read endpoints task/operation/conversation/material/imported-page/accepted-set/evaluation-report and metadata receipts. read overview initializes the store, so it is not a passive read for the Assistant. Use the readonly provider through the Task Center. Saving requirements, transferring materials, accepting a prepared set, and apply are separate actions.

## Results, events, and responses

A found URL is not a downloaded resource. A found media path/hash does not mean its pixels were viewed or its audio was heard. An evaluation report may be partial and does not accept materials. A prepared/reviewed set has not yet been applied. When applying, check the parent/child Workflow, paired input and implementation review, and whether the source revision/selected refs are current. A receipt for stopping/reading does not mean the content was successfully implemented.

[General control](common.md#command-availability-and-control) applies to execution of the tool in the project, regardless of which chat is open; the owner determines which actions are available.

## Example

“Find the project's images and evaluate the relevant ones” → discover with image → catalog/constraints → explicitly evaluate a supported subject. Do not claim “I checked all the pictures” based on a path index.
Additional instruction scopes: task, group, material, exact fragment, or new content; literal preserves the exact text, while semantic captures meaning-based preferences. Do not transfer an instruction tied to an old fragment/sourceVersion to a changed source. For multimedia, describing the file to be created is not enough.

advisor discusses and guides; analyst searches/evaluates; editor prepares materials; material-reviewer reviews prepared materials; executor performs the associated application; implementation-reviewer reviews the applied result. Assignment depends on operation type, not on an arbitrarily selected UI chat.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current read of the state.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Discovery/evaluation/preparation/application completed | The specific operation type and immutable input/result, accepted set/child Workflow where applicable | Do not equate indexing, evaluation, preparation, acceptance, and application. |

## Sources and currency

Source baseline: 26.10.2026; event connectivity clarified 30.10.2026. `project-content/service.js`, `project-content/contracts.js`, `project-content/roles.js`, `project-content/role-assignments.js`, `project-content/evaluation-request.js`, `project-content/preparation-input.js`, `project-content/receive-request.js`, `ipc/project-content.js`, `project-content/material-requirements.js`, `project-content/text-material-checks.js`, `project-content/evaluation-selection.js`, `project-content/preparation-capability.js`, `project-content/search-receive-plan.js`, `project-content/discussion-runner.js`, `project-content/role-turn-adapter.js`. The facts in this card were checked against the code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant's new features.

