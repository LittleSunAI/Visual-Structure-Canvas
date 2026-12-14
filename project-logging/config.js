"use strict";

const LEVELS=Object.freeze({essential:1,normal:2,detailed:3,complete:4});
const CATEGORIES=Object.freeze({errors:"Ошибки",lifecycle:"Жизненный цикл",actions:"Действия",data:"Данные",external:"Внешние операции",performance:"Производительность",security:"Доступ и безопасность",domain:"Предметные события"});
const PRESETS=Object.freeze({errors:{label:"Ошибки",level:"essential",categories:["errors","lifecycle"]},behavior:{label:"Поведение",level:"normal",categories:["errors","lifecycle","actions","data","external"]},performance:{label:"Производительность",level:"detailed",categories:["errors","lifecycle","external","performance"]},full:{label:"Полная диагностика",level:"complete",categories:Object.keys(CATEGORIES)}});
const ROLES=Object.freeze(["loggingAnalyzer","loggingPlanReviewer","loggingVerifier","loggingAdvisor"]);
const {normalizeLimits}=require("./runtime-limits");

function normalizeSettings(input={}){
  const preset=Object.hasOwn(PRESETS,input.preset)?input.preset:"behavior",starter=PRESETS[preset];
  const level=Object.hasOwn(LEVELS,input.level)?input.level:starter.level;
  const categoryMode=input.categoryMode==="all"?"all":"explicit";
  const categories=[...new Set((Array.isArray(input.categories)?input.categories:starter.categories).map(value=>String(value).trim()).filter(Boolean))];
  const excludedCategories=[...new Set((Array.isArray(input.excludedCategories)?input.excludedCategories:[]).map(String).filter(Boolean))];
  const perCategory={};for(const [key,value] of Object.entries(input.perCategory||{}))if(Object.hasOwn(LEVELS,value))perCategory[String(key)]=value;
  const roleProfiles={};for(const role of ROLES){const value=input.roleProfiles?.[role]||{};roleProfiles[role]={model:String(value.model||"gpt-5.6-luna"),reasoningEffort:["low","medium","high","xhigh","max"].includes(value.reasoningEffort)?value.reasoningEffort:"high",instructions:String(value.instructions||"")};}
  return {schemaVersion:1,preset,level,categoryMode,categories,excludedCategories,perCategory,scopeKind:input.scopeKind==="selected"?"selected":"whole-project",includePaths:Array.isArray(input.includePaths)?input.includePaths.map(String):[],reviewBeforeApply:input.reviewBeforeApply===true,reconcileBeforeStart:input.reconcileBeforeStart===true,convertExisting:input.convertExisting===true,conversionIds:Array.isArray(input.conversionIds)?[...new Set(input.conversionIds.map(String))]:[],roleProfiles};
}
function normalizeProfile(input={},installed={}){
  const maxLevel=Object.hasOwn(LEVELS,installed.maxLevel)?installed.maxLevel:"essential";
  const activeLevel=Object.hasOwn(LEVELS,input.activeLevel)?input.activeLevel:maxLevel;
  const categories=Array.isArray(input.categories)?[...new Set(input.categories.map(String))]:[...new Set(installed.categories||[])];
  const perCategory={};for(const [key,value] of Object.entries(input.perCategory||{}))if(Object.hasOwn(LEVELS,value))perCategory[key]=value;
  const maxPerMinute=Math.min(100000,Math.max(1,Math.trunc(Number(input.maxPerMinute)||600)));
  const pointRules={};for(const [key,value] of Object.entries(input.pointRules||{}))if(["all","off","changes","summary"].includes(value))pointRules[key]=value;
  const pointRuleEdits={};for(const [key,value] of Object.entries(input.pointRuleEdits||{}))if(typeof value==="string")pointRuleEdits[key]=value;
  return {schemaVersion:1,enabled:input.enabled!==false,activeLevel,categories,perCategory,maxPerMinute,pointRules,pointRuleEdits,runtimeLimits:normalizeLimits(input.runtimeLimits),updatedAt:new Date().toISOString()};
}
module.exports={LEVELS,CATEGORIES,PRESETS,ROLES,normalizeSettings,normalizeProfile};
