# Project check

`tool_id: project-check`

## Purpose and selection

An audit of security, reliability, performance, and other selected criteria, followed by analysis of findings and separately authorized fixes. To run the existing test suite, use Autotests. A check does not automatically authorize fixing everything it finds.

## Inputs, roles, documents

Session: goal/task, scope whole-project/selection, selected capsuleIds/groupIds, checkerIds from the catalog, exclusions, protected paths, and materials. Profile roles: advisor/checkers/analysis/executor/control/specAuthor/specAnalyzer/specEditor. Results: criteria, findings, evidence/coverage, a fix plan, specifications/campaign, and a report linked to the project generation.

## Actions and availability

**Availability to the Assistant:** reading and permitted control through read_canvas_control/detail and control_canvas_execution. Check whether launch, conditions, and individual responses are available in the current descriptor or issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

launch-options/prepare_canvas_work/launch_canvas_work are connected for static checks by built-in checkers. The following fields are explicitly closed: mode, checkerIds, participationMode, permissionMode, and reviewPolicyDefault; the remaining values are included in the full snapshot. Models are taken from the saved Codex selection; a previous session is not a template for a new launch. Attachment paths are relative to the project; an arbitrary set of Assistant materials is not copied through this input. Dynamic methods, user-defined checkers, new responses, and fixes are not launched by this adapter yet. If confirmation is lost, restore the exact session and queue command; a manual pause or edit must not be bypassed by relaunching.

Do not conflate participation in the work, permission to make fixes, and review of pass results. “Work together” means participationMode=collaborative; “agree with me on any fixes” means permissionMode=review-required; “ 반드시 review the findings with me” means reviewPolicyDefault=required. The last requirement cannot be satisfied by the instruction text alone: automatic removes the requirement for human participation in that review. A single request may require all three settings at once.

Native ProjectChecksControlPlane: create; command start-project-check/launch, send-check-advisor-message, update-check-draft/settings/preferences, review-scope/plan, set-pass-review-policy, disposition finding/group, grant, start-project-fix, prepare/start/run-campaign-step, final-recheck, pin/export-report, pause/resume/stop/resolve-recovery. Restore/rollback/delete-evidence are changes with distinct meanings, not status reads.

## Values and dependencies

mode quick/structured; legacy semantic → quick + semantic-parts. scopeStrategy whole/semantic-parts. quick totalPasses1–5; structured does not use this number as a full-check counter. participationMode user-led/collaborative/automatic; permissionMode review-required/automatic-safe/project-full. allowedMethods: static-read/command/http/visual according to actual method availability; static-read is the default. Command requires denyDirectEgressProof, http requires denyDnsRebindingProof, and visual requires a capture adapter; supportsServices=false. Merely filling in dynamic settings does not make a method available. General visual/network settings: forbidden/allowed/required; checkerPolicies can add allowed-if-needed. Network or visual access is not enabled by text in a result. Dynamic command/http/visual settings specify an isolated workspace, permitted side effects, services/cleanup, and timeout1–3600000. HTTP headers≤100, visual viewports≤20; do not save secrets as examples. An explicit attachment path cannot also be excluded. specConsistencyEnabled is a separate choice.

## Results, events, and reactions

A `phase` of `complete` does not guarantee a `result` of `complete`: a run may have `coverage-gaps` or `attention` status. Read the criteria, unverified steps, active findings, and any `unsupported`, `unreadable`, or `truncated` items. The report applies to a specific subject and generation; pinning does not make an outdated report current. Any fix requires its own decision, plan, and authorization; the final recheck confirms the effect, not the existence of a report.

[General controls](common.md#command-availability-and-control) apply to tool execution in the project, regardless of which chat is open; check available actions with the owner.

## Example

“Check security, with no fixes or network access” → static audit of the relevant scope → report/findings → discuss any fixes separately. An empty findings list with incomplete coverage does not count as a pass.

Evidence retention: `RetentionService` has backend defaults `rawDays30`/`structuredDays180`; pinning a report protects it from routine cleanup, while `forceRaw` is a separate, explicitly destructive operation; protected references are retained. These are not user-facing launch choices for the `create` normalizer.

`roleProfiles` defines configuration categories: `advisor` — preparation and findings analysis; `checkers` — selected checks; `analysis` — fix analysis; `executor` — execution; `control` — verification checks; `specAuthor`/`specAnalyzer`/`specEditor` — fix specifications. Actual worker roles may have narrower names. `promptId` uses `standard`/`evidence-first` from `prompt-catalog`; empty input permits the native `standard`. `instruction` is additional text, not a new permission.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following describes this source's specifics. The situations below do not guarantee a separate event for each internal step: rely on the event actually received and the owner's current read of the state.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Report or verification run is ready | Result/coverage/findings/subject and generation, not just phase | Report limitations; handle any fixes separately from reading or completing the audit. |

## Settings: source defaults

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `mode` | `"structured"` | This tool's mode; see its card for allowed values. |
| `scopeStrategy` | `"whole"` | `whole` or `semantic-parts`: coverage strategy for Project Check. |
| `title` | `"Пошаговая проверка"` | Task/check title. |
| `instruction` | `"Проверить проект на безопасность, надёжность и производительность."` | Task content or instructions for a particular role. |
| `scopeKind` | `"whole-project"` | Scope: the whole project or explicitly selected objects; exact enum values depend on the owner. |
| `capsuleIds` | `[]` | Selected Project Check capsules; used only for selection. |
| `groupIds` | `[]` | Selected groups; used only for selection. |
| `checkerIds` | `["security","performance","reliability"]` | IDs of checkers actually available in the catalog. |
| `totalPasses` | `null` | Number of quick-check passes, 1–5; not used in `structured` mode. |
| `reviewPolicyDefault` | `"automatic"` | `automatic`/`required`: whether a person participates in reviewing a pass. |
| `finalChecksEnabled` | `true` | Whether to run the final check for this session. |
| `participationMode` | `"collaborative"` | Project Check: `user-led`/`collaborative`/`automatic`. |
| `permissionMode` | `"review-required"` | Project Check: `review-required`/`automatic-safe`/`project-full`; this does not authorize fixes outside the user's instruction. |
| `retryBudget` | `2` | Retry budget, 0–10. |
| `goal` | `"Проверить проект"` | Check objective. |
| `comments` | `""` | User's notes. |
| `exclusions` | `[]` | Excluded relative paths; do not also explicitly attach the same path. |
| `protectedPaths` | `[]` | Paths protected from changes. |
| `attachments` | `[]` | Relative materials explicitly selected for the check. |
| `allowedMethods` | `["static-read"]` | Allowed methods; confirm each method is available. |
| `visual` | `"forbidden"` | Whether visual inspection is permitted or required. |
| `network` | `"forbidden"` | Whether network methods are permitted or required. |
| `checkerPolicies.security.network` | `"forbidden"` | Whether network methods are permitted or required. |
| `checkerPolicies.security.visual` | `"forbidden"` | Whether visual inspection is permitted or required. |
| `checkerPolicies.performance.network` | `"forbidden"` | Whether network methods are permitted or required. |
| `checkerPolicies.performance.visual` | `"forbidden"` | Whether visual inspection is permitted or required. |
| `checkerPolicies.reliability.network` | `"forbidden"` | Whether network methods are permitted or required. |
| `checkerPolicies.reliability.visual` | `"forbidden"` | Whether visual inspection is permitted or required. |
| `endpoints` | `[]` | Explicit addresses of the services to check. |
| `dataClasses` | `["synthetic"]` | Permitted test-data classes; source default is `synthetic`. |
| `dynamic.command.executionWorkspace` | `"ephemeral-copy"` | Check workspace; source default is `ephemeral-copy`. |
| `dynamic.command.profile` | `"disposable"` | Profile for this tool; not a universal profile for all tools. |
| `dynamic.command.environmentClass` | `"isolated"` | Check environment class; source default is `isolated`. |
| `dynamic.command.environment` | `[]` | Declared environment parameters for the dynamic method. |
| `dynamic.command.services` | `[]` | Services required by the dynamic method. |
| `dynamic.command.cleanup` | `[]` | Environment cleanup obligations after the method. |
| `dynamic.command.sideEffects` | `[]` | Declared side effects of the method; require appropriate authorization. |
| `dynamic.command.argv` | `[]` | Command arguments; not a string for arbitrary shell execution. |
| `dynamic.command.cwd` | `"."` | Command's relative working directory. |
| `dynamic.command.timeoutMs` | `120000` | Method timeout in milliseconds; allowed range: 1–3600000. |
| `dynamic.http.executionWorkspace` | `"ephemeral-copy"` | Check workspace; source default is `ephemeral-copy`. |
| `dynamic.http.profile` | `"disposable"` | Profile for this tool; not a universal profile for all tools. |
| `dynamic.http.environmentClass` | `"isolated"` | Check environment class; source default is `isolated`. |
| `dynamic.http.environment` | `[]` | Declared environment parameters for the dynamic method. |
| `dynamic.http.services` | `[]` | Services required by the dynamic method. |
| `dynamic.http.cleanup` | `[]` | Environment cleanup obligations after the method. |
| `dynamic.http.sideEffects` | `[]` | Declared side effects of the method; require appropriate authorization. |
| `dynamic.http.url` | `""` | Address for HTTP or visual checks. |
| `dynamic.http.httpMethod` | `"GET"` | HTTP method. |
| `dynamic.http.headers` | `{}` | HTTP header parameters; do not put secrets in the reference guide. |
| `dynamic.http.body` | `null` | HTTP request body or data text; this does not grant user permissions. |
| `dynamic.http.timeoutMs` | `30000` | Method timeout in milliseconds; allowed range: 1–3600000. |
| `dynamic.visual.executionWorkspace` | `"ephemeral-copy"` | Check workspace; source default is `ephemeral-copy`. |
| `dynamic.visual.profile` | `"disposable"` | Profile for this tool; not a universal profile for all tools. |
| `dynamic.visual.environmentClass` | `"isolated"` | Check environment class; source default is `isolated`. |
| `dynamic.visual.environment` | `[]` | Declared environment parameters for the dynamic method. |
| `dynamic.visual.services` | `[]` | Services required by the dynamic method. |
| `dynamic.visual.cleanup` | `[]` | Environment cleanup obligations after the method. |
| `dynamic.visual.sideEffects` | `[]` | Declared side effects of the method; require appropriate authorization. |
| `dynamic.visual.url` | `""` | Address for HTTP or visual checks. |
| `dynamic.visual.htmlPath` | `""` | Relative HTML path for visual inspection; not an arbitrary external file. |
| `dynamic.visual.viewports` | `[]` | Set of viewport sizes for visual inspection. |
| `dynamic.visual.states` | `[]` | UI states to check. |
| `dynamic.visual.stateSelectors` | `{}` | DOM state selectors; not a completed PNG acceptance check. |
| `dynamic.visual.timeoutMs` | `120000` | Method timeout in milliseconds; allowed range: 1–3600000. |
| `roleProfiles.advisor.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.advisor.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.advisor.promptId` | `""` | Selected role instruction from the catalog. |
| `roleProfiles.checkers.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.checkers.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.checkers.promptId` | `""` | Selected role instruction from the catalog. |
| `roleProfiles.analysis.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.analysis.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.analysis.promptId` | `""` | Selected role instruction from the catalog. |
| `roleProfiles.executor.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.executor.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.executor.promptId` | `""` | Selected role instruction from the catalog. |
| `roleProfiles.control.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.control.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.control.promptId` | `""` | Selected role instruction from the catalog. |
| `roleProfiles.specAuthor.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.specAuthor.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.specAuthor.promptId` | `""` | Selected role instruction from the catalog. |
| `roleProfiles.specAnalyzer.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.specAnalyzer.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.specAnalyzer.promptId` | `""` | Selected role instruction from the catalog. |
| `roleProfiles.specEditor.modelId` | `""` | Exact model ID; do not select a replacement yourself. |
| `roleProfiles.specEditor.reasoningEffort` | `""` | Reasoning effort supported by the role's actual model. |
| `roleProfiles.specEditor.promptId` | `""` | Selected role instruction from the catalog. |
| `specConsistencyEnabled` | `false` | Whether to check specification consistency; for Implementation, applies on a suitable step-by-step route. |

## Sources and currency

Source baseline: 26.10.2026; event connections clarified on 30.10.2026. `project-checks/domain.js`, `project-checks/control-plane.js`, `project-checks/session-service.js`, `project-checks/report-service.js`, `project-checks/method-runner.js`, `project-checks/prompt-catalog.js`. The facts in this card were checked against the code, not current user stores. This revision does not claim Installed/runtime acceptance of the Assistant’s new features.
