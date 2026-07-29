export const MODELS = ["luna", "terra", "sol"];
export const REASONING = ["low", "medium", "high", "xhigh"];

const clone = (value) => structuredClone(value);

export class ModelExecutionStore {
  constructor() {
    this.templates = {};
    this.profiles = {};
    this.committed = null;
    this.draft = null;
    this.scope = { scope: "project", target: null };
    this.dirty = false;
  }

  load({ templates, profiles = {}, effective }) {
    this.templates = clone(templates);
    this.profiles = clone(profiles);
    const profile = effective.effective_profile;
    this.committed = {
      execution_mode: effective.execution_mode,
      profile_id: profile?.profile_id ?? null,
      base_template: this.templateId(profile?.profile_id) ?? "ordinary",
      roles: clone(
        profile?.roles ?? this.templates.complex?.roles ?? {},
      ),
      escalation: clone(effective.escalation),
      label: profile?.profile_id ?? "Текущий чат Codex",
    };
    this.cancel();
  }

  templateId(profileId) {
    return Object.entries(this.templates).find(
      ([, value]) => value.id === profileId,
    )?.[0] ?? null;
  }

  setMode(currentChatOnly) {
    this.draft.execution_mode = currentChatOnly
      ? "current-chat-only"
      : "agent-routing";
    this.dirty = true;
  }

  selectTemplate(templateId) {
    const template = this.templates[templateId];
    if (!template) throw new Error(`Unknown template: ${templateId}`);
    this.draft.profile_id = template.id;
    this.draft.base_template = templateId;
    this.draft.roles = clone(template.roles);
    this.draft.escalation = clone(template.escalation);
    this.draft.label = template.name;
    this.dirty = true;
  }

  editAsCustom() {
    this.draft.profile_id = null;
    this.draft.label = `Свой — на основе ${
      this.templates[this.draft.base_template]?.name ?? "профиля"
    }`;
    this.dirty = true;
  }

  editRole(roleId, field, value) {
    if (!this.draft.roles[roleId]) throw new Error(`Unknown role: ${roleId}`);
    if (field === "model" && !MODELS.includes(value)) {
      throw new Error(`Unsupported model: ${value}`);
    }
    if (field === "reasoning" && !REASONING.includes(value)) {
      throw new Error(`Unsupported reasoning: ${value}`);
    }
    if (this.draft.profile_id) this.editAsCustom();
    this.draft.roles[roleId][field] = value;
    this.dirty = true;
  }

  setEscalation(patch) {
    this.draft.escalation = {
      ...this.draft.escalation,
      ...clone(patch),
      preserve_reasoning: true,
    };
    this.dirty = true;
  }

  setScope(scope, target = null) {
    if (!["project", "task-type", "task"].includes(scope)) {
      throw new Error(`Unknown scope: ${scope}`);
    }
    this.scope = { scope, target };
  }

  cancel() {
    if (!this.committed) return;
    this.draft = clone(this.committed);
    this.dirty = false;
  }

  commit(effective) {
    this.load({
      templates: this.templates,
      profiles: this.profiles,
      effective,
    });
  }

  profilePayload({ id, name, description = "" }) {
    if (!id || !name) throw new Error("Profile id and name are required");
    return {
      id,
      name,
      description,
      base_template: this.draft.base_template,
      roles: clone(this.draft.roles),
    };
  }

  previewPayload({ reset = false } = {}) {
    const payload = {
      action: reset ? "reset" : "apply",
      scope: this.scope.scope,
    };
    if (this.scope.scope !== "project") {
      if (!this.scope.target) throw new Error("Scope target is required");
      payload.target = this.scope.target;
    }
    if (!reset) {
      payload.execution_mode = this.draft.execution_mode;
      payload.escalation = clone(this.draft.escalation);
      if (this.draft.profile_id) {
        payload.profile_id = this.draft.profile_id;
      } else {
        payload.roles = clone(this.draft.roles);
      }
    }
    return payload;
  }
}
