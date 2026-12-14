# Smart Memory — A Separate Execution Environment

`tool_id: smart-memory`

## Purpose and selection

The existing continuous-workflow system for tasks/capsules, plans, execution, and verification. It is not the Assistant’s personal memory or the project-workflow Implementation system. Preserve both systems and their independent addresses.

## Inputs, roles, documents

Native task/capsule, source/plan package, and settings snapshot. The routes `analysisPlan`/`execution`/`verification` and the separate `stepCheckProfile` specify models and reasoning effort; the tier ID is resolved by the standard model router. Do not import `projectRoleProfiles` or uppercase checks from another Workflow. Accepted documents and capsules are linked by their owner.

## Actions and availability

Some capabilities and state are visible in the old overview, but this system has no complete primary launch/control tool of its own. Native continuous-workflow and the Center have their own `smart-memory` owner. Creation, activation, and control go through its native queue, not through manual capsule editing.

## Values and dependencies

`preset` fast/balanced/deep/custom; `usePlan`, `planSource` attached/generated, `planChoicePackageId`, `implementationMode` whole/steps, `planDecompositionMode` standard/detailed. `finalChecks` spec/safety/performance/functional; `verificationLevel` and `stepVerificationLevel` are derived/legacy fields, not a second set of decisions. Without a plan, `implementationMode` is whole, step checks and a separate verification plan are disabled. `independentStepReview` applies only to steps+free. `visualVerificationMode` off/when_applicable/required; `verificationParticipation` ai/user_ai; `agentMode` solo/free; `accessMode` workspaceWrite/fullAccess. `applyProjectRulesToSmartMemory` is a separate opt-in, not a general chat setting.

## Results, events, and response

Read the exact task/attempt, the plan’s current activation, step and final check results, and any user wait state. The result of one turn does not complete the capsule workflow. Do not resume old cancelled routes or associations based on history that is discovered. Unknown/resources/manual pause retain their respective fences.

[General management](common.md#command-availability-and-control) concerns execution of the tool in the project, regardless of which chat is open; check available actions with the owner.

## Example

“Show the status of the previous Smart Memory task” → the native `smart-memory` card, without converting it into a new project-workflow task and without starting a new model run.
## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the details below are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner’s current state.

| Situation | What to read | Conclusion/action |
|---|---|---|
| A step/check in this Workflow is ready | Its capsule/task/run/plan activation and native receipt | Do not summarize it as a completed project-workflow task owned by someone else. |

## Settings: source defaults

These are source defaults, **not the user’s current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `enabled` | `false` | Whether this system is enabled, not the status of actual execution. |
| `applyProjectRulesToSmartMemory` | `false` | Separately enables project rules for Smart Memory. |
| `preset` | `"balanced"` | The preset saved for this owner; not a universal setting. |
| `usePlan` | `true` | Use a plan; in Implementation this is the `planningMode` alias, while in Smart Memory it is an independent input. |
| `planSource` | `"generated"` | The source of the Smart Memory plan: attached/generated. |
| `planChoicePackageId` | `null` | The selected ready-made plan package, not an arbitrary old plan. |
| `implementationMode` | `"whole"` | Smart Memory execution mode: whole/steps. |
| `planDecompositionMode` | `"standard"` | Smart Memory plan mode: standard/detailed. |
| `verificationLevel` | `"work"` | Smart Memory: derived none/quick/work/full value based on the selected `finalChecks`. |
| `stepVerificationLevel` | `"none"` | Legacy description of step verification: quick/none. |
| `stepCheckEnabled` | `false` | Whether to check steps; depends on having a plan and using step mode. |
| `finalChecks` | `["spec","safety","functional"]` | Smart Memory checks: spec/safety/performance/functional. |
| `plannerChecksEnabled` | `true` | Migration alias for `useVerificationPlan`, not an independent field. |
| `useVerificationPlan` | `true` | Use a separate verification plan; disabled if there is no main plan. |
| `finalVerificationMode` | `"whole"` | Smart Memory final checks: whole/items. |
| `maxCorrectionCycles` | `3` | Number of Smart Memory correction cycles: 1–10. |
| `visualVerificationMode` | `"when_applicable"` | off/when_applicable/required. |
| `analysisInstructions` | `""` | Additional analysis instructions. |
| `implementationInstructions` | `""` | Additional execution instructions. |
| `verificationInstructions` | `""` | Additional verification instructions. |
| `verificationParticipation` | `"ai"` | Human participation in verification; the values differ between the two Workflows; see the card. |
| `agentMode` | `"solo"` | Smart Memory: solo/free. |
| `independentStepReview` | `false` | Independent step review; only for steps and free. |
| `accessMode` | `"workspaceWrite"` | This owner’s access mode; values for different tools are not interchangeable. |
| `stepCheckProfile.modelId` | `"tier:medium"` | Exact model ID; do not choose a replacement yourself. |
| `stepCheckProfile.reasoningEffort` | `"medium"` | Role effort supported by the model actually assigned to it. |
| `routes.analysisPlan.modelId` | `"tier:medium"` | Exact model ID; do not choose a replacement yourself. |
| `routes.analysisPlan.reasoningEffort` | `"medium"` | Role effort supported by the model actually assigned to it. |
| `routes.execution.modelId` | `"tier:medium"` | Exact model ID; do not choose a replacement yourself. |
| `routes.execution.reasoningEffort` | `"medium"` | Role effort supported by the model actually assigned to it. |
| `routes.verification.modelId` | `"tier:medium"` | Exact model ID; do not choose a replacement yourself. |
| `routes.verification.reasoningEffort` | `"medium"` | Role effort supported by the model actually assigned to it. |

## Sources and currency

Source baseline: 26.10.2026; event integration details updated 30.10.2026. `continuous-workflow/workflow-settings.js`, `continuous-workflow/workflow-store.js`, `multi-project/native-control-center-providers.js`. The facts in this card were checked against code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant’s new features.
