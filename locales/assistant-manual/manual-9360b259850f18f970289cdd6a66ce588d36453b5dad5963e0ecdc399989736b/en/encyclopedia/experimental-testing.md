# Experimental Testing

`tool_id: experimental-testing`

## Purpose and selection

An isolated sandbox for tasks, observation series, and comparing variants. Use it to experiment with behavior; do not treat it as a verified primary project.

## Entry, roles, and documents

First, use the standard working-copy preparation process (`preparation READY`), then provide the task `title`/`groupId` and settings; materials/notebook, a series of probe runs, and analysis follow. The advisor/collection/analysis/executor roles use separate saved models. Changes apply to the variant; applying them to the original project is a separate promotion/recovery operation.

## Actions and availability

**Assistant access:** reading and permitted control are through `read_canvas_control`/detail and `control_canvas_execution`. Check whether a launch, its conditions, and individual responses are available using the current descriptor and issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

Connected entry: `read_canvas_control` with `view=launch-options` and `toolId=experimental-testing` → `prepare_canvas_work` with `settingsOverride.analysisMode` (`on-demand` or `after-series`) → `launch_canvas_work`. All four models, effort, and instructions come from the current saved settings. This entry does not support external `materialRefs`; they must not be silently discarded.

If there is no working copy, the receipt indicates `nativeKind=testing-preparation`: this is a project operation without a `taskId`. After copying is confirmed complete, read `advance_canvas_work` for the original `draftRef`; if continuation is permitted, `action=continue` creates one task and passes the advisor the original request along with the current supplemental human instruction, if one arrived after the working copy was prepared. A repeated handoff preserves the message already received. A service event is not substituted for a human instruction. If the copy is already ready, the initial launch creates the task immediately and passes along the request. The discussion receipt contains `testing-task`, `taskId`, and `operationId`; queue acceptance does not yet mean the model has responded.

The handoff to the advisor does not itself start a probe. After the advisor's completed response, read `advance_canvas_work` again for the original `draftRef`. Saved proposals `start-run`, `start-analysis`, and `start-changes` from that accepted discussion are connected: if continuation is permitted, a separate `continue` accepts one native operation in the same task. A probe requires a nonempty list of probes; analysis requires specific completed results from that task; changes require that task's specific completed analysis with `pendingChanges`. Changes are made only in the working copy; the original project is not changed. The native task uses the current settings; a new run saves a snapshot of them. Repeating the command returns the same acceptance. An unconfirmed handoff must not be blindly repeated.

In this entry flow, the advisor returns only a proposal to the managing Assistant. Canvas maintains the link to the current message; the model does not need to rewrite the request in a service field. A proposal does not authorize execution: first account for the human instruction, the request's constraints, and the permission to continue within the tool. This mode does not change the rules for automatic actions in the regular native Testing chat.

This is not an arbitrary launch command: if the advisor has not prepared a supported proposal for the current request, the next step is unavailable. To send a new message to an existing advisor, make a new one-time preparation with `settingsOverride.taskId`, without `analysisMode`. The `goal` text is passed to the same native task chat, retaining that task's models and materials. Choose `taskId` from the current descriptor/Task Center; no new task is created. A revision that changed before acceptance, incomplete recovery, or a stopped discussion blocks a new handoff; resume a stopped operation through the standard controls.

Applying changes to the original is a separate pair of actions, not an automatic consequence of a good result. `action=prepare-promotion`, `taskId`, and the `runId` of a completed probe create a native candidate; the original project is not changed yet. Read the candidate and its material constraints. Applying it requires a separate instruction with `action=confirm-promotion`, `taskId`, `candidateId`, and the `candidateRevision` of that exact ready candidate. Preparation returns the selected files from the native diff. If there is no ready, nonempty candidate, or if it has changed, the application is not accepted. The native executor also checks the original project against `sourceAnchor` and maintains the existing application/recovery journal. A manual pause is preserved. Repeats are checked against the previous command and receipt; an unknown effect is not blindly repeated. Requests to compare, show, analyze, or prepare a candidate do not authorize applying it to the original. General stops do not replace a stage transition. Manual pauses and waits for stop confirmation are preserved; recoverable older work is resumed through its general controls.

Native `ExperimentalTestingService`: `prepare/createTask/updateTaskSettings`, `run/analysis/change`, and `variant/promotion` methods through `ipc/experimental-testing.js`; exact task/run/variant addresses are required. Settings changes check `expectedTaskRevision`; a run saves `settingsSnapshot`. The model does not directly edit service `history/measurements/dataset`.

## Reading task results

Brief detail shows the task and its state but does not list results. For this task's `targetRef`, read `read_canvas_control` with `view=section` and `section=result`—specifically `result` in the singular. `data.operations.items` contains the task's `runId`/`analysisId`/`changeId`, candidates, and applications. The probe list is also available in `section=work`, `data.runs.items`. Candidates: `section=changes`, `list=candidates`; actual applications: `list=applications`. Both lists are returned in `data.promotions.items`, including `candidateId`/revision/status or `applicationId`. If there is a cursor, read the required page. Do not use `taskId` in place of `runId`, and do not ask the user to find a technical ID. Reading the source file does not prove an experimental result or candidate preparation.

## Values and dependencies

`profile`: fast/balanced/deep/custom. Changing the preset applies its roles/effort/analysisMode; `customSettings` preserves its own set. This can change models, so the Assistant must not switch presets on its own for the sake of speed. `analysisMode`: on-demand/after-series. Saved `advisorInstructions`/`collectionInstructions`/`analysisInstructions`/`executorInstructions` apply to their respective roles. The task defines the exact probe/measurement content, not a rigid general template.

## Results, events, and response

Distinguish sandbox readiness, series completion, analysis readiness, variant changes, and confirmed application. Resume uses the saved `settingsSnapshot` of the previous attempt. `STOPPED`/`FAILED` with a recoverable cause do not permit a duplicate new run. Verify a change commit or file recovery using the native receipt and journal hold. Do not present experimental findings as facts about production without appropriate verification.

[General control](common.md#command-availability-and-control) applies to tool execution in the project, regardless of which chat is open; verify available actions with the owner.

## Example

“Compare two calculation variants using test data” → isolated variant → series/measurements → analysis; transferring a selected change to the original project requires separate authorization.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current readout.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Working copy is ready | The exact `testing-preparation`, confirmation that the queue operation completed, the original `draftRef`, and available `advance_canvas_work` | If `inTool` continuation is permitted, continue by creating a task and starting the discussion. Do not report that the experiment is complete. |
| Advisor responded | The exact `testing-task`/`operationId`, the saved response and `requestedAction`/`actionDeferred`, and the next `advance_canvas_work` | The proposal has not yet been executed. If permitted, accept the available probe/analysis, then read the new `operationId` from the receipt. Do not start changes or promotion through a workaround. |
| Series/analysis/variant change completed | The corresponding run/analysis/change/variant and `settingsSnapshot` | Do not transfer the conclusion to the original project without a separate promotion and evidence for it. |

## Settings: source defaults

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `profile` | `"balanced"` | Profile for this tool; not a universal profile for all tools. |
| `advisorModel` | `"gpt-5.6-luna"` | Model for the experimental task advisor. |
| `collectionModel` | `"gpt-5.6-luna"` | Model for collecting experimental data. |
| `analysisModel` | `"gpt-6-astra"` | Model for analyzing the experiment. |
| `executorModel` | `"gpt-5.6-luna"` | Model for changing the experimental variant. |
| `reasoningEffort` | `"high"` | Role effort supported by its actual model. |
| `analysisMode` | `"on-demand"` | Experiment mode: on-demand/after-series. |
| `advisorInstructions` | `""` | Instructions for the experimental task advisor. |
| `collectionInstructions` | `""` | Instructions for data collection. |
| `analysisInstructions` | `""` | Additional analysis instructions. |
| `executorInstructions` | `""` | Instructions for the experimental task executor. |

## Sources and currency

Source baseline: 26.10.2026; event connections clarified on 30.10.2026. `experimental-testing/service.js`, `experimental-testing/store.js`, `experimental-testing/variant-service.js`, `experimental-testing/promotion-service.js`, `ipc/experimental-testing.js`. The facts in this card were checked against the code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant's new features.

