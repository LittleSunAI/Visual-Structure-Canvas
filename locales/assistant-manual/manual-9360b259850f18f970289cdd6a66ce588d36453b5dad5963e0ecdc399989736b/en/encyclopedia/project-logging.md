# Project logging

`tool_id: project-logging`

## Purpose and selection

Planning, installation, and verification of project logging; separately, configuration of an already installed runtime. Project logging does not need to be installed to read the general Canvas log.

## Inputs, roles, and documents

Scope, preset/levels/categories, selected conversions of existing logs, plan, and revision of the installed manifest. Four roles: loggingAnalyzer, loggingPlanReviewer, loggingVerifier, loggingAdvisor; roleProfiles have model/reasoningEffort/instructions.

## Actions and availability

**Availability to the Assistant:** reading and permitted control are through read_canvas_control/detail and control_canvas_execution. Check whether a launch, its conditions, and individual responses are available in the current descriptor or issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

Native service/IPC provides analysis, planning, application, reading operations and events, profile updates, and pause/stop/resume. For passive reading, use preferencesReadonly/manifestReadonly/profileSnapshotReadonly/operationReadonly/operationsReadonly/eventsReadonly and the native provider; ordinary method variants may have a different lifecycle.

Continuing an accepted operation: `advance_canvas_work` reads the nearest boundary using its draftRef and accepts only the issued stepRef. A transition has been connected from REVIEWING after a reviewed plan to the standard apply writer within the same operationId. A separate inTool=automatic is required for this service invocation for this preparation/project; the policy for the specific preparation is in its policy/policyScope. This is not a general resume and is not a new installation. A native receipt records the new invocation; a repeat does not start a second cycle. A manual pause, an unknown effect, or a lost primary receipt when the job is still present cannot be bypassed. Acceptance into the paused queue does not mean that files have been applied or the result verified.

Ordinary Codex has prepare/launch connected through project-logging launch-options. Preparation captures a complete snapshot of current native preferences and saved models; scopeKind, reviewBeforeApply, and convertExisting are explicitly set. To change the preset, pass the relevant level/categories/categoryMode from the current descriptor. Models cannot be overridden through this input. The target is passed to workers as a focused userRequest. Acceptance returns operationId/queueJobId; it does not confirm installation. A repeat checks the fingerprint, settings, native cycle, and queue; recovery is allowed only for the unchanged initial authorization and must not bypass a manual pause. Material bundles are not supported through this input.

## Values and dependencies

preset errors/behavior/performance/full; level essential/normal/detailed/complete; categories errors/lifecycle/actions/data/external/performance/security/domain, with declared additional categories also allowed. categoryMode explicit/all, perCategory, and excludedCategories. reviewBeforeApply=true moves the operation to REVIEWING before application. reconcileBeforeStart and convertExisting/conversionIds are separate changes/preliminary operations, not read operations.

## Outcome, events, and response

COMPLETED outcomes installed/partial/empty are distinct. empty: there are no supported new locations, and the source files are unchanged. UNVERIFIED/evidence-gap: the addition is saved in a disabled state; do not present it as successfully enabled logging. After application, check the actual manifest/profile and the verifier's result. Changing activeLevel sets the threshold for already installed points and does not create missing points. normalizeProfile selects a permitted level but does not guarantee a clamp to installed.maxLevel. pointRuleEdits/editRevision are service traces of changes; public updateProfile accepts enabled/activeLevel/categories/perCategory/maxPerMinute/pointRules/runtimeLimits.

[General control](common.md#command-availability-and-control) concerns execution of the tool in the project, regardless of which chat is open; check available actions with the owner.

## Example

“Add error logging; let’s agree on the plan first” → errors preset/reviewBeforeApply → plan → authorized application → verifier → show the confirmed outcome and runtime activity.
## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following describes features specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current readout.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Planning/installation/verification completed | Operation outcome, actual manifest/profile, verification, and enabled status | Distinguish installed/partial/empty/UNVERIFIED; do not treat a generic completed status as confirmation or enable unverified logging. |

## Logging installation settings

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `preset` | `"behavior"` | The preset saved for this owner; not a universal setting. |
| `level` | `"normal"` | Level of logging to install: essential/normal/detailed/complete. |
| `categoryMode` | `"explicit"` | explicit — selected categories; all — all categories. |
| `categories` | `["errors","lifecycle","actions","data","external"]` | Enabled categories; the valid values are determined by the owner. |
| `excludedCategories` | `[]` | Categories excluded from logging. |
| `perCategory` | `{}` | Logging level for a specific category. |
| `scopeKind` | `"whole-project"` | Scope: the whole project or explicitly selected objects; the exact enum values depend on the owner. |
| `includePaths` | `[]` | Explicitly included relative paths. |
| `reviewBeforeApply` | `false` | Present the plan and wait for authorization before applying logging changes. |
| `reconcileBeforeStart` | `false` | Reconcile previously installed logging before a new run. |
| `convertExisting` | `false` | Convert selected existing log entries. |
| `conversionIds` | `[]` | Exact conversion candidates. |
| `roleProfiles.loggingAnalyzer.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.loggingAnalyzer.reasoningEffort` | `"high"` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.loggingAnalyzer.instructions` | `""` | Additional instructions for the role. |
| `roleProfiles.loggingPlanReviewer.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.loggingPlanReviewer.reasoningEffort` | `"high"` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.loggingPlanReviewer.instructions` | `""` | Additional instructions for the role. |
| `roleProfiles.loggingVerifier.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.loggingVerifier.reasoningEffort` | `"high"` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.loggingVerifier.instructions` | `""` | Additional instructions for the role. |
| `roleProfiles.loggingAdvisor.model` | `"gpt-5.6-luna"` | Exact saved model ID for the role; the source default is not the user's current choice. |
| `roleProfiles.loggingAdvisor.reasoningEffort` | `"high"` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.loggingAdvisor.instructions` | `""` | Additional instructions for the role. |

## Settings for running logging

This profile controls installed logging points and does not replace the settings for a new installation.

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `enabled` | `true` | Whether this logging system is enabled, not whether it is actually running. |
| `activeLevel` | `"essential"` | Threshold for selecting already installed points; raising the level does not create missing logging points. |
| `categories` | `[]` | Enabled categories; the valid values are determined by the owner. |
| `perCategory` | `{}` | Logging level for a specific category. |
| `maxPerMinute` | `600` | Maximum messages from one logging point per minute, 1–100000. |
| `pointRules` | `{}` | Rules for individual points: all/off/changes/summary. |
| `pointRuleEdits` | `{}` | Textual edits to point rules. |
| `runtimeLimits.queueRecords` | `4096` | Maximum number of records in the logging queue. |
| `runtimeLimits.recordBytes` | `16384` | Maximum size of one record in bytes. |
| `runtimeLimits.segmentBytes` | `4194304` | Maximum segment size in bytes; no greater than totalBytes. |
| `runtimeLimits.totalBytes` | `268435456` | Total logging data limit. |
| `runtimeLimits.retentionDays` | `14` | Number of days logs are retained. |
| `runtimeLimits.messageChars` | `2048` | Maximum message length in characters. |
| `runtimeLimits.fields` | `32` | Maximum number of fields in a record. |
| `runtimeLimits.depth` | `4` | Maximum nesting depth of record fields: 4. |

## Sources and currency

Source baseline: 26.10.2026; event integration clarified on 30.10.2026. `project-logging/config.js`, `project-logging/service.js`, `project-logging/runtime-limits.js`, `ipc/project-logging.js`, `project-logging/runtime.cjs`. The facts in this card were checked against the code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant's new features.

