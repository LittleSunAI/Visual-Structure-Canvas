# Reminders, monitoring, and safety checks

`tool_id: time`

## Purpose

Persistent once/interval reminders, a separate attention ACK, and background checks are connected in the source code. An empty tick does not call the model; missed intervals are combined. Owner conditions require an issued conditionRef and a verified adapter: for now, this input has been added to the UI design for results from individual roles. A wait set before a UI task is created first has pending-binding and is bound to the native gate before the first job is accepted. This documentation does not mean that a particular timer or hold has been set: a command receipt is required.

## Three time-related reasons

| Reason | Example | Result |
|---|---|---|
| Reminder | “Remind me this evening to check the calculator” | One targeted message at the scheduled time |
| Monitoring | “Report every ten minutes” | A report at the specified interval, including an unchanged status if requested |
| Safety check | Checking for a missed result/question | A brief backend check; the model is called only if a reason to investigate is found |

Mockup and implementation readiness is determined by events and fresh owner data, not by a timer that regularly rereads all chats. Talking to a person does not reset the background-check deadline.

## Settings and limitations

The scope, deadline, repetition, and request to report/show are taken from the instruction. If no monitoring interval is specified, the assistant may choose a reasonable one and briefly state it. An interval specified by the person takes priority. The technical default safety-check intervals are 60 seconds while work is open and 60 minutes in a quiet state; these are engineering values for testing, not a required frequency for model conversations.

When reporting a deadline to a person, use the local time and time zone prepared by the program; a source UTC deadline cannot simply be stated as local time. Correct timer firing and the accuracy of the time stated to the person are checked separately.

The Canvas process must be running: a closed application or a hung main process does not guarantee a wake-up. No new Windows service is planned. Manual pause, unknown outcome, and quota restrictions remain in force.

## Events and response

Using the reason reference, the related request/instruction and the latest result are read. An empty check means zero model turns. A busy assistant does not receive a second parallel turn: the reason remains in the incoming queue until an allowed boundary. Changing or canceling a request disables its previous callbacks.

A repeated event and a timer are deduplicated into one delivery. After a restart, missed periods are combined into the current report and marked as missed. An unknown outcome is checked first; the same error does not trigger endless model calls. When the monitored work is complete, repetition ends after the required final action.

## Showing and waiting

A one-time display, a periodic report, and a requirement to wait for a check are distinct. A timer does not itself hold the tool stage. “Show me and wait for me” requires a confirmed boundary at the executor; ACK, viewing, and canceling a notification do not release it. A deadline passing does not mean the task is complete or that continuation is permitted.

A request for the result of a future agreed step stays with the existing instruction until a native task is created. It is bound when the correct task is accepted, without a separate timer or model poll and without creating an empty task. If a person needs to be awaited, the boundary is set before the transition is allowed. “Saved for a future task” does not mean “the executor has already been stopped.”

## Available commands and sources

read_advisor_inbox reads the targeted attention queue. set_assistant_request saves a time or an available native condition; ack_advisor_attention separately confirms processing of the received event. These commands are connected, but an unsupported waiting boundary does not become available just because a timer exists. Full technical contract — [C05–C07](../contracts/PROTOCOL-RU.md); working state and results — [Control Center](./control-center.md). Actual registration and delivery are confirmed by the program, not by a model promise. Documentation revision: 30.10.2026.
