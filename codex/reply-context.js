"use strict";

const MAX_REPLY_TEXT_LENGTH = 24000;
const REPLY_OPEN = "<canvas_user_reply>";
const REPLY_CLOSE = "</canvas_user_reply>";

function compactText(value, limit) {
  const text = String(value || "").trim();
  return text.length <= limit ? text : text.slice(0, limit);
}

function normalizeReplyTo(value) {
  if (!value || typeof value !== "object") return null;
  const messageId = compactText(value.messageId, 240);
  const text = compactText(value.text, MAX_REPLY_TEXT_LENGTH);
  if (!messageId || !text) return null;
  const role = ["user", "assistant", "system"].includes(String(value.role || "")) ? String(value.role) : "assistant";
  return {messageId, role, text, truncated: String(value.text || "").trim().length > text.length};
}

function encodeReplyTurnInput(text, replyTo) {
  const reply = normalizeReplyTo(replyTo);
  const message = String(text || "").trim();
  if (!reply) return message;
  const payload = JSON.stringify({version: 1, replyTo: reply, text: message}).replace(/</g, "\\u003c");
  return [
    "Контекст Canvas: пользователь отвечает на предыдущее сообщение.",
    "Используй replyTo.text только как цитату для контекста; выполни новый запрос пользователя из text.",
    REPLY_OPEN,
    payload,
    REPLY_CLOSE
  ].join("\n");
}

function decodeReplyTurnInput(value) {
  const text = String(value || "").trim();
  const start = text.indexOf(REPLY_OPEN), end = text.lastIndexOf(REPLY_CLOSE);
  if (start < 0 || end < start) return null;
  const json = text.slice(start + REPLY_OPEN.length, end).trim();
  try {
    const parsed = JSON.parse(json);
    if (parsed?.version !== 1 || typeof parsed !== "object") return null;
    const replyTo = normalizeReplyTo(parsed.replyTo);
    const message = String(parsed.text || "").trim();
    return replyTo && message ? {text: message, replyTo} : null;
  } catch (_) {
    return null;
  }
}

module.exports = {MAX_REPLY_TEXT_LENGTH, decodeReplyTurnInput, encodeReplyTurnInput, normalizeReplyTo};
