"use strict";
// Live has transcript deltas and a commentary ACK, but no voice-turn-done event.
// Delivery uses an explicitly observed local quiet tail, never the first delta.
class AdvisorNotificationDelivery {
    constructor({ clock = Date.now, quietMs = 2000 } = {}) { this.clock = clock; this.quietMs = quietMs; this.reset(); }
    reset() { this.current = null; }
    start(item) { this.current = { ...item, acknowledged: false, transcriptLength: 0, audioObserved: false, lastTranscriptAt: 0, lastAudioAt: 0, responseId: null, interrupted: false }; return this.current; }
    observe(event, { continuation = false } = {}) {
        const item = this.current;
        if (!item)
            return;
        const now = this.clock();
        if (event.type === "session.input_transcript.delta" && String(event.delta || "").trim())
            item.interrupted = true;
        if (event.type === "session.commentary.appended" && event.client_event_id === item.eventId)
            item.acknowledged = true;
        if (event.type === "session.output_transcript.delta" && event.delta) {
            item.transcriptLength += event.delta.length;
            item.lastTranscriptAt = now;
        }
        const inner = event.type === "response.event" ? event.event : null;
        if (item.route === "backend" && inner) {
            const responseId = inner.response_id || inner.response?.id;
            if (inner.type === "response.created") {
                item.responseId = responseId;
                item.acknowledged = false;
            }
            if (inner.type === "response.completed" && responseId && responseId === item.responseId && !continuation)
                item.acknowledged = true;
            if (["response.failed", "response.incomplete", "response.cancelled"].includes(inner.type))
                item.interrupted = true;
        }
        if (event.type === "error" && [item.eventId, item.responseEventId].includes(event.client_event_id))
            item.interrupted = true;
    }
    sampleAudio(level) { if (this.current && Number.isFinite(level) && level > 0.0005) {
        this.current.audioObserved = true;
        this.current.lastAudioAt = this.clock();
    } }
    complete({ backendBusy = false } = {}) { const item = this.current, now = this.clock(); return Boolean(item && !item.interrupted && item.acknowledged && item.transcriptLength && item.audioObserved && !backendBusy && now - Math.max(item.lastTranscriptAt, item.lastAudioAt) >= this.quietMs); }
}
if (typeof module !== "undefined")
    module.exports = { AdvisorNotificationDelivery };
else
    window.AdvisorNotificationDelivery = AdvisorNotificationDelivery;
