"use strict";

const {OpenAIResponsesImplementationAdapter} = require("./openai-responses-adapter");
const {registerApprovedImplementationAdapter} = require("./approved-adapter-registry");
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function createProductionAdapterResolver({approvalStore, credentialsService, catalogProvider} = {}) {
  if (typeof approvalStore?.allows !== "function" || typeof credentialsService?.key !== "function" ||
    typeof catalogProvider !== "function")
    throw new TypeError("MODEL_CAPABILITY");
  const registered = new Map();
  const list = (projectId, projectRoot) => {
    const models = catalogProvider();
    if (!Array.isArray(models)) return [];
    const ids = new Set();
    return models.flatMap((model, catalogOrder) => {
      const modelId = model?.id;
      if (typeof modelId !== "string" || !MODEL.test(modelId) || ids.has(modelId)) return [];
      ids.add(modelId);
      const context = model.contextWindowTokens;
      if (!Number.isSafeInteger(context) || context < 4096) return [];
      const approved = approvalStore.allows(projectId, projectRoot, modelId, "openai");
      const key = `${projectId}\0${projectRoot}\0${modelId}`;
      const maxOutputTokens = Math.min(12000, Number.isSafeInteger(model.maxOutputTokens) &&
        model.maxOutputTokens > 0 ? model.maxOutputTokens : 12000);
      const signature = `${context}:${maxOutputTokens}`;
      if (registered.get(key)?.signature !== signature) {
        const authorizeProject = () => approvalStore.allows(projectId, projectRoot, modelId, "openai");
        const adapter = new OpenAIResponsesImplementationAdapter({
          modelId, modelVersion: modelId, maxContextTokens: context,
          maxOutputTokens,
          projectPolicyApproved: true, projectId, projectRoot, authorizeProject,
          apiKeyProvider: () => credentialsService.key("openai")
        });
        registerApprovedImplementationAdapter({projectId, projectRoot, adapter,
          capability: adapter.capability.capability, authorizeProject});
        registered.set(key, {adapter, signature});
      }
      const adapter = registered.get(key).adapter;
      return [{adapter, capability: adapter.capability.capability, projectApproved: approved,
        expectedCost: Number.isFinite(model.expectedCost) ? model.expectedCost : null,
        catalogOrder, label: model.displayName || modelId}];
    });
  };
  const resolve = (projectId, projectRoot) => {
    const candidate = list(projectId, projectRoot).find(item => item.projectApproved);
    return candidate ? {adapter: candidate.adapter, capability: candidate.capability} : null;
  };
  resolve.list = list;
  return resolve;
}

module.exports = {createProductionAdapterResolver};
