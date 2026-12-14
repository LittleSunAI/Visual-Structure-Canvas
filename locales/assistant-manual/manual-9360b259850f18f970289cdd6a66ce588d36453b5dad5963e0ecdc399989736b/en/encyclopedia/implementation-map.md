# Implementation map

`tool_id: implementation-map`

## Purpose and selection

Maps a project and an idea to an implementation map; authored mode produces a structured document. It is neither the process of implementing code nor a map of the files’ syntactic structure.

## Inputs, roles, and documents

A project snapshot, an existing map or idea, and the selected model. In authored mode, there are eight roles: outlineAuthor/outlineReviewer/matcher/chapterAuthor/chapterReviewer/documentAuthor/technicalAuditor/editorialAuditor; documents, results, drift/recovery/history, and model approval are preserved.

## Actions and availability

The main agent has read_implementation_map/read_technical_capsule for limited reading of the existing representation, not full management of a new map. Native implementation-map:v1: get-state/start/cancel/list-outcomes/arrange/set-view-preferences/reconcile; start commands are full-update/add-missing/rebuild, with modelChoice set to auto or an explicit modelId. auto means native resolution of the current selection/approval; it does not authorize the model to replace the saved profile on its own. Authored settings are validated separately. Reordering the Canvas/layout does not change what has actually been implemented in code.

## Values and dependencies

Authored depth quick/deep; profiles for all 8 roles with modelId/reasoningEffort; efforts auto/low/medium/high/xhigh/max/ultra. attempts for outline/chapters/technical/editorial = all or 1–10. technical/editorial audits are enabled separately. The default deep setting with audits disabled is not a user decision. View layout domains/dependencies/compact; search query≤256, states new/old/changed/attention, domainIds; activeIdeaSpace ideas/implementation, visibleLeftTab elements/implementation/codex, lastToolTab elements/implementation; rightTab by space, accordions/selectedCapsule/viewport (zoom.05–8) are view state only, not model run settings.

## Outcome, events, and response

Operation outcome: created/updated/removed/unchanged/attention; list-outcomes cursor limit1–50. Read the exact session/revisions, coverage/evidence, drift, and recovery. A generated map document does not mean implementation is ready; missing evidence does not become “implemented.” COMMIT_UNKNOWN prohibits blind retries.

## Example

“Update the implementation map to reflect changes” → exact snapshot/authorization → full-update → check outcome/version/evidence. Do not start development just because the map has gaps.
Authored v2 is a separate contract, implementation-map:v2: get-state/set-settings/start/resume/pause/cancel/conversation. start accepts command full-update/add-missing/rebuild/selected-update, selectedIds, and requestId; the model comes from authored profiles. V1 modelChoice is not added to v2 start. set-settings checks expectedSettingsRevision; viewport is persisted by the Canvas owner, not in the internal view-preferences JSON.

outlineAuthor/outlineReviewer handle document structure; matcher maps it against the current project; chapterAuthor/chapterReviewer handle chapters; documentAuthor assembles the document; technicalAuditor/editorialAuditor perform the corresponding enabled audits. These are roles in the authored map, not additional project coders.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the current read from the owning component.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Map or authored section is ready | Session, outcome, source drift, documents/chapters, and commit resolution | A map is not proof of implementation; COMMIT_UNKNOWN keeps the prohibition on blind retries in force. |

## Settings: source defaults

These are source defaults, **not the user’s current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `depth` | `"deep"` | Analysis depth; see below for the specific tool’s enum. |
| `profiles.outlineAuthor.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.outlineAuthor.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `profiles.outlineReviewer.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.outlineReviewer.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `profiles.matcher.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.matcher.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `profiles.chapterAuthor.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.chapterAuthor.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `profiles.chapterReviewer.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.chapterReviewer.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `profiles.documentAuthor.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.documentAuthor.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `profiles.technicalAuditor.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.technicalAuditor.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `profiles.editorialAuditor.modelId` | `"auto"` | Exact model ID; do not choose a replacement on your own. |
| `profiles.editorialAuditor.reasoningEffort` | `"auto"` | The role’s effort level, supported by its actual model. |
| `attempts.outline` | `"all"` | Number of attempts for the outline stage: all or an integer from 1–10. |
| `attempts.chapters` | `"all"` | Number of attempts for the chapters stage: all or an integer from 1–10. |
| `attempts.technical` | `"all"` | Number of attempts for the technical stage: all or an integer from 1–10. |
| `attempts.editorial` | `"all"` | Number of attempts for the editorial stage: all or an integer from 1–10. |
| `audits.technical` | `false` | Technical audit of the map document. |
| `audits.editorial` | `false` | Editorial audit of the map document. |

## Sources and currency

Source baseline: 26.10.2026; event wiring clarified on 30.10.2026. `implementation-map/ipc-contract.js`, `implementation-map/authored-settings.js`, `ipc/implementation-map.js`, `ipc/authored-implementation-map.js`, `implementation-map/view-preferences.js`. The facts in this card were checked against the code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant’s new features.
