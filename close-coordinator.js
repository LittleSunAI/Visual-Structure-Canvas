"use strict";

const DEFAULT_ERROR_MESSAGE = "Не удалось сохранить проект перед закрытием.";

class CloseCoordinator {
  constructor({requestSave, publishState, quit, cancelSave = null, record = null, saveTimeoutMs = 15000} = {}) {
    if (typeof requestSave !== "function") throw new TypeError("CloseCoordinator requires requestSave.");
    if (typeof publishState !== "function") throw new TypeError("CloseCoordinator requires publishState.");
    if (typeof quit !== "function") throw new TypeError("CloseCoordinator requires quit.");
    this.requestSave = requestSave;
    this.publishState = publishState;
    this.quit = quit;
    this.cancelSave = typeof cancelSave === "function" ? cancelSave : () => {};
    this.record = typeof record === "function" ? record : () => {};
    this.saveTimeoutMs = Math.max(10, Number(saveTimeoutMs) || 15000);
    this.phase = "idle";
    this.attempt = 0;
    this.message = "";
    this.disposed = false;
  }

  snapshot() {
    return {
      phase: this.phase,
      attempt: this.attempt,
      message: this.message,
      canCancel: this.phase === "saving" || this.phase === "error",
      canDiscard: this.phase === "saving" || this.phase === "error"
    };
  }

  transition(phase, message = "") {
    this.phase = phase;
    this.message = String(message || "");
    const snapshot = this.snapshot();
    if (!this.disposed) this.publishState(snapshot);
    return snapshot;
  }

  async requestClose() {
    if (this.disposed) return this.snapshot();
    if (this.phase !== "idle") {
      this.publishState(this.snapshot());
      return this.snapshot();
    }
    return this.saveAndQuit();
  }

  async saveAndQuit() {
    const attempt = ++this.attempt;
    this.transition("saving", "Сохраняем последние изменения проекта…");
    this.record({action: "close-save-started", attempt});
    let outcome;
    let timeoutId;
    try {
      const requested = Promise.resolve(this.requestSave({attempt}));
      outcome = await Promise.race([
        requested,
        new Promise(resolve => { timeoutId = setTimeout(() => resolve({saved:false,timedOut:true,message:"Сохранение не ответило вовремя. Можно повторить, отменить закрытие или выйти без ожидания."}), this.saveTimeoutMs); })
      ]);
      if (outcome?.timedOut) this.cancelSave();
    } catch (error) {
      outcome = {saved: false, message: error?.message || DEFAULT_ERROR_MESSAGE};
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
    if (this.disposed || attempt !== this.attempt) return this.snapshot();
    if (!outcome?.saved) {
      const message = String(outcome?.message || DEFAULT_ERROR_MESSAGE);
      this.record({action: "close-save-failed", attempt, message});
      return this.transition("error", message);
    }
    this.record({action: "close-save-completed", attempt});
    return this.finish("saved");
  }

  cancel() {
    if (this.disposed || !["saving", "error"].includes(this.phase)) return this.snapshot();
    const attempt = this.attempt;
    if (this.phase === "saving") {
      this.attempt += 1;
      this.cancelSave();
    }
    this.record({action: "close-cancelled", attempt});
    return this.transition("idle");
  }

  async discard() {
    if (this.disposed || !["saving", "error"].includes(this.phase)) return this.snapshot();
    const attempt = this.attempt;
    if (this.phase === "saving") {
      this.attempt += 1;
      this.cancelSave();
    }
    this.record({action: "close-without-save", attempt});
    return this.finish("discarded");
  }

  async finish(reason) {
    this.transition("quitting", reason === "discarded"
      ? "Закрываем Canvas без повторного сохранения…"
      : "Проект сохранён. Завершаем работу…");
    try {
      await this.quit({reason});
      return this.snapshot();
    } catch (error) {
      const message = error?.message || "Не удалось завершить работу приложения.";
      this.record({action: "close-quit-failed", attempt: this.attempt, message});
      return this.transition("error", message);
    }
  }

  dispose() {
    this.disposed = true;
    this.attempt += 1;
    this.phase = "idle";
    this.message = "";
  }
}

module.exports = {CloseCoordinator, DEFAULT_ERROR_MESSAGE};
