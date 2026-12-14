"use strict";

const WORKFLOW_PROFILES=Object.freeze(["fast","balanced","deep","custom"]);
const PLANNING_MODES=Object.freeze(["none","reuseAccepted","generate"]);
const EXECUTION_MODES=Object.freeze(["whole","steps"]);
const VERIFICATION_PLAN_MODES=Object.freeze(["none","reuseAccepted","generate"]);
const CHECK_ORDER=Object.freeze(["SPEC","UI_QUALITY","SAFETY","PERFORMANCE","FUNCTIONAL"]);
const SPECIFICATION_ROLES=Object.freeze(["specAuthor","specAnalyzer","specEditor"]);

const PROCESS_PRESETS=Object.freeze({
  fast:Object.freeze({
    planningMode:"generate",planDetail:"standard",executionMode:"whole",
    finalVerificationEnabled:true,enabledFinalChecks:Object.freeze(["FUNCTIONAL"]),
    finalCheckScope:"whole",finalCheckBehavior:"independent_audit",
    verificationPlanMode:"none",verificationPlanExecutionMode:"whole",
    maxCheckSweeps:1,screenshotMode:"off"
  }),
  balanced:Object.freeze({
    planningMode:"generate",planDetail:"standard",executionMode:"whole",
    finalVerificationEnabled:true,enabledFinalChecks:Object.freeze(["SPEC","SAFETY","FUNCTIONAL"]),
    finalCheckScope:"whole",finalCheckBehavior:"independent_audit",
    verificationPlanMode:"generate",verificationPlanExecutionMode:"whole",
    maxCheckSweeps:3,screenshotMode:"relevant"
  }),
  deep:Object.freeze({
    planningMode:"generate",planDetail:"highGuidance",executionMode:"steps",
    finalVerificationEnabled:true,enabledFinalChecks:Object.freeze(["SPEC","UI_QUALITY","SAFETY","PERFORMANCE","FUNCTIONAL"]),
    finalCheckScope:"items",finalCheckBehavior:"independent_audit",
    verificationPlanMode:"generate",verificationPlanExecutionMode:"items",
    maxCheckSweeps:5,screenshotMode:"required"
  })
});

function clone(value){return JSON.parse(JSON.stringify(value));}
function oneOf(value,values,fallback){return values.includes(value)?value:fallback;}
function bool(value,fallback=false){return typeof value==="boolean"?value:fallback;}
function integer(value,fallback,min=1,max=10){const number=Number(value);return Number.isSafeInteger(number)?Math.max(min,Math.min(max,number)):fallback;}

function canonicalChecks(value,{enabled=true}={}){
  if(!enabled)return [];
  const requested=new Set(Array.isArray(value)?value:[]);requested.add("FUNCTIONAL");
  return CHECK_ORDER.filter(check=>requested.has(check));
}

function derivePlanningMode(value){
  if(PLANNING_MODES.includes(value.planningMode))return value.planningMode;
  if(value.usePlan===false)return "none";
  return value.planSource==="attached"?"reuseAccepted":"generate";
}

function deriveFinalEnabled(value){
  if(typeof value.finalVerificationEnabled==="boolean")return value.finalVerificationEnabled;
  const checks=value.enabledFinalChecks??value.projectCheckPolicy?.enabledChecks;
  return !Array.isArray(checks)||checks.length>0;
}

function normalizeProjectSettings(value={}){
  const check=value.projectCheckPolicy&&typeof value.projectCheckPolicy==="object"?value.projectCheckPolicy:{};
  const sourceProfiles=value.projectRoleProfiles&&typeof value.projectRoleProfiles==="object"?value.projectRoleProfiles:{};
  const advisorProfile=sourceProfiles.advisor||sourceProfiles.thinker||Object.values(sourceProfiles)[0]||null;
  const specificationProfile=sourceProfiles.specAuthor||sourceProfiles.thinker||advisorProfile;
  const projectRoleProfiles={...clone(sourceProfiles),...(advisorProfile?{advisor:clone(advisorProfile)}:{})};
  if(specificationProfile)for(const role of SPECIFICATION_ROLES)if(!projectRoleProfiles[role])projectRoleProfiles[role]=clone(specificationProfile);
  const planningMode=derivePlanningMode(value),usePlan=planningMode!=="none";
  const executionMode=usePlan?oneOf(value.executionMode,EXECUTION_MODES,"whole"):"whole";
  const finalVerificationEnabled=deriveFinalEnabled(value);
  const verificationPlanMode=finalVerificationEnabled
    ? oneOf(value.verificationPlanMode,VERIFICATION_PLAN_MODES,value.verificationPlanEnabled?"generate":"none")
    : "none";
  const enabledFinalChecks=canonicalChecks(value.enabledFinalChecks??check.enabledChecks,{enabled:finalVerificationEnabled});
  const planDetail=oneOf(value.planDetail,["standard","highGuidance"],value.projectPlanDetailProfile==="high_guidance"?"highGuidance":"standard");
  const finalCheckScope=usePlan?oneOf(value.finalCheckScope??check.finalCheckScope,["whole","items"],"whole"):"whole";
  const projectCheckPolicy={
    ...clone(check),
    enabledChecks:[...enabledFinalChecks],
    screenshotMode:oneOf(value.screenshotMode??check.screenshotMode,["off","relevant","required"],"off"),
    promptSelectionRevision:integer(check.promptSelectionRevision,1,1,Number.MAX_SAFE_INTEGER),
    finalCheckScope,
    finalCheckBehavior:oneOf(value.finalCheckBehavior??check.finalCheckBehavior,["independent_audit","check_and_fix"],"independent_audit"),
    maxCheckSweeps:integer(value.maxCheckSweeps??check.maxCheckSweeps,3),
    ...(String(value.screenshotInstructions??check.screenshotInstructions??"").trim()?{screenshotInstructions:String(value.screenshotInstructions??check.screenshotInstructions).trim()}:{})
  };
  const normalized={
    ...clone(value),
    projectRoleProfiles,
    workflowProfile:oneOf(value.workflowProfile,WORKFLOW_PROFILES,"custom"),
    planningMode,
    planDetail,
    executionMode,
    checkAfterEachStep:bool(value.checkAfterEachStep,value.schemaVersion==="RunPolicySnapshot.v1"?bool(value.localStepCheck,true):true),
    localStepCheck:executionMode==="steps"&&bool(value.checkAfterEachStep,value.schemaVersion==="RunPolicySnapshot.v1"?bool(value.localStepCheck,true):true),
    finalVerificationEnabled,
    enabledFinalChecks:[...enabledFinalChecks],
    finalCheckScope,
    finalCheckBehavior:projectCheckPolicy.finalCheckBehavior,
    verificationPlanMode,
    verificationPlanExecutionMode:oneOf(value.verificationPlanExecutionMode,["whole","items"],"whole"),
    maxCheckSweeps:projectCheckPolicy.maxCheckSweeps,
    screenshotMode:projectCheckPolicy.screenshotMode,
    screenshotInstructions:String(value.screenshotInstructions??check.screenshotInstructions??"").trim(),
    verificationParticipation:oneOf(value.verificationParticipation,["ai","userAndAi"],value.verificationParticipation==="user_ai"?"userAndAi":"ai"),
    preparationInstructions:String(value.preparationInstructions??value.analysisInstructions??"").trim(),
    executionInstructions:String(value.executionInstructions??value.implementationInstructions??"").trim(),
    verificationInstructions:String(value.verificationInstructions??"").trim(),
    helperAgents:oneOf(value.helperAgents,["forbidden","allowed"],value.agentMode==="free"?"allowed":"forbidden"),
    accessMode:oneOf(value.accessMode,["projectWrite","fullComputer"],value.accessMode==="fullAccess"?"fullComputer":"projectWrite"),
    applyProjectRules:bool(value.applyProjectRules,bool(value.applyProjectRulesToSmartMemory,false)),
    specConsistencyEnabled:bool(value.specConsistencyEnabled,false),
    specRoleInstructions:Object.fromEntries(["specAuthor","specAnalyzer","specEditor","specCheck","specSetCheck"].map(role=>[role,String(value.specRoleInstructions?.[role]||"").trim()])),
    usePlan,
    projectPlanDetailProfile:planDetail==="highGuidance"?"high_guidance":"standard",
    stepCheckEnabled:executionMode==="steps"&&bool(value.checkAfterEachStep,value.schemaVersion==="RunPolicySnapshot.v1"?bool(value.localStepCheck,true):true),
    verificationPlanEnabled:finalVerificationEnabled&&verificationPlanMode!=="none",
    projectCheckPolicy
  };
  if(!normalized.finalVerificationEnabled){
    normalized.enabledFinalChecks=[];
    normalized.projectCheckPolicy.enabledChecks=[];
    normalized.verificationPlanMode="none";
    normalized.verificationPlanEnabled=false;
  }
  return normalized;
}

function processPolicy(value={}){
  const settings=normalizeProjectSettings(value);
  return Object.fromEntries([
    "planningMode","planDetail","executionMode","checkAfterEachStep","finalVerificationEnabled",
    "enabledFinalChecks","finalCheckScope","finalCheckBehavior",
    "verificationPlanMode","verificationPlanExecutionMode","maxCheckSweeps","screenshotMode",
    "specConsistencyEnabled"
  ].map(key=>[key,clone(settings[key])]));
}

function applyWorkflowProfile(value,profile){
  if(profile==="custom"){
    const custom=value.savedCustomPolicy&&typeof value.savedCustomPolicy==="object"?value.savedCustomPolicy:processPolicy(value);
    return normalizeProjectSettings({...value,...clone(custom),workflowProfile:"custom"});
  }
  if(!PROCESS_PRESETS[profile])throw Object.assign(new Error(`Unknown workflow profile ${profile}.`),{code:"PROJECT_SETTINGS_INVALID"});
  return normalizeProjectSettings({...value,savedCustomPolicy:clone(value.savedCustomPolicy||processPolicy(value)),...clone(PROCESS_PRESETS[profile]),workflowProfile:profile});
}

function updateUnifiedSettings(current,patch={}){
  const base=normalizeProjectSettings(current),requestedProfile=patch.workflowProfile;
  if(requestedProfile&&requestedProfile!=="custom"&&requestedProfile!==base.workflowProfile)return applyWorkflowProfile({...base,...patch,savedCustomPolicy:clone(base.savedCustomPolicy||processPolicy(base))},requestedProfile);
  // Restore the saved custom policy,then apply explicit edits from this same command.
  if(requestedProfile==="custom"&&base.workflowProfile!=="custom")return updateUnifiedSettings(applyWorkflowProfile(base,"custom"),patch);
  const effectivePatch=clone(patch);if(requestedProfile===base.workflowProfile)delete effectivePatch.workflowProfile;
  const merged=normalizeProjectSettings({...base,...effectivePatch}),changed=JSON.stringify(processPolicy(base))!==JSON.stringify(processPolicy(merged));
  if(!changed)return {...merged,workflowProfile:base.workflowProfile,savedCustomPolicy:clone(base.savedCustomPolicy||processPolicy(base))};
  return {...merged,workflowProfile:"custom",savedCustomPolicy:processPolicy(merged)};
}

const RUN_OVERRIDE_ENUMS={workflowProfile:WORKFLOW_PROFILES,planningMode:PLANNING_MODES,planDetail:["standard","highGuidance"],executionMode:EXECUTION_MODES,finalCheckScope:["whole","items"],finalCheckBehavior:["independent_audit","check_and_fix"],verificationPlanMode:VERIFICATION_PLAN_MODES,verificationPlanExecutionMode:["whole","items"],screenshotMode:["off","relevant","required"],verificationParticipation:["ai","userAndAi"],projectAutonomyMode:["USER_LEADS","COLLABORATIVE","AI_LEADS","AUTONOMOUS"],helperAgents:["forbidden","allowed"],accessMode:["projectWrite","fullComputer"]};
const RUN_OVERRIDE_BOOLEANS=new Set(["checkAfterEachStep","specConsistencyEnabled","finalVerificationEnabled","applyProjectRules"]);
const RUN_OVERRIDE_TEXT=new Set(["preparationInstructions","executionInstructions","verificationInstructions","screenshotInstructions"]);
function validateRunPolicyOverride(value){
  if(value==null)return null;
  if(typeof value!=="object"||Array.isArray(value))throw Object.assign(new Error("Run settings override must be an object."),{code:"RUN_POLICY_OVERRIDE_INVALID"});
  const next={};
  for(const [key,entry] of Object.entries(value)){
    if(RUN_OVERRIDE_ENUMS[key]){if(!RUN_OVERRIDE_ENUMS[key].includes(entry))throw Object.assign(new Error(`Invalid run setting ${key}.`),{code:"RUN_POLICY_OVERRIDE_INVALID"});next[key]=entry;}
    else if(RUN_OVERRIDE_BOOLEANS.has(key)){if(typeof entry!=="boolean")throw Object.assign(new Error(`Invalid run setting ${key}.`),{code:"RUN_POLICY_OVERRIDE_INVALID"});next[key]=entry;}
    else if(RUN_OVERRIDE_TEXT.has(key)){if(typeof entry!=="string"||entry.length>6000)throw Object.assign(new Error(`Invalid run instruction ${key}.`),{code:"RUN_POLICY_OVERRIDE_INVALID"});next[key]=entry;}
    else if(key==="maxCheckSweeps"){if(!Number.isSafeInteger(entry)||entry<1||entry>10)throw Object.assign(new Error("maxCheckSweeps must be 1–10."),{code:"RUN_POLICY_OVERRIDE_INVALID"});next[key]=entry;}
    else if(key==="enabledFinalChecks"){if(!Array.isArray(entry)||new Set(entry).size!==entry.length||entry.some(check=>!CHECK_ORDER.includes(check)))throw Object.assign(new Error("Invalid final checks for this run."),{code:"RUN_POLICY_OVERRIDE_INVALID"});next[key]=[...entry];}
    else throw Object.assign(new Error(`Unknown run setting ${key}.`),{code:"RUN_POLICY_OVERRIDE_INVALID"});
  }
  return next;
}
function runSettingsSnapshot(project,route="PROJECT",override=null){
  const patch=validateRunPolicyOverride(override),base=patch?.workflowProfile?applyWorkflowProfile(project,patch.workflowProfile):project,value=normalizeProjectSettings(patch?{...base,...patch,projectAutonomyModeRevision:patch.projectAutonomyMode&&patch.projectAutonomyMode!==project.projectAutonomyMode?(project.projectAutonomyModeRevision||1)+1:project.projectAutonomyModeRevision}:base),direct=route==="DIRECT";
  const planned=!direct&&value.usePlan;
  const finalVerificationEnabled=value.finalVerificationEnabled;
  return {
    schemaVersion:"RunPolicySnapshot.v1",
    planningMode:direct?"none":value.planningMode,
    planDetail:value.planDetail,
    executionMode:direct?"whole":value.executionMode,
    localStepCheck:direct?false:value.localStepCheck,
    finalVerificationEnabled,
    enabledFinalChecks:[...value.enabledFinalChecks],
    finalCheckScope:direct?"whole":value.finalCheckScope,
    finalCheckBehavior:value.finalCheckBehavior,
    verificationPlanMode:direct||!finalVerificationEnabled?"none":value.verificationPlanMode,
    verificationPlanExecutionMode:value.verificationPlanExecutionMode,
    maxCheckSweeps:value.maxCheckSweeps,
    screenshotMode:value.screenshotMode,
    screenshotInstructions:value.screenshotInstructions,
    verificationParticipation:value.verificationParticipation,
    preparationInstructions:value.preparationInstructions,
    executionInstructions:value.executionInstructions,
    verificationInstructions:value.verificationInstructions,
    helperAgents:value.helperAgents,
    accessMode:value.accessMode,
    applyProjectRules:value.applyProjectRules,
    ...(planned?{
      specificationWorkflowVersion:1,
      specConsistencyEnabled:value.executionMode==="steps"&&value.specConsistencyEnabled,
      specRoleInstructions:clone(value.specRoleInstructions)
    }:{}),
    usePlan:direct?false:value.usePlan,
    stepCheckEnabled:direct?false:value.localStepCheck,
    projectPlanDetailProfile:value.projectPlanDetailProfile,
    verificationPlanEnabled:direct||!finalVerificationEnabled?false:value.verificationPlanEnabled,
    enabledChecks:[...value.enabledFinalChecks],
    projectRoleProfiles:clone(value.projectRoleProfiles),
    promptSelectionRevision:value.projectCheckPolicy.promptSelectionRevision,
    projectAutonomyMode:value.projectAutonomyMode||"COLLABORATIVE",
    projectAutonomyModeRevision:value.projectAutonomyModeRevision||1
  };
}

// Read-only conversation channels attached to a run use the same immutable
// settings as that run, while retaining the project's physical identity.
function projectSettingsForRecordedRun(project,snapshot){
  if(!snapshot||!Number.isSafeInteger(snapshot.promptSelectionRevision)||snapshot.promptSelectionRevision<1||!snapshot.projectRoleProfiles)throw Object.assign(new Error("Recorded run settings are unavailable."),{code:"PROJECT_RUN_SETTINGS_UNAVAILABLE"});
  const {schemaVersion,...settings}=clone(snapshot);
  return normalizeProjectSettings({...project,...settings,projectCheckPolicy:{...project.projectCheckPolicy,promptSelectionRevision:snapshot.promptSelectionRevision,enabledChecks:snapshot.enabledFinalChecks??snapshot.enabledChecks,screenshotMode:snapshot.screenshotMode??project.projectCheckPolicy?.screenshotMode}});
}

module.exports={
  WORKFLOW_PROFILES,PLANNING_MODES,EXECUTION_MODES,VERIFICATION_PLAN_MODES,CHECK_ORDER,SPECIFICATION_ROLES,
  PROCESS_PRESETS,canonicalChecks,normalizeProjectSettings,processPolicy,
  applyWorkflowProfile,updateUnifiedSettings,runSettingsSnapshot,validateRunPolicyOverride,projectSettingsForRecordedRun
};
