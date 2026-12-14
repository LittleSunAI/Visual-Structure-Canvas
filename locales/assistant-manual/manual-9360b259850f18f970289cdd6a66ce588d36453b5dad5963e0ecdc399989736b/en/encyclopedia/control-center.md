# Control Center and Shared Queue

`tool_id: control-center`

## Purpose and availability

A shared overview, targeted data for native tools, history, and standard controls. The Center is not a new scheduler and does not own tasks. Codex in a standard session reads it through `read_canvas_control` within its own scoped session; `control_canvas_execution` passes only an action that is actually available to the exact owner. Read `detail` and its `allowedActions` first. Repeated commands are checked against the native receipt. The Center’s UI does not give the model access to launches or waits that are not connected to it.

In the Assistant overview, a project has two distinct goals: a full stop, and pausing or resuming the queue. The latter reads native upper-control without a full stop inventory. `effectivePaused` confirms that admission is blocked; confirmation that effects already in progress have stopped is checked separately. Rereading the same area updates the revision of the Center’s private session; commands still require current `detail`/CAS.

## Data, settings, and reading

`GlobalControlCenter`: `openSession`/`setScope`/`overview`/`detail`/`section`/`page`/`command`/`closeSession`. A session contains a captured scope and revision; requests address the exact project/kind/task/run/attempt/ref/revision. Project/tool/active-only/search filters and selected tabs change the view. `active-only` filters for actual native activity; it is not a command to resume. A user screen has 11 detail topics, but owner sections and UI tabs are not equivalent; request the topics/continuation refs that were provided. The lite overview does not load all histories or tabs.

A historical snapshot of launch settings differs from future defaults. Usage shows coverage, dedupe per-turn, and cached/unknown values; it does not substitute zeros for unavailable values. A read error does not change the native receipt. Saved/cached/partial/unavailable is not pass. The 24 MiB budget for detail/page/section payloads and bounded native reads are upper limits, not recommended sizes for every request. A cursor belongs to its captured scope/version; a late response from another area is not applied.

## Control and completion

Standard commands require an exact target/CAS/ACK/idempotency and the capability owner. A shared stop is fenced until owners/children are confirmed stopped; accepted stop does not mean stopped. The three manual pauses—global/project/task—are independent; resuming at a higher level does not remove lower-level pauses. Quota/recovery/unknown/unconfirmed stop conditions hold resources. Two `projectId`s can overlap in their physical roots.

The work area allows up to 5 open projects. The broker’s basic limits are: `hardCeiling`/`effectiveCapacity` — 3, `reservedInteractive` — 1. This does not mean 5 models can run at once. Read the currently available capacity from the broker; waiting for child work does not by itself prove an error. Coordinator development risks are outside the scope of this reference.

## Events and response

`notifyChange` is scoped/coalesced: it reports a change or invalidation, not a complete new result. The Assistant rereads the specific item and applies that tool’s rules and the user’s conditions. Events, observation, and timers are part of the existing delivery mechanism; there is no second execution queue.

## Example

“Stop Deployment for Project A” → exact current execution/permission → native stop → ACK → verified tree shutdown, or an honest stopping/unconfirmed status. Do not guess the target from the open chat.
Saved project UI view preferences (panel sizes/selected tab) and Center filters are not launch policy. Always check shared limits/roots/pauses with their owners. A new native task is created by its tool, not by the command for managing an existing card.

Detailed task: overview Overview, work Work, chats Chats, changes Changes, checks Checks, materials Materials, errors Errors, events Events, result Result, statistics Statistics, settings Settings. Shared screen: overview/queue/attention/errors/history. UI events correspond to native history; do not confuse a label with a topic.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following describes this source’s specifics. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner’s current data.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Scoped invalidation/card change | Only the changed item/section, with captured revision and coverage | Reread through the owner; the event does not mean completion and does not grant new permission. |

## Sources and currency

Source baseline: 26.10.2026; event integration clarified on 30.10.2026. `multi-project/global-control-center.js`, `multi-project/native-control-center-reader.js`, `multi-project/native-control-center-providers.js`, `multi-project/resource-coordinator.js`, `main.js`, `ui/control-center-surface.js`. The facts in this card were checked against the code, not current user stores. This revision makes no claim that new Assistant features have been accepted in the installed/runtime environment.
