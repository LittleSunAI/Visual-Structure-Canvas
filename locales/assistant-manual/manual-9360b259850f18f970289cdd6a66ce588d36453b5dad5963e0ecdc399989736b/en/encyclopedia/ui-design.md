# UI Design

`tool_id: ui-design`

## Purpose and selection

Creating or improving an interface: complete screens, parts, visual variations, conformity, and implementation. If you only need to discuss an idea without a design process, use a regular chat; UI design does not replace functional code verification.

## Inputs, roles, documents

A task has a title, origin (`existing`/`new`), requirements (`preferences`/`interface`), source images or descriptions, and a subject (`screen`/`part`). There are five roles: advisor leads the UI work; analyst researches; layout plans the composition; designer prepares variations and images; reviewer checks the result. Each has its own chat/document and `profiles[role]` with a model and reasoning effort. Screenshots of the actual UI, references, and generated images are distinct types of material.

## Actions and availability

**Availability to the Assistant:** reading and permitted control are through `read_canvas_control/detail` and `control_canvas_execution`. Check whether launch, conditions, and individual responses are available in the current descriptor or issued command; do not call the native methods below as a workaround. See [command availability](common.md#command-availability-and-control).

Native methods: `ui-design:create/detail/command/material/working-preview/import/export-task/import-task`; UI role tools include `ui_design_delegate`, `ui_design_approve`, and `ui_design_implement`. They belong to the internal UI execution, not automatically to the main Assistant. `approve` saves/accepts; `implement` is a separate, permitted application through the native Workflow. Opening a preview does not apply it.

## Values and dependencies

When a role has a conditional readiness event in the Assistant's regular chat, a “Result materials” card is available: a gallery with click-to-enlarge. It reads only PNG/JPEG/WebP files recorded in `resultRefs` from this task's native assets; it checks the current `result/job` version, scope, and account. It does not open external paths. Bytes are loaded into the viewer on request, not into model context or a separate library. The viewer shows current owned copies of files; this does not attest to their historically accepted version. Viewing, closing an image, and ACK do not change the native gate, `waiting-user`, or acceptance. Do not substitute a similar mockup for a missing or changed version. A summary text without recorded references does not prove that an image is available.

Regular Codex receives `launch-options` for ui-design, then uses `prepare_canvas_work/launch_canvas_work`. Preparation is separate from acceptance: `generation` and `origin` are required explicitly, and `choiceOwner` must be explicit or come from the active policy. Acceptance creates a native UI task, copies the materials, and creates one advisor-role job; a `queued` receipt does not promise that the job is complete. Questions for an accepted UI task are available through the common `questionKey` entry point. `conditions` in preparation/detail provide role-specific result conditions; `waitForUser=true` sets native waiting, which ACK or cancellation of the notification does not clear. Applying a completed UI remains a separate, standard action.

`criteria`: layout/appearance/icons/effects/text/states/adaptation/variations. `preferences`: density compact/moderate/spacious; width full/centered; palette existing/blue/dark/light; surface existing/flat/glass/layered; controlSize compact/regular/large; controlShape existing/rectangular/pill; rounding existing/none/subtle/round; textSize compact/regular/large; lineSpacing compact/regular/spacious; effects none/restrained/expressive/spectacular; animation none/restrained/expressive; icons initially png. These are UI options; `mergeSettings` is not a universal strict enum validator. `variation` sets the freedom allowed for position/size/surface/effects; the initial value is free. `review.criteria` is style/layout/behavior; `strictness` is style/close/exact; `comment` is text. Generation is a required user choice, not an automatic choice based on `default=true`. Choosing existing/reuse does not prove that the required runtime file exists.

## Results, events, and responses

To read a UI-role response, use the `targetRef` for that exact UI task: `read_canvas_control view=section, section=chats, channel=advisor` (or analyst/layout/designer/reviewer). `data.items` contains the role's saved messages. `section=work` returns jobs with `result`, `threadId`/`turnId`, and evidence. Read the actual response first; its absence from a brief detail does not mean there is no history. Do not replace this with a search through unrelated global chats or ask a person to copy an accessible result.

`finish(job)` saves the outcome (complete/ask/wait/error), model/effort, and `resultRefs`; check `resultCurrent` relative to scope. The designer's result usually goes to the internal advisor. This does not complete the entire UI task. Before reporting completion, check the parent, jobs, `implementationHandoffs`, execution children, and actual files/versions. `choiceOwner=advisor` permits some internal decisions, but `needsUser`/`hold` and external conditions requiring a person remain in force. Do not answer the same question at the same time as the internal advisor.

“Show me the completed mockups” means one actually available set, when requested; any wait for the person is added separately and must be active before application. Viewing or accepting an image is not acceptance of the whole interface. Application requires a prepared set for the screen/part, a parent binding/full-cycle hold, and an independent POST in the standard workflow.

[General control](common.md#command-availability-and-control) applies to execution of the tool in the project, regardless of which chat is open; verify available actions with their owner.

## Example

“Prepare calculator mockups with real images and show them to me; do not apply them after that without me” → UI task + generation choice → completed set → presentation → native waiting before implement; other independent assignments continue.

An empty `profiles` does not mean each role has a separate fixed model: `service.runTurn` passes `undefined`, and native Codex resolves the current catalog. The receipt confirms the model/effort actually selected; the main Assistant does not substitute its own model.

`variation.position/size/surface/effects`: preserve/common/free. UI creation saves `generation/criteria/preferences`; some initial controls are locked after creation, and changes are discussed/checked against native `settingsRevision`. The fact that `merge` is available does not guarantee that settings on an already-running job can be changed safely.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following describes this source's specifics. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner's current state.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Response from designer/analyst/reviewer | Exact `job.result`/`resultCurrent`/`resultRefs`, corresponding screen/part, and set version | The internal advisor leads the UI work; the main Assistant carries out the promised presentation or external decision without giving a second simultaneous response. |

## Settings: source defaults

These are source defaults, **not the user's current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `origin` | `"existing"` | UI: existing means improving an existing interface; new means creating one from scratch. |
| `choiceOwner` | `"user"` | UI: with user, the person chooses; with advisor, the internal UI advisor chooses. These are not all three Assistant permissions. |
| `generation` | `true` | Use image generation; an important user choice before a UI task is submitted. |
| `criteria` | `["layout","appearance","icons","effects"]` | Selected development/review criteria. |
| `preferences.density` | `"compact"` | Density of elements. |
| `preferences.width` | `"full"` | Width arrangement. |
| `preferences.palette` | `"existing"` | Color palette. |
| `preferences.surface` | `"existing"` | Type of visual surfaces. |
| `preferences.controlSize` | `"compact"` | Size of buttons and fields. |
| `preferences.controlShape` | `"existing"` | Shape of buttons and fields. |
| `preferences.rounding` | `"existing"` | Element corner rounding. |
| `preferences.textSize` | `"compact"` | Text size. |
| `preferences.lineSpacing` | `"compact"` | Line spacing. |
| `preferences.effects` | `"restrained"` | Strength of decorative effects. |
| `preferences.animation` | `"restrained"` | Strength of animation. |
| `preferences.icons` | `"png"` | Icon format; the source UI default is png. |
| `variation.position` | `"free"` | Permitted freedom to change position relative to the reference; source default is free. |
| `variation.size` | `"free"` | Permitted freedom to change size relative to the reference; source default is free. |
| `variation.surface` | `"free"` | Permitted freedom to change surface relative to the reference; source default is free. |
| `variation.effects` | `"free"` | Permitted freedom to change effects relative to the reference; source default is free. |
| `review.criteria` | `["style","layout","behavior"]` | Selected development/review criteria. |
| `review.strictness` | `"close"` | Degree of conformity: style/close/exact. |
| `review.comment` | `""` | Comment on visual conformity. |
| `profiles` | `{}` | Model profile for a specific role in this tool. |

## Sources and currency

Source baseline: 26.10.2026; event integration clarified on 30.10.2026. `ui-design/task-store.js`, `ui-design/runtime.js`, `ui-design/service.js`, `ui-design/tools.js`, `ui/ui-design-mode.js`, `ipc/ui-design.js`, `ui-design/instructions.js`, `ui/control-center-surface.js`. The facts in this card were checked against code, not current user stores. This revision does not claim that new Assistant features have been accepted in the installed runtime.

