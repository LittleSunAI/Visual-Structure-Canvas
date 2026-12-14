# Project Cleanup

`tool_id: project-cleanup`

## Purpose and selection

Research and controlled cleanup of selected project categories. This is not a universal command for deleting directories or old builds, nor does it grant permission to delete user materials.

## Entry, roles, and documents

Session, scope `whole-project`/`selected`, `includePaths`/`protectedPaths`, categories, and policy. Nine roles: cleanupAdvisor, cleanupAnalyzer, cleanupSafetyReviewer, cleanupExecutionSpecifier, cleanupVerificationPlanner, cleanupExecutor, cleanupBatchVerifier, cleanupFinalVerifier, cleanupReconciler. Analysis, safety review, execution plan and batches, and final result are handled separately.

## Actions and availability

To continue after analysis in the accepted session, `advance_canvas_work` reads the boundary using `draftRef`, then accepts the issued `stepRef` for REVIEWING→PLANNING. Settings do not change, and no new session is created; a separate receipt is saved for the next native cycle. A background call requires a valid `inTool` for this preparation/project, not just `answerOwner` or `route`. Local permissions are visible in `preparation.policy`/`policyScope`. The project's overall pause remains in effect; a manual pause or unknown effect is not bypassed. Accepting planning into the queue does not prove that cleanup or deletion occurred.

**Assistant availability:** Reading and permitted control are available through `read_canvas_control/detail` and `control_canvas_execution`. Check whether launch, its conditions, and individual responses are available in the current descriptor or issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

The `launch-options`/`prepare_canvas_work`/`launch_canvas_work` flow provides an entry point for creating a native cleanup session. Before launch, explicitly set `scopeKind`, `policy`, `confirmation`, and `autoContinue`; the remaining parameters and models come from the current Cleanup settings. `autoContinue` applies to the boundaries within Cleanup itself, not to launching the next tool. Materials from a separate bundle are not supported through this entry point; the scope is set by project paths. A receipt confirms acceptance, not analysis or deletion. If a receipt is lost, check against the saved source session and queue; a manual pause or changed state is not bypassed by launching again.

Native `ProjectCleanupService` through `ipc/project-cleanup.js`: create/discuss, analyze/start/resume, accept required decisions, pause/stopNow; a specific accepted plan and `guarded-file-operation` are required. `Settings/read overview`, which create a directory or restore a session, do not replace the read-only provider.

## Values and dependencies

`searchPreset`: code/interface/dependencies/safe/full/custom. Categories: code/files/resources/styles/localization/dependencies/configuration/artifacts/test-leftovers/adapters/feature-flags/compatibility/public-contracts/migrations. `custom` uses explicit `categories`; other presets calculate their own set. `depth`: fast/normal/deep; `policy`: proven/verified/extended; `confirmation`: basic/standard/full; `executionStrategy`: automatic/batches/single-safe-pass. `autoContinue` applies within this cleanup's internal boundaries; it does not override an explicit pause or human review.

## Results, events, and response

Check the batches actually executed, the summary, skips and errors, and final verification. COMPLETED does not mean every candidate was removed. PAUSED/STOPPED/RECOVERY_REQUIRED require their respective continuation or reconciliation; an unknown hold is not released. Do not promise cleanup based on a single Analyst report.

[General control](common.md#command-availability-and-control) applies to tool execution in the project, regardless of which chat is open; verify available actions with the owner.

## Example

“Find unused resources; show me the plan first” → analysis/safety review → present confirmed candidates → apply only after the required decision.
The roles are: cleanupAdvisor — discussion; cleanupAnalyzer — candidates; cleanupSafetyReviewer — safety; cleanupExecutionSpecifier — executable instructions; cleanupVerificationPlanner — checks; cleanupExecutor — changes; cleanupBatchVerifier — batch review; cleanupFinalVerifier — final review; cleanupReconciler — state reconciliation. An individual worker result is not the whole cleanup.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the details below are specific to this source. The situations described below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current readout.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Cleanup plan or batch is ready | Accepted plan/categories, actual batch journal, skips/errors, and protected paths | Respect the confirmation requirement and boundary; do not treat research as completed deletion. |

## Settings: source defaults

These are source defaults, **not the user's current selection**; see the [general settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `searchPreset` | `"safe"` | Cleanup search category set: code/interface/dependencies/safe/full/custom. |
| `categories` | `["code","files","resources","styles","localization","dependencies","configuration","artifacts","test-leftovers"]` | Included categories; the range of values is determined by the owner. |
| `depth` | `"normal"` | Analysis depth; see below for the specific tool's enum. |
| `policy` | `"verified"` | Cleanup: proven/verified/extended — policy for admitting candidates. |
| `confirmation` | `"standard"` | Cleanup: basic/standard/full — confirmation level. |
| `executionStrategy` | `"automatic"` | Cleanup: automatic/batches/single-safe-pass. |
| `autoContinue` | `true` | Advances across Cleanup's internal boundaries; does not authorize the next tool. |
| `scopeKind` | `"whole-project"` | Scope: entire project or explicitly selected objects; exact enum depends on the owner. |
| `includePaths` | `[]` | Explicitly included relative paths. |
| `protectedPaths` | `[]` | Paths protected from changes. |
| `roleProfiles.cleanupAdvisor.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupAdvisor.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupAdvisor.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupAnalyzer.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupAnalyzer.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupAnalyzer.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupSafetyReviewer.model` | `"gpt-6-astra"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupSafetyReviewer.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupSafetyReviewer.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupExecutionSpecifier.model` | `"gpt-6-astra"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupExecutionSpecifier.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupExecutionSpecifier.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupVerificationPlanner.model` | `"gpt-6-astra"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupVerificationPlanner.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupVerificationPlanner.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupExecutor.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupExecutor.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupExecutor.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupBatchVerifier.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupBatchVerifier.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupBatchVerifier.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupFinalVerifier.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupFinalVerifier.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupFinalVerifier.instructions` | `""` | Additional role instructions. |
| `roleProfiles.cleanupReconciler.model` | `"gpt-6-astra"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.cleanupReconciler.reasoningEffort` | `"high"` | Role effort, supported by the model actually assigned to it. |
| `roleProfiles.cleanupReconciler.instructions` | `""` | Additional role instructions. |

## Sources and currency

Source baseline: 26.10.2026; event integration clarified 30.10.2026. `project-cleanup/constants.js`, `project-cleanup/service.js`, `project-cleanup/store.js`, `project-cleanup/guarded-file-operation.js`, `ipc/project-cleanup.js`. The facts in this card were checked against the code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant's new features.

