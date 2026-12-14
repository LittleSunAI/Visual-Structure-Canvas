const PRESET_IDS = Object.freeze(["fast", "balanced", "deep", "custom"]);
const IMPLEMENTATION_MODES = Object.freeze(["whole", "steps"]);
const PLAN_DECOMPOSITION_MODES = Object.freeze(["standard", "detailed"]);
const PLAN_SOURCES = Object.freeze(["attached", "generated"]);
const FINAL_VERIFICATION_MODES = Object.freeze(["whole", "items"]);
const VISUAL_VERIFICATION_MODES = Object.freeze(["off", "when_applicable", "required"]);
const VERIFICATION_LEVELS = Object.freeze(["none", "quick", "work", "full"]);
const FINAL_CHECK_IDS = Object.freeze(["spec", "safety", "performance", "functional"]);
const PARTICIPATION_MODES = Object.freeze(["ai", "user_ai"]);
const AGENT_MODES = Object.freeze(["solo", "free"]);
const ROUTE_IDS = Object.freeze(["analysisPlan", "execution", "verification"]);

const ROUTE_PROFILES = Object.freeze({
  low: Object.freeze({modelId: "tier:low", reasoningEffort: "low"}),
  medium: Object.freeze({modelId: "tier:medium", reasoningEffort: "medium"}),
  high: Object.freeze({modelId: "tier:high", reasoningEffort: "high"})
});

const PRESETS = Object.freeze({
  fast: Object.freeze({
    preset: "fast",
    implementationMode: "whole",
    usePlan: true,
    planSource: "generated",
    planDecompositionMode: "standard",
    verificationLevel: "quick",
    stepVerificationLevel: "quick",
    stepCheckEnabled: false,
    finalChecks: Object.freeze(["functional"]),
    plannerChecksEnabled: false,
    finalVerificationMode: "whole",
    maxCorrectionCycles: 1,
    visualVerificationMode: "off",
    verificationParticipation: "ai",
    agentMode: "solo",
    stepCheckProfile: ROUTE_PROFILES.low,
    routes: Object.freeze({
      analysisPlan: ROUTE_PROFILES.low,
      execution: ROUTE_PROFILES.low,
      verification: ROUTE_PROFILES.low
    })
  }),
  balanced: Object.freeze({
    preset: "balanced",
    implementationMode: "whole",
    usePlan: true,
    planSource: "generated",
    planDecompositionMode: "standard",
    verificationLevel: "work",
    stepVerificationLevel: "work",
    stepCheckEnabled: false,
    finalChecks: Object.freeze(["spec", "safety", "functional"]),
    plannerChecksEnabled: true,
    finalVerificationMode: "whole",
    maxCorrectionCycles: 3,
    visualVerificationMode: "when_applicable",
    verificationParticipation: "ai",
    agentMode: "solo",
    stepCheckProfile: ROUTE_PROFILES.medium,
    routes: Object.freeze({
      analysisPlan: ROUTE_PROFILES.medium,
      execution: ROUTE_PROFILES.medium,
      verification: ROUTE_PROFILES.medium
    })
  }),
  deep: Object.freeze({
    preset: "deep",
    implementationMode: "steps",
    usePlan: true,
    planSource: "generated",
    planDecompositionMode: "detailed",
    verificationLevel: "full",
    stepVerificationLevel: "full",
    stepCheckEnabled: true,
    finalChecks: Object.freeze(["spec", "safety", "performance", "functional"]),
    plannerChecksEnabled: true,
    finalVerificationMode: "items",
    maxCorrectionCycles: 5,
    visualVerificationMode: "required",
    verificationParticipation: "ai",
    agentMode: "solo",
    stepCheckProfile: ROUTE_PROFILES.high,
    routes: Object.freeze({
      analysisPlan: ROUTE_PROFILES.high,
      execution: ROUTE_PROFILES.high,
      verification: ROUTE_PROFILES.high
    })
  })
});

function oneOf(value, values, fallback) {
  return values.includes(value) ? value : fallback;
}

function normalizeRoute(value, fallback) {
  const route = value && typeof value === "object" ? value : {};
  return {
    modelId: String(route.modelId || fallback.modelId),
    reasoningEffort: String(route.reasoningEffort || fallback.reasoningEffort)
  };
}

function clonePreset(id) {
  const preset = PRESETS[id] || PRESETS.balanced;
  return {
    ...preset,
    finalChecks: [...preset.finalChecks],
    stepCheckProfile: {...preset.stepCheckProfile},
    routes: Object.fromEntries(ROUTE_IDS.map(routeId => [routeId, {...preset.routes[routeId]}]))
  };
}

function legacyFinalChecks(level) {
  return ({none: [], quick: ["functional"], work: ["spec", "safety", "functional"], full: [...FINAL_CHECK_IDS]})[level] || ["functional"];
}

function normalizeFinalChecks(value, fallback = ["functional"], {legacy = false} = {}) {
  const source = Array.isArray(value) ? value : fallback;
  const selected = FINAL_CHECK_IDS.filter(id => source.includes(id));
  if (!legacy && !selected.includes("functional")) selected.push("functional");
  return FINAL_CHECK_IDS.filter(id => selected.includes(id));
}

function verificationLevelFor(finalChecks) {
  const key = (finalChecks || []).join(",");
  if (!key) return "none";
  if (key === "functional") return "quick";
  if (key === "spec,safety,functional") return "work";
  if (key === FINAL_CHECK_IDS.join(",")) return "full";
  return "work";
}

function normalizeSettings(value = {}, fallback = PRESETS.balanced) {
  const base = value?.preset && PRESETS[value.preset]
    ? clonePreset(value.preset)
    : {
        ...fallback,
        routes: Object.fromEntries(ROUTE_IDS.map(routeId => [routeId, {...(fallback.routes?.[routeId] || ROUTE_PROFILES.medium)}]))
      };
  const routes = {};
  for (const routeId of ROUTE_IDS) routes[routeId] = normalizeRoute(value.routes?.[routeId], base.routes[routeId]);
  const stepCheckProfile = normalizeRoute(value.stepCheckProfile, value.stepCheckProfile ? (base.stepCheckProfile || routes.execution) : routes.execution);
  const usePlan = value.usePlan === undefined ? Boolean(base.usePlan) : Boolean(value.usePlan);
  const implementationMode = !usePlan
    ? "whole"
    : oneOf(value.implementationMode, IMPLEMENTATION_MODES, base.implementationMode);
  const legacyPolicy = (!Array.isArray(value.finalChecks) && (value.schemaVersion === 2 || Object.prototype.hasOwnProperty.call(value, "verificationLevel")))
    || (Array.isArray(value.finalChecks) && value.finalChecks.length === 0 && value.verificationLevel === "none");
  const requestedVerificationLevel = oneOf(value.verificationLevel, VERIFICATION_LEVELS, base.verificationLevel);
  const finalChecks = normalizeFinalChecks(
    value.finalChecks,
    legacyPolicy ? legacyFinalChecks(requestedVerificationLevel) : (base.finalChecks || legacyFinalChecks(requestedVerificationLevel)),
    {legacy: legacyPolicy}
  );
  const verificationLevel = verificationLevelFor(finalChecks);
  const requestedStepCheckEnabled = value.stepCheckEnabled === undefined
    ? (value.stepVerificationLevel === undefined ? Boolean(base.stepCheckEnabled) : value.stepVerificationLevel !== "none")
    : Boolean(value.stepCheckEnabled);
  const stepCheckEnabled = usePlan && implementationMode === "steps" && requestedStepCheckEnabled;
  const stepVerificationLevel = stepCheckEnabled ? "quick" : "none";
  const rawCycles = Number(value.maxCorrectionCycles ?? base.maxCorrectionCycles ?? 3);
  const maxCorrectionCycles = Math.min(10, Math.max(1, Number.isFinite(rawCycles) ? Math.trunc(rawCycles) : 3));
  const requestedUseVerificationPlan = value.useVerificationPlan === undefined
    ? (value.plannerChecksEnabled === undefined ? Boolean(base.plannerChecksEnabled) : Boolean(value.plannerChecksEnabled))
    : Boolean(value.useVerificationPlan);
  // "Без плана" is a direct-execution contract. A separate verification
  // plan before implementation would silently turn it back into planning.
  const useVerificationPlan = usePlan && requestedUseVerificationPlan;
  return {
    schemaVersion: 5,
    enabled: value.enabled === undefined ? Boolean(base.enabled) : Boolean(value.enabled),
    // Project rules stay enabled for ordinary chat by default. This opt-in
    // controls whether the same rules are also sent to Smart Memory turns.
    applyProjectRulesToSmartMemory: value.applyProjectRulesToSmartMemory === true,
    preset: oneOf(value.preset, PRESET_IDS, base.preset || "balanced"),
    usePlan,
    planSource: oneOf(value.planSource, PLAN_SOURCES, base.planSource || "generated"),
    planChoicePackageId: String(value.planChoicePackageId || "").trim() || null,
    implementationMode,
    planDecompositionMode: oneOf(value.planDecompositionMode, PLAN_DECOMPOSITION_MODES, base.planDecompositionMode || "standard"),
    verificationLevel,
    stepVerificationLevel,
    stepCheckEnabled,
    finalChecks,
    // plannerChecksEnabled remains a migration alias only. Runtime code uses
    // useVerificationPlan as the single setting for VERIFICATION_PLAN.json.
    plannerChecksEnabled: useVerificationPlan,
    useVerificationPlan,
    finalVerificationMode: oneOf(value.finalVerificationMode, FINAL_VERIFICATION_MODES, base.finalVerificationMode || "whole"),
    maxCorrectionCycles,
    visualVerificationMode: oneOf(value.visualVerificationMode, VISUAL_VERIFICATION_MODES, base.visualVerificationMode || "off"),
    analysisInstructions: String(value.analysisInstructions || "").trim(),
    implementationInstructions: String(value.implementationInstructions || "").trim(),
    verificationInstructions: String(value.verificationInstructions || "").trim(),
    verificationParticipation: oneOf(value.verificationParticipation, PARTICIPATION_MODES, base.verificationParticipation),
    agentMode: oneOf(value.agentMode, AGENT_MODES, base.agentMode),
    independentStepReview: Boolean(value.independentStepReview) && implementationMode === "steps" && oneOf(value.agentMode, AGENT_MODES, base.agentMode) === "free",
    // Smart Memory exposes only the maximum writable boundary. Read-only is
    // still used internally for non-mutating managed turns, but is not a
    // persisted user mode.
    accessMode: oneOf(value.accessMode, ["workspaceWrite", "fullAccess"], "workspaceWrite"),
    stepCheckProfile,
    routes,
    updatedAt: value.updatedAt || new Date().toISOString()
  };
}

function updateSettings(current, patch = {}) {
  const requestedPreset = patch.preset;
  if (requestedPreset && PRESETS[requestedPreset]) {
    return normalizeSettings({
      ...clonePreset(requestedPreset),
      enabled: patch.enabled === undefined ? current?.enabled : patch.enabled,
      accessMode: patch.accessMode || current?.accessMode,
      applyProjectRulesToSmartMemory: patch.applyProjectRulesToSmartMemory === undefined
        ? Boolean(current?.applyProjectRulesToSmartMemory)
        : Boolean(patch.applyProjectRulesToSmartMemory),
      updatedAt: new Date().toISOString()
    });
  }
  const effectivePatch = {...patch};
  if (Object.prototype.hasOwnProperty.call(patch, "verificationLevel") && !Object.prototype.hasOwnProperty.call(patch, "finalChecks")) {
    effectivePatch.finalChecks = legacyFinalChecks(patch.verificationLevel);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "stepVerificationLevel") && !Object.prototype.hasOwnProperty.call(patch, "stepCheckEnabled")) {
    effectivePatch.stepCheckEnabled = patch.stepVerificationLevel !== "none";
  }
  const behaviorKeys = ["usePlan", "planSource", "planChoicePackageId", "planDecompositionMode", "implementationMode", "verificationLevel", "stepVerificationLevel", "stepCheckEnabled", "stepCheckProfile", "finalChecks", "plannerChecksEnabled", "useVerificationPlan", "finalVerificationMode", "maxCorrectionCycles", "visualVerificationMode", "analysisInstructions", "implementationInstructions", "verificationInstructions", "verificationParticipation", "agentMode", "independentStepReview", "routes"];
  const changedBehavior = behaviorKeys.some(key => Object.prototype.hasOwnProperty.call(patch, key));
  return normalizeSettings({
    ...current,
    ...effectivePatch,
    preset: changedBehavior ? "custom" : (patch.preset || current?.preset),
    routes: {...(current?.routes || {}), ...(effectivePatch.routes || {})},
    updatedAt: new Date().toISOString()
  });
}

function verificationPasses(settings) {
  return normalizeFinalChecks(settings.finalChecks, legacyFinalChecks(settings.verificationLevel), {legacy: settings.schemaVersion === 2}).length;
}

function stepVerificationPasses(settings) {
  return settings.stepCheckEnabled === undefined ? (settings.stepVerificationLevel === "none" ? 0 : 1) : (settings.stepCheckEnabled ? 1 : 0);
}

function finalCheckStages(settings) {
  const ids = normalizeFinalChecks(settings.finalChecks, legacyFinalChecks(settings.verificationLevel), {legacy: settings.schemaVersion === 2});
  return ids.map(id => id.toUpperCase());
}

function visibleSettings(settings) {
  return {
    analysisRoute: settings.usePlan !== false,
    implementationMode: settings.usePlan !== false,
    verificationParticipation: true,
    verificationRoute: verificationPasses(settings) > 0
  };
}

module.exports = {
  PRESET_IDS,
  IMPLEMENTATION_MODES,
  PLAN_DECOMPOSITION_MODES,
  PLAN_SOURCES,
  FINAL_VERIFICATION_MODES,
  VISUAL_VERIFICATION_MODES,
  VERIFICATION_LEVELS,
  FINAL_CHECK_IDS,
  PARTICIPATION_MODES,
  AGENT_MODES,
  ROUTE_IDS,
  ROUTE_PROFILES,
  PRESETS,
  clonePreset,
  normalizeSettings,
  updateSettings,
  verificationPasses,
  stepVerificationPasses,
  finalCheckStages,
  visibleSettings
};
