class CodexError extends Error {
  constructor(code, userMessage, technicalMessage, recoverable = true) {
    super(technicalMessage || userMessage);
    this.name = "CodexError";
    this.code = code;
    this.userMessage = userMessage;
    this.technicalMessage = technicalMessage || userMessage;
    this.recoverable = recoverable;
  }
}

const userError = (code, userMessage, technicalMessage, recoverable = true) =>
  new CodexError(code, userMessage, technicalMessage, recoverable);

function toCodexError(error) {
  if (error instanceof CodexError) return error;
  return userError("unexpected_error", "Не удалось проверить подключение к Codex.", error?.message || String(error));
}

module.exports = {CodexError, userError, toCodexError};
