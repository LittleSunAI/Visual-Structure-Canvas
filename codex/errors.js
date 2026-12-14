class CodexError extends Error {
  constructor(code, userMessage, technicalMessage, recoverable = true, presentation = null) {
    super(technicalMessage || userMessage);
    this.name = "CodexError";
    this.code = code;
    this.userMessage = userMessage;
    this.technicalMessage = technicalMessage || userMessage;
    this.recoverable = recoverable;
    // Optional captions never participate in error classification or recovery.
    if(presentation&&typeof presentation.key==='string'&&presentation.args&&typeof presentation.args==='object'&&!Array.isArray(presentation.args)){
      const values=Object.entries(presentation.args);
      if(values.every(([,value])=>typeof value==='string'||typeof value==='number'&&Number.isFinite(value)))this.presentation={key:presentation.key,args:Object.fromEntries(values)};
    }
  }
}

const userError = (code, userMessage, technicalMessage, recoverable = true, presentation = null) =>
  new CodexError(code, userMessage, technicalMessage, recoverable, presentation);

function toCodexError(error) {
  if (error instanceof CodexError) return error;
  const normalized=userError("unexpected_error", "Не удалось проверить подключение к Codex.", error?.message || String(error));
  for(const key of ["nativeEffectUnknown","nativeTerminalConfirmed","nativeThreadId","nativeTurnId"])if(error?.[key]!==undefined)normalized[key]=error[key];
  return normalized;
}

function isAuthenticationRequiredMessage(value) {
  return /refresh token (?:was )?revoked|not logged in|authentication (?:is )?required|please (?:log in|sign in|run codex login)|access token could not be refreshed/iu.test(String(value || ""));
}

module.exports = {CodexError, userError, toCodexError, isAuthenticationRequiredMessage};
