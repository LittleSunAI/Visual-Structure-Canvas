# Voice input

`tool_id: voice`

## Purpose and current availability

Ordinary dictation records an utterance and returns the text to the captured composer; manual recording does not imply automatic sending. The existing VoiceRecorder → voice:transcribe → VoiceTranscriptionService flow is used in many chats and for the initial input in Ideas Development. Persistent Live is the Assistant’s standalone voice mode.

## Connected modes

There are three modes: Live; manual dictation in regular Codex; and local handling that records and sends utterances, then returns to waiting for the wake word. The third mode is connected in the source code, and its real-world acoustic acceptance testing is ongoing. The local wake detector is not cloud ASR and is not a separate project manager.

In the third mode, a short pause sends a nonempty segment; a long pause returns to waiting for the wake word while leaving the detector enabled. The initial values are 2/10 seconds, adjustable in settings; the long pause must exceed the short pause. Silence after a segment has already been sent does not create a new ASR request. A late ASR response does not extend the listening period. Turning the mode off or changing modes cancels the previous automatic send; background projects are not stopped by this.

For Live, recognition of individual complete commands is retained. A separate dictation mode has been added for local dictation: say the wake word at the beginning of speech, then record several segments without closing the microphone. Having an implementation does not replace testing it with real audio and a microphone.

The main general input has been switched to Codex/ChatGPT; an explicitly selected local provider remains selected. Old OpenAI/OpenRouter selections migrate to codex; on error, there is no automatic switch to another paid provider. WAV — PCM16 mono 16 kHz. The working limit is 590 seconds (9:50), five seconds less than the previously tested 595 seconds; this is not a proven server maximum. A long WAV of 582,445 seconds (18 638 284 bytes) was accepted on 31.10 through the production voice IPC and the existing Codex/ChatGPT connection: the beginning, 13 middle sections, and the end were preserved. This is a synthetic speech recording, not a test with a human using a microphone. The token remains in the main process. Live has not been replaced.

## Input, actions, and result

Record/stop/cancel/retry are the existing shared buttons. The microphone/language/glossary/provider settings apply to ASR; the chat model/effort settings apply to text work. A provider error or cancellation preserves the data needed for an allowed retry and does not send speech to another chat after a project/task/role/epoch change. The returned text does not mean the task has been completed. Any new transcription must preserve the UX and sending rules of each location; Live must not be replaced.

## Example

Dictation in Implementation → text in that task’s same composer; switching to another tool during recognition does not redirect a late reply into its field.
## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the details below are specific to this source. The situations below do not guarantee a separate event for each internal step: rely on the event actually received and the owner’s current state.

| Situation | What to read | Conclusion/action |
|---|---|---|
| A recognition result arrives | requestId and captured project/task/role/composer/epoch, cancel/mode | Insert only into the permitted original destination; recognition does not complete the task. |

## Settings: source defaults

These are source defaults, **not the user’s current selection**; see the [settings rules](common.md#general-settings-rules).

| Field | Source default | Meaning and effect |
|---|---|---|
| `provider` | `"codex"` | General dictation through ChatGPT/Codex; local must be selected explicitly. Old openai/openrouter values migrate to codex. |
| `language` | `"ru"` | Dictation language: ru/auto. |
| `deviceId` | `"default"` | Selected microphone; consulting this reference does not change the device. |
| `localModelId` | `"small-q5_1"` | Selected local ASR model. |
| `openaiModelId` | `"gpt-transcribe"` | Compatibility field for legacy settings; it does not select the active dictation route. |
| `openrouterModelId` | `"openai/gpt-transcribe"` | Compatibility field; there is no automatic fallback to OpenRouter. |
| `maxDurationSeconds` | `590` | Working recording limit of 9:50; not a claim about the server maximum. |
| `glossary` | `""` | Hint glossary of up to 2000 characters, only when the provider supports it. |

## Sources and currency

Source baseline: 26.10.2026; clarification of the local path on 27.10. `voice/settings-service.js`, `voice/transcription-service.js`, `ipc/voice.js`, `ui/voice-recorder.js`, `ui/voice-audio.js`, `advisor/wake-service.js`, `advisor/wake-worker.js`, `advisor/voice-commands.js`. The facts in this card were checked against the code, not current user stores. Availability is described based on source code as of 30.10.2026; actual acceptance results are kept separately in the implementation log and are not data for starting a run.
