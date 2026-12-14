class WorkflowHumanCheck {
  constructor({plan}) {
    this.plan = plan;
  }

  async pending(planPath, results = {}) {
    const checks = await this.plan.humanChecks(planPath);
    return checks.filter(check => !results[check.key]);
  }

  activate(checks) {
    return {pendingHumanChecks: checks, activeHumanCheck: checks[0] || null};
  }

  resolve(state, action) {
    if (!state.activeHumanCheck) throw new Error("Нет ожидающей проверки пользователя.");
    if (!new Set(["passed", "skipped"]).has(action)) throw new Error("Неизвестное решение человеческой проверки.");
    const current = state.activeHumanCheck;
    const results = {...(state.humanCheckResults || {}), [current.key]: {status: action, resolvedAt: new Date().toISOString()}};
    const remaining = (state.pendingHumanChecks || []).filter(check => check.key !== current.key);
    return {
      humanCheckResults: results,
      pendingHumanChecks: remaining,
      activeHumanCheck: remaining[0] || null
    };
  }
}

module.exports = {WorkflowHumanCheck};
