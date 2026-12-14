"use strict";

const path = require("path");
const {randomUUID} = require("crypto");

function managedSessionError(code, message) {
  return Object.assign(new Error(message), {code});
}

function normalizedRoot(value) {
  const resolved = path.resolve(String(value || ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function clean(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

class ManagedSessionRegistry {
  constructor({ttlMs = 30 * 60 * 1000, now = () => Date.now(), createToken = () => randomUUID()} = {}) {
    this.ttlMs = Math.max(1, Number(ttlMs) || 1);
    this.now = now;
    this.createToken = createToken;
    this.sessions = new Map();
  }

  issue({projectRoot, taskId = null, runId = null, threadId = null, accountGeneration = 0} = {}) {
    if (!projectRoot) throw managedSessionError("MANAGED_PROJECT_REQUIRED", "Managed-сессии требуется проект.");
    const issuedAt = this.now();
    const owner = {
      projectRoot: normalizedRoot(projectRoot),
      taskId: clean(taskId),
      runId: clean(runId),
      threadId: clean(threadId),
      accountGeneration: Number(accountGeneration) || 0
    };
    const scope = owner.taskId || owner.runId || owner.threadId ? "task" : "new-task";
    if (scope === "task" && (!owner.taskId || !owner.runId)) {
      throw managedSessionError("MANAGED_SESSION_INCOMPLETE", "Managed-сессия задачи должна быть связана с taskId и runId.");
    }
    for (const [key, existing] of this.sessions) {
      const expired = existing.expiresAt < issuedAt;
      if (expired) {
        this.sessions.delete(key);
        continue;
      }
      const sameOwner = existing.projectRoot === owner.projectRoot
        && existing.taskId === owner.taskId
        && existing.runId === owner.runId
        && existing.threadId === owner.threadId
        && existing.accountGeneration === owner.accountGeneration;
      if (sameOwner) {
        existing.expiresAt = issuedAt + this.ttlMs;
        this.sessions.set(key, existing);
        return {...existing};
      }
    }
    const token = this.createToken();
    const session = {...owner, token, scope, issuedAt, expiresAt: issuedAt + this.ttlMs};
    this.sessions.set(token, session);
    return {...session};
  }

  validate(token, {projectRoot, taskId = null, runId = null, threadId = null, accountGeneration = 0} = {}) {
    const key = clean(token);
    const session = key ? this.sessions.get(key) : null;
    if (!session || session.expiresAt < this.now()) {
      if (key) this.sessions.delete(key);
      throw managedSessionError("MANAGED_SESSION_INVALID", "Managed-сессия недействительна или истекла.");
    }
    if (normalizedRoot(projectRoot) !== session.projectRoot) {
      throw managedSessionError("MANAGED_PROJECT_MISMATCH", "Managed-сессия принадлежит другому проекту.");
    }
    if (Number(accountGeneration) !== session.accountGeneration) {
      throw managedSessionError("MANAGED_ACCOUNT_GENERATION_MISMATCH", "Managed-сессия создана для другого поколения аккаунта.");
    }
    const actual = {taskId: clean(taskId), runId: clean(runId), threadId: clean(threadId)};
    for (const field of ["taskId", "runId", "threadId"]) {
      if (actual[field] !== session[field]) {
        const label = field === "taskId" ? "задаче" : field === "runId" ? "запуску" : "потоку";
        throw managedSessionError(`MANAGED_${field.replace("Id", "").toUpperCase()}_MISMATCH`, `Managed-сессия принадлежит другому ${label}.`);
      }
    }
    return {...session};
  }

  clear() {
    this.sessions.clear();
  }
}

module.exports = {ManagedSessionRegistry};
