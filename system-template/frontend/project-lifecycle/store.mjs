export const ACTIONS = Object.freeze([
  "install",
  "repair",
  "update",
  "task-cleanup",
  "workflow-reset",
  "rollback",
]);

export class ProjectLifecycleStore {
  constructor(api) {
    this.api = api;
    this.state = {
      project: null,
      readOnly: true,
      loading: false,
      error: null,
      preview: null,
      history: [],
    };
  }

  snapshot() {
    return structuredClone(this.state);
  }

  async inspect(folder) {
    this.state.loading = true;
    this.state.error = null;
    try {
      this.state.project = await this.api.post("/api/projects/inspect", { folder });
      return this.snapshot();
    } finally {
      this.state.loading = false;
    }
  }

  async open(folder, readOnly = false) {
    this.state.loading = true;
    try {
      this.state.project = await this.api.post("/api/projects/open", {
        folder,
        read_only: Boolean(readOnly),
      });
      this.state.readOnly = Boolean(readOnly);
      this.state.history = this.state.project.history ?? [];
      return this.snapshot();
    } finally {
      this.state.loading = false;
    }
  }

  canApply() {
    return Boolean(
      !this.state.readOnly &&
      this.state.preview?.apply_allowed &&
      !this.state.loading
    );
  }

  async preview(action, request = {}) {
    if (!ACTIONS.includes(action)) throw new Error("Unknown lifecycle action");
    this.state.loading = true;
    this.state.error = null;
    try {
      this.state.preview = await this.api.post(
        `/api/project-lifecycle/${action}/preview`,
        { request },
      );
      return structuredClone(this.state.preview);
    } catch (error) {
      this.state.error = String(error?.message ?? error);
      throw error;
    } finally {
      this.state.loading = false;
    }
  }

  async apply() {
    if (!this.canApply()) throw new Error("Apply is disabled");
    const plan = this.state.preview;
    this.state.loading = true;
    try {
      const result = await this.api.post(
        `/api/project-lifecycle/${plan.action}/apply`,
        { plan_id: plan.plan_id, plan_sha256: plan.plan_sha256 },
      );
      this.state.preview = null;
      return result;
    } finally {
      this.state.loading = false;
    }
  }

  cancelPreview() {
    this.state.preview = null;
  }

  reset() {
    this.state.project = null;
    this.state.preview = null;
    this.state.error = null;
    this.state.history = [];
    this.state.readOnly = true;
  }
}
