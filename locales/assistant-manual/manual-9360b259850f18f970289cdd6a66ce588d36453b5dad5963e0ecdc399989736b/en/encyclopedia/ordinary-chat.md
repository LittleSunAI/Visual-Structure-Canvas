# Idea Map and Regular Chats

`tool_id: ordinary-chat`

## Purpose

Free-form discussion, preparing files and tasks, and working with regular Codex in the selected project. A new chat creates an independent context. Manually maintained “My Ideas,” idea capsules, and groups retain their user-defined meaning; they are not an automatic list of the Assistant’s tasks.

## Roles, Settings, and Materials

One regular model; modelId/reasoningEffort from the selected catalog; commentaryMode none/concise/detailed; accessMode none/readOnly/workspaceWrite and session-only fullAccess. fullAccess is not saved to disk; sanitize legacy returns workspaceWrite. Additional files and history belong to a specific conversation. Shared chat layout does not combine contexts across tools. Size, draft/queue/voice belong to their own captured address. Global fullAccess is not granted based on a selected reference.

## Actions and Availability

Send, use the standard turn/steer follow-up and queue; start a new chat/select history; choose a model/effort/access level; attach files. “Transfer to Assistant” explicitly transfers copies of selected materials and history, with receipt confirmation; switching tabs does not transfer them automatically. “Transfer to Implementation” creates a new prepared task; it does not mean the task is executed. The main assistant can use find_advisor_chats/read_advisor_chat only for registered Canvas chats in authorized projects.

## Results, Events, and Responses

The end of a reply does not mean the project is complete. queued/steered does not mean done. A pause or an unknown send outcome does not authorize sending a duplicate. Conversation text or attachments do not transfer the user’s authorization to another project. Check the transfer receipt and that the draft is preserved; transfer history is a snapshot, not ongoing synchronization.

## Example

Discussed a calculator and attached a photo → explicitly select “Transfer to Assistant” → the recipient sees the materials and history; the original conversation and draft remain.
## Event-Specific Responses

Apply the [general event response rules](common.md#general-response-to-events); the specifics for this source are below. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and the owner’s current state.

| Situation | What to read | Conclusion/action |
|---|---|---|
| A reply is complete or a set of materials is transferred | Thread/turn or the exact transfer command/recipient receipt | The end of a reply is not the project’s outcome; navigation is not a transfer. |

## Sources and Currency

Source baseline: 26.10.2026; event integration clarified on 30.10.2026. `codex/codex-settings-service.js`, `codex/chat-service.js`, `codex/ordinary-queue-store.js`, `advisor/chat-transfer.js`, `project-workflow/project-chat-materials.js`. The facts in this card were checked against the code, not current user stores. This revision does not claim installed/runtime acceptance of the Assistant’s new features.
