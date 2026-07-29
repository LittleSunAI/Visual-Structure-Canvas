class ModelCatalogService {
  constructor({connectionService, settingsService}) {
    this.connectionService = connectionService;
    this.settingsService = settingsService;
    this.models = [];
    this.status = "idle";
    this.notice = null;
  }

  async refresh() {
    this.status = "loading";
    this.notice = null;
    try {
      await this.connectionService.ensureAuthenticated();
      const response = await this.connectionService.getRpc().request("model/list", {limit: 100});
      this.models = (response.data || []).filter(model => !model.hidden).map(model => ({
        id: model.id,
        displayName: model.displayName || model.id,
        hidden: Boolean(model.hidden),
        isDefault: Boolean(model.isDefault),
        inputModalities: Array.isArray(model.inputModalities) ? model.inputModalities : [],
        defaultReasoningEffort: model.defaultReasoningEffort || null,
        supportedReasoningEfforts: (model.supportedReasoningEfforts || []).map(item => ({
          reasoningEffort: item.reasoningEffort || item,
          description: item.description || ""
        })).filter(item => item.reasoningEffort)
      }));
      this.status = this.models.length ? "ready" : "unavailable";
      const saved = await this.settingsService.load();
      const model = this.resolveModel(saved.modelId);
      const effort = this.resolveEffort(model, saved.reasoningEffort);
      if (model?.id !== saved.modelId || effort !== saved.reasoningEffort) {
        await this.settingsService.update({modelId: model?.id || null, reasoningEffort: effort});
        if (saved.modelId && model?.id !== saved.modelId) this.notice = "Сохранённая модель больше недоступна; выбрана модель по умолчанию.";
      }
      return this.getState();
    } catch (_) {
      this.status = "unavailable";
      return this.getState();
    }
  }

  resolveModel(modelId) {
    return this.models.find(model => model.id === modelId)
      || this.models.find(model => model.isDefault)
      || this.models[0]
      || null;
  }

  resolveEffort(model, effort) {
    if (!model) return null;
    const available = model.supportedReasoningEfforts.map(item => item.reasoningEffort);
    return available.includes(effort) ? effort : (model.defaultReasoningEffort || available[0] || null);
  }

  getState() {
    const settings = this.settingsService.getSettings();
    return {status: this.status, models: this.models, selectedModelId: settings.modelId, selectedReasoningEffort: settings.reasoningEffort, notice: this.notice};
  }
}

module.exports = {ModelCatalogService};
