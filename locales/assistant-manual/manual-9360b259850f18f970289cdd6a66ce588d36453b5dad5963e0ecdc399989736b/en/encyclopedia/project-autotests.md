# Automated tests

`tool_id: project-autotests`

## Purpose and selection

Discovering, running, diagnosing, and preparing tests in the project. This does not replace checking the entire project or manual visual acceptance.

## Inputs, roles, documents

Select existing paths/kind and the failed/quick/excludeSlow/excludeUi/excludeReal filters. The author role creates tests, the diagnostician explains failures, and the reviewer checks them. Profile: roleProfiles[role]: model/reasoningEffort/instructions. A run saves the selection, baseline, settings snapshot, individual results, and summary.

## Actions and accessibility

**Available to the Assistant:** reading and permitted control through read_canvas_control/detail and control_canvas_execution. Check whether launch, conditions, and individual responses are available in the current descriptor/issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

The connected flow is launch-options → prepare_canvas_work → launch_canvas_work. Pass only an explicit selection in settingsOverride, as specified by the descriptor; the remaining settings and models come from the saved snapshot. Documents do not replace the selection of existing tests. If a receipt is lost, Canvas checks the source native run and acceptance of its reference through the shared queue; if acceptance is missing, it restores acceptance for the same run without running it again.

Native project-autotests methods: refresh, run, run-state, conversation, control, update-settings, advisor-message, attachments, execution-context/command. overview triggers recovery/refresh and is not a read-only operation. For the passive Task Center, use settingsReadonly and the addressed native provider. Settings writes check expectedRevision; a stale form does not overwrite newer settings.

## Dependencies

quickSeconds: 1–300; slowSeconds: 2–3600 and no less than quickSeconds; historyLimit: 10–500. historyDays exists in settings, but do not treat it as proof that cleanup has already occurred. Run filters and the excludeReal/excludeNetwork defaults differ; the actual selection snapshot takes precedence over the current UI toggle. Do not expand the test set when reading results. Do not run real/network tests because of a retry without permission.

## Results, events, and response

COMPLETED means the runner finished, not that the tests passed. Read passed/failed/error/skipped/todo/blocked/canceled, selectionCount/finishedCount, partial/staleResult, and exitCode. Changes to baseline files make a previous result stale. A stop must be confirmed for the process tree belonging to this run on Windows; the absence of a process in a single process list is not sufficient confirmation. A model's “checked” message does not replace run results.

[General control](common.md#command-availability-and-control) applies to execution of the tool in the project, regardless of which chat is open; check available actions with the owner.

## Example

“Run the quick unit tests, without real or UI tests” → exact selection → runner → summary with coverage. A separate diagnostician's diagnosis of a failed test does not make that test pass.
selection.kind: unit/integration/ui/smoke/real; selection.paths and the quick/failed/excludeSlow/excludeUi/excludeReal flags are the permitted captureSelection whitelist. excludeNetwork is in settings and is not an allowed arbitrary selection field. Do not pass a nested envelope instead of selection.

excludeNetwork/historyDays were found in saved defaults, but their use by the current runner/retention mechanism is unconfirmed: a search for consumers in project-autotests finds only the source settings. Therefore, these fields do not promise network blocking or cleanup after 30 days. historyLimit, quickSeconds, and slowSeconds have actual consumers.

The read-only owner explicitly marks unappliedSchemaFields: excludeUi/excludeReal/excludeNetwork/historyDays. The effective excludeUi/excludeReal values must be recorded in the historical selection; quick/slow thresholds filter selection by duration and are not runner timeouts.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the details below are specific to this source. The situations described below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current state reading.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Runner finished the test set | Saved selection, test results, partial/staleResult/exitCode | Report the actual outcome; diagnosis does not replace a newly confirmed run. |

## Settings: source defaults

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `quickSeconds` | `2` | Quick-test threshold, 1–300 seconds. |
| `slowSeconds` | `30` | Slow-test threshold, 2–3600 seconds, and no less than quickSeconds. |
| `excludeUi` | `false` | A field in the Automated Tests schema defaults; the effective filter comes from selection.excludeUi, not this field. |
| `excludeReal` | `true` | A field in the Automated Tests schema defaults; the effective filter comes from selection.excludeReal, not this field. |
| `excludeNetwork` | `true` | A saved field in the Automated Tests defaults; the inspected runner has no consumer for this flag, so it is not proof of network isolation. |
| `historyLimit` | `50` | Limit on the number of Automated Tests history entries returned, 10–500; it does not prove that other runs are physically deleted. |
| `historyDays` | `30` | A saved field in the Automated Tests defaults; no consumer that cleans up by age was found in the current service. |
| `roleProfiles.author.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.author.reasoningEffort` | `"high"` | The role's reasoning effort, supported by its actual model. |
| `roleProfiles.author.instructions` | `""` | Additional instructions for the role. |
| `roleProfiles.diagnostician.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.diagnostician.reasoningEffort` | `"high"` | The role's reasoning effort, supported by its actual model. |
| `roleProfiles.diagnostician.instructions` | `""` | Additional instructions for the role. |
| `roleProfiles.reviewer.model` | `"gpt-6-astra"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.reviewer.reasoningEffort` | `"high"` | The role's reasoning effort, supported by its actual model. |
| `roleProfiles.reviewer.instructions` | `""` | Additional instructions for the role. |

## Sources and currency

Source baseline: 26.10.2026; event integration clarified on 30.10.2026. `project-autotests/store.js`, `project-autotests/service.js`, `ipc/project-autotests.js`, `ui/project-autotests-mode.js`, `project-autotests/control-center-readonly.js`. The facts in this card were checked against the code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant's new features.

