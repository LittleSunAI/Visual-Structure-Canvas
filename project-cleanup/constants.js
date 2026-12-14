"use strict";

const ROLE_KEYS=Object.freeze([
  "cleanupAdvisor","cleanupAnalyzer","cleanupSafetyReviewer","cleanupExecutionSpecifier",
  "cleanupVerificationPlanner","cleanupExecutor","cleanupBatchVerifier","cleanupFinalVerifier","cleanupReconciler"
]);

const CATEGORIES=Object.freeze([
  "code","files","resources","styles","localization","dependencies","configuration",
  "artifacts","test-leftovers","adapters","feature-flags","compatibility","public-contracts","migrations"
]);

const SEARCH_PRESETS=Object.freeze({
  code:{label:"Код",categories:["code","adapters","feature-flags"]},
  interface:{label:"Ресурсы и интерфейс",categories:["resources","styles","localization"]},
  dependencies:{label:"Зависимости и конфигурация",categories:["dependencies","configuration","artifacts"]},
  safe:{label:"Безопасная очистка",categories:["code","files","resources","styles","localization","dependencies","configuration","artifacts","test-leftovers"]},
  full:{label:"Полная очистка",categories:[...CATEGORIES]},
  custom:{label:"Свой набор",categories:[]}
});

const DEFAULT_MODELS=Object.freeze({
  cleanupAdvisor:{model:"gpt-5.6-luna",reasoningEffort:"high"},
  cleanupAnalyzer:{model:"gpt-5.6-luna",reasoningEffort:"high"},
  cleanupSafetyReviewer:{model:"gpt-6-astra",reasoningEffort:"high"},
  cleanupExecutionSpecifier:{model:"gpt-6-astra",reasoningEffort:"high"},
  cleanupVerificationPlanner:{model:"gpt-6-astra",reasoningEffort:"high"},
  cleanupExecutor:{model:"gpt-5.6-luna",reasoningEffort:"high"},
  cleanupBatchVerifier:{model:"gpt-5.6-luna",reasoningEffort:"high"},
  cleanupFinalVerifier:{model:"gpt-5.6-luna",reasoningEffort:"high"},
  cleanupReconciler:{model:"gpt-6-astra",reasoningEffort:"high"}
});

const STATES=new Set(["ANALYZING","REVIEWING","PLANNING","PREPARING_WORKSPACE","EXECUTING","VERIFYING_BATCH","FINAL_VERIFYING","PAUSE_REQUESTED","PAUSED","STOPPING","STOPPED","RECOVERY_REQUIRED","COMPLETED","FAILED"]);
const TERMINAL_STATES=new Set(["STOPPED","COMPLETED","FAILED"]);

function normalizeSettings(input={}){
  const preset=SEARCH_PRESETS[input.searchPreset]?input.searchPreset:"safe";
  const requested=Array.isArray(input.categories)?input.categories.filter(value=>CATEGORIES.includes(value)):[];
  const categories=preset==="custom"?[...new Set(requested)]:[...SEARCH_PRESETS[preset].categories];
  const roleProfiles={};
  for(const role of ROLE_KEYS){const current=input.roleProfiles?.[role]||{};roleProfiles[role]={...DEFAULT_MODELS[role],...current,instructions:String(current.instructions||"")};}
  return {
    schemaVersion:1,searchPreset:preset,categories,
    depth:["fast","normal","deep"].includes(input.depth)?input.depth:"normal",
    policy:["proven","verified","extended"].includes(input.policy)?input.policy:"verified",
    confirmation:["basic","standard","full"].includes(input.confirmation)?input.confirmation:"standard",
    executionStrategy:["automatic","batches","single-safe-pass"].includes(input.executionStrategy)?input.executionStrategy:"automatic",
    autoContinue:input.autoContinue!==false,
    scopeKind:input.scopeKind==="selected"?"selected":"whole-project",
    includePaths:Array.isArray(input.includePaths)?input.includePaths.map(String):[],
    protectedPaths:Array.isArray(input.protectedPaths)?input.protectedPaths.map(String):[],
    roleProfiles
  };
}

module.exports={ROLE_KEYS,CATEGORIES,SEARCH_PRESETS,DEFAULT_MODELS,STATES,TERMINAL_STATES,normalizeSettings};
