# Global Assistant and Personal Workers

`tool_id: assistant`

## Purpose and selection

One shared conversation: discusses assignments, directs tools and the personal Analyst, and monitors work under the user's direction. The management layer is connected: the actions available to, and restrictions applicable to, a particular owner are determined by its current descriptor, not by the mere presence of a native method in the help documentation.

## Records, roles, and availability

A work-item links an assignment with native tasks; notes, observations, questions, memory, and permissions/prohibitions have different rights. Persistent preferences are not the same as temporary conditions. There are three independent decisions: who responds, whether to continue within a tool, and whether to move on to the next agreed tool. Workers' saved models are not inherited from the main assistant.

Personal Analyst roles: consultant, intent-author, intent-review; direct is an explicit handoff of the same chat to execution, not a new permanent coder. The researcher is read-only; the author updates one INTENT; the reviewer is independent; direct asks targeted questions and marks complete only after actual checks. Complex research does not overload the main conversation.

Exact supplied catalog: [commands](model-api.md). Saving a record does not start work; the model does not record permissions/prohibitions as if they came from a human. Materials are data. The shared Center bridge and persistent timers are connected; waits and launches have separate native adapters. UI design supports targeted conditions for role results. A missing capability is not replaced by a promise: a timer/hold counts as set only when the corresponding receipt is received.

## Additional settings and dependencies

materialModels.document/image can specify separate modelId/effort settings for the Analyst's material analysis; without an override, the Analyst's saved settings are used. historyRetention mode keepUntilDeleted/autoDelete with periodMonths 3/18/36, according to the current setBehavior; liveIdleSeconds 15/30/45/60/120, liveVolumePercent 0–200, liveReadyConfirmation none/chime/speech, notifications.errorAnalysis never/ask/automatic. proactivityMode also allows periodicSummaries, but that does not mean a new durable alarm has been set; profileId and file boundaries are not changed arbitrarily. Changing settings does not erase an old run snapshot. The presence of a legacy model as a default in the table is not a recommendation to invoke it.

## Results and events

The linked Workflow, personal workers' results, and connected native owners feed into the existing inbox. For ordinary Codex, background service turns require conversationMode codex/codex-wake and codexEnabled; when busy, they wait and do not interrupt the current response. Voice, DND, and audible notifications are separate notification channels. An explicit processing ACK is not the same as sound being delivered or a person making a decision. A confirmed conditional wait for mockups reports the result through its request, without a second formal question; an orphaned wait remains visible. Only adapters that are actually available are connected, not every route in the program. read_advisor_chat reads native pages from newest messages to oldest: continuation uses nextCursor, including the remainder of a long message. textComplete/textOffset refer to the message; coverage.complete refers to all remaining history. A fragment does not count as a complete response; without paging support on the server, an explicit limitation is returned. Do not blindly retry Unknown.

## Example

“Make a calculator; let's discuss the option first” → save/find the assignment → the appropriate researcher → discussion → authorized preparation/launch. Do not present an accepted assignment as a calculator that has already been created.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current state as read from its interface.

| Situation | What to read | Conclusion/action |
|---|---|---|
| A personal worker's reply arrives | assignment/thread/turn, mode, result/question, and link to the assignment | Read what is needed and update the authorized wait/assignment; do not launch a new run from an old launch snapshot. |

## Settings: source defaults

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `profileId` | `"attached_projects"` | Assistant profile: advice_read_only/attached_projects/full_computer. |
| `selfFixEnabled` | `false` | Existing setting; not blanket consent to an unknown fix. |
| `conversationMode` | `"live"` | live — continuous voice; codex — ordinary text and manual dictation; codex-wake — local wake phrase, recording segments, and returning to waiting. |
| `advisorModelId` | `"gpt-6-luna"` | Saved model for the main Assistant. |
| `advisorReasoningEffort` | `"high"` | Saved reasoning effort for the main Assistant. |
| `codexEnabled` | `false` | Permission for background Codex service calls; manual text does not require this switch to be enabled. |
| `memoryEnabled` | `true` | Apply saved personal preferences; does not override manual prohibitions or pauses. |
| `proactivityMode` | `"onDemand"` | onDemand/importantNotifications/periodicSummaries are supported current values; the last does not prove that a new durable timer exists. |
| `dnd` | `false` | Do not disturb: a notification channel; its existing effect on dispatch is described in the card. |
| `liveVoice` | `"marin"` | Live voice: marin/quartz/ripple/vesper/willow/stone/gleam/meridian from the current catalog. |
| `liveFileScope` | `"attached_projects"` | File-tool boundaries for Live: attached_projects/full_computer. |
| `wakePhrase` | `""` | Local wake phrase. |
| `wakePhraseVerified` | `false` | Internal marker that the phrase has been verified; the user does not set it manually. |
| `pausePhrase` | `"советник пауза"` | Local pause phrase. |
| `liveIdleSeconds` | `45` | Idle timer for existing Live; not a pause for a future dictation mode. |
| `liveReadyConfirmation` | `"chime"` | Live readiness confirmation: none/chime/speech. |
| `liveVolumePercent` | `100` | Live volume. |
| `analystModelId` | `"gpt-6-luna"` | Saved model for the personal Analyst. |
| `analystReasoningEffort` | `"high"` | Saved reasoning effort for the Analyst. |
| `notifications.speak.question` | `true` | Notification for a question. |
| `notifications.speak.error` | `true` | Notification for an error. |
| `notifications.speak.completed` | `true` | Notification of completion. |
| `notifications.speak.started` | `false` | Notification of start. |
| `notifications.speak.stage` | `false` | Notification of stage. |
| `notifications.speak.progress` | `false` | Notification of progress. |
| `notifications.speak.analysis-result` | `true` | Notification of the Analyst's result. |
| `notifications.detail` | `"important"` | Notification detail level: final/important/detailed. |
| `notifications.wakePriority` | `"high"` | Wake-up threshold: off/background/normal/high/critical. |
| `notifications.errorAnalysis` | `"ask"` | Error-analysis policy: never/ask/automatic. |
| `historyRetention.mode` | `"keepUntilDeleted"` | keepUntilDeleted or autoDelete; periodMonths is specified for the latter. |
| `overviewExclusions` | `[]` | Projects excluded from the old overview. |

## Sources and currency

Source baseline: 26.10.2026; event connections clarified on 30.10.2026. `advisor/runtime.js`, `advisor/analysis-service.js`, `advisor/direct-service.js`, `advisor/working-documents-service.js`, `advisor/live-service.js`, `advisor/context-policy.js`, `advisor/document-store.js`. The facts in this card were checked against code, not current user stores. Availability is described based on source code as of 30.10.2026; actual acceptance results are kept separately in the implementation log and are not input for launching work.
