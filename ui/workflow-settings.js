(() => {
  "use strict";
  const api=window.desktopAPI.workflow,$=id=>document.getElementById(id);
  const locale=window.CanvasAuxiliaryLocale;
  const key=part=>"aux.smartMemorySettings."+part;
  const text=(part,args)=>locale.t(key(part),args);
  const routeIds=["analysisPlan","execution","stepCheckProfile","verification"];
  const behaviorIds=["implementationMode","finalVerificationMode","visualVerificationMode","verificationParticipation","agentMode","accessMode"];
  const checkIds={spec:"finalCheckSpec",safety:"finalCheckSafety",performance:"finalCheckPerformance",functional:"finalCheckFunctional"};
  let profiles={};
  const tierLabels=new Map([["tier:low","tierLow"],["tier:medium","tierMedium"],["tier:high","tierHigh"]]);
  const tierModels=[...tierLabels.keys()].map(id=>({id}));
  const knownEfforts=new Set(["none","minimal","low","medium","high","xhigh","max","ultra"]);
  let draft=null,baseline=null,models=[],commentaryMode="concise",savedCommentaryMode="concise",savedAccessMode="workspaceWrite",hasUnsavedChanges=false,attachedPlan=null;
  let unbindStatus,unbindPlan;
  const clone=value=>JSON.parse(JSON.stringify(value));
  function settingsPatch(){const patch={};for(const [key,value] of Object.entries(draft||{})){if(["schemaVersion","updatedAt"].includes(key))continue;if(key==="routes"){const routes={};for(const [role,profile] of Object.entries(value||{}))if(JSON.stringify(profile)!==JSON.stringify(baseline?.routes?.[role]))routes[role]=profile;if(Object.keys(routes).length)patch.routes=routes;}else if(JSON.stringify(value)!==JSON.stringify(baseline?.[key]))patch[key]=value;}return patch;}
  function setStatus(part,kind="",diagnostic=""){
    const node=$("settingsStatus");
    unbindStatus?.();
    unbindStatus=locale.bind(node,key(part));
    node.className=kind;
    if(diagnostic)node.title=diagnostic;else node.removeAttribute("title");
  }
  function option(value,label,selected=false,labelKey=null){
    const node=document.createElement("option");
    node.value=value;
    node.selected=selected;
    if(labelKey)locale.bind(node,key(labelKey));else node.textContent=label;
    return node;
  }
  function modelById(id){return models.find(item=>item.id===id)||null;}
  function effortValues(modelId){const values=(modelById(modelId)?.supportedReasoningEfforts||[]).map(item=>item.reasoningEffort||item).filter(Boolean);return values.length?values:["low","medium","high","xhigh"];}
  function fillRoute(id){
    const route=id==="stepCheckProfile"?draft.stepCheckProfile:draft.routes[id],model=$(id+"Model"),effort=$(id+"Effort");
    model.replaceChildren(...models.map(item=>option(item.id,item.displayName||item.id,item.id===route.modelId,tierLabels.get(item.id))));
    if(!models.some(item=>item.id===route.modelId))model.prepend(option(route.modelId,route.modelId,true));
    const efforts=effortValues(model.value);
    effort.replaceChildren(...efforts.map(value=>option(value,value,value===route.reasoningEffort,knownEfforts.has(value)?"effort."+value:null)));
    if(!efforts.includes(route.reasoningEffort))effort.prepend(option(route.reasoningEffort,route.reasoningEffort,true));
  }
  function localizePlanProfile(){
    $("attachedPlanProfile").value=attachedPlan?text(attachedPlan.profile==="detailed"?"profileDetailed":"profileStandard"):"—";
  }
  function render(){
    $("preset").value=draft.preset;
    for(const id of behaviorIds)$(id).value=draft[id];
    $("planDecompositionMode").value=draft.planDecompositionMode||"standard";
    $("usePlan").checked=Boolean(draft.usePlan);
    $("planSource").value=draft.planSource||"generated";
    $("planSource").querySelector('option[value="attached"]').disabled=!attachedPlan;
    $("planSourceField").hidden=!draft.usePlan;
    $("planDecompositionField").hidden=!draft.usePlan||draft.planSource!=="generated";
    $("attachedPlanProfileField").hidden=!draft.usePlan||draft.planSource!=="attached"||!attachedPlan;
    localizePlanProfile();
    unbindPlan?.();
    unbindPlan=locale.bind($("attachedPlanStatus"),key(attachedPlan?"planFound":"planMissing"),attachedPlan?{packageId:attachedPlan.packageId}:{});
    $("maxCorrectionCycles").value=String(draft.maxCorrectionCycles||3);
    for(const id of ["analysisInstructions","implementationInstructions","verificationInstructions"])$(id).value=draft[id]||"";
    $("stepCheckEnabled").checked=Boolean(draft.stepCheckEnabled);
    $("plannerChecksEnabled").checked=Boolean(draft.plannerChecksEnabled);
    for(const [check,id] of Object.entries(checkIds))$(id).checked=(draft.finalChecks||[]).includes(check);
    $("commentaryMode").value=commentaryMode;
    $("implementationField").hidden=false;
    $("implementationMode").disabled=!draft.usePlan;
    $("stepCheckEnabled").disabled=!draft.usePlan||draft.implementationMode!=="steps";
    $("plannerChecksEnabled").disabled=!draft.usePlan;
    $("finalVerificationModeField").hidden=!draft.useVerificationPlan;
    $("analysisRoute").hidden=!draft.usePlan;
    $("stepCheckProfileRoute").hidden=!draft.stepCheckEnabled||draft.implementationMode!=="steps";
    for(const id of routeIds)fillRoute(id);
  }
  window.CanvasI18n.subscribe(localizePlanProfile);
  function makeCustom(){draft.preset="custom";$("preset").value="custom";hasUnsavedChanges=true;setStatus("unsaved");}
  $("preset").onchange=()=>{
    const preset=$("preset").value;
    if(profiles[preset])draft={...clone(profiles[preset]),enabled:draft.enabled,accessMode:draft.accessMode,applyProjectRulesToSmartMemory:draft.applyProjectRulesToSmartMemory,preset};
    else draft.preset="custom";
    hasUnsavedChanges=true;setStatus("unsaved");render();
  };
  for(const id of behaviorIds)$(id).onchange=()=>{
    draft[id]=$(id).value;
    if(id==="implementationMode"&&draft.implementationMode!=="steps")draft.stepCheckEnabled=false;
    makeCustom();render();
  };
  $("usePlan").onchange=()=>{draft.usePlan=$("usePlan").checked;if(!draft.usePlan){draft.implementationMode="whole";draft.stepCheckEnabled=false;draft.plannerChecksEnabled=false;draft.useVerificationPlan=false;}makeCustom();render();};
  $("planSource").onchange=()=>{draft.planSource=$("planSource").value;draft.planChoicePackageId=attachedPlan?.packageId||null;makeCustom();render();};
  $("planDecompositionMode").onchange=()=>{draft.planDecompositionMode=$("planDecompositionMode").value;makeCustom();render();};
  $("stepCheckEnabled").onchange=()=>{draft.stepCheckEnabled=$("stepCheckEnabled").checked;makeCustom();render();};
  $("plannerChecksEnabled").onchange=()=>{draft.plannerChecksEnabled=$("plannerChecksEnabled").checked;draft.useVerificationPlan=draft.plannerChecksEnabled;makeCustom();render();};
  $("maxCorrectionCycles").onchange=()=>{draft.maxCorrectionCycles=Math.min(10,Math.max(1,Number($("maxCorrectionCycles").value)||1));makeCustom();render();};
  for(const id of ["analysisInstructions","implementationInstructions","verificationInstructions"])$(id).oninput=()=>{draft[id]=$(id).value;makeCustom();};
  for(const [check,id] of Object.entries(checkIds))if(check!=="functional")$(id).onchange=()=>{const selected=new Set(draft.finalChecks||["functional"]);$(id).checked?selected.add(check):selected.delete(check);selected.add("functional");draft.finalChecks=Object.keys(checkIds).filter(value=>selected.has(value));makeCustom();render();};
  $("commentaryMode").onchange=()=>{commentaryMode=$("commentaryMode").value;hasUnsavedChanges=true;setStatus("unsaved");};
  for(const id of routeIds){
    $(id+"Model").onchange=()=>{const route=id==="stepCheckProfile"?draft.stepCheckProfile:draft.routes[id];route.modelId=$(id+"Model").value;const allowed=effortValues(route.modelId);if(!allowed.includes(route.reasoningEffort))route.reasoningEffort=allowed[0];makeCustom();render();};
    $(id+"Effort").onchange=()=>{const route=id==="stepCheckProfile"?draft.stepCheckProfile:draft.routes[id];route.reasoningEffort=$(id+"Effort").value;makeCustom();};
  }
  async function save(){
    const button=$("saveSettings");button.disabled=true;setStatus("saving");
    try{
      const enablingFullAccess=draft.accessMode==="fullAccess"&&savedAccessMode!=="fullAccess";
      if(enablingFullAccess&&!confirm(text("fullAccessConfirm"))){setStatus("fullAccessDeclined");return;}
      const patch=settingsPatch();
      const workflow=Object.keys(patch).length?await api.updateSettings({...patch,confirmFullAccess:enablingFullAccess}):await api.settings();
      draft=clone(workflow);baseline=clone(workflow);savedAccessMode=workflow.accessMode;
      if(commentaryMode!==savedCommentaryMode){
        await window.desktopAPI.codex.updateSettings({commentaryMode});
        savedCommentaryMode=commentaryMode;
      }
      hasUnsavedChanges=false;setStatus("saved","success");render();setTimeout(()=>window.close(),220);
    }catch(error){setStatus("saveFailed","error",error?.message);}
    finally{button.disabled=false;}
  }
  $("saveSettings").onclick=save;
  $("cancelSettings").onclick=()=>window.close();
  $("closeSettings").onclick=()=>window.close();
  api.subscribe(async()=>{if(document.hasFocus()||hasUnsavedChanges)return;try{draft=clone(await api.settings());baseline=clone(draft);render();}catch(_){}});
  (async()=>{
    try{
      const [settings,loadedProfiles,chat,chatState,activeTask]=await Promise.all([api.settings(),api.profiles(),window.desktopAPI.codex.loadModels(),window.desktopAPI.codex.getChatState(),api.active()]);
      models=[...tierModels,...(chat.modelCatalog?.models||[]).filter(item=>!tierModels.some(tier=>tier.id===item.id))];
      profiles=clone(loadedProfiles||{});draft=clone(settings);baseline=clone(settings);commentaryMode=chat.commentaryMode||"concise";savedCommentaryMode=commentaryMode;const context=chatState?.implementationContext,descriptor=context?.preplanned&&context?.canonicalDocument==="plan/PLAN.json"?{packageId:context.packageId,profile:context.planProfile||null}:activeTask?.implementationPlanDescriptor?.canonicalDocument==="plan/PLAN.json"?activeTask.implementationPlanDescriptor:null;attachedPlan=descriptor?{packageId:descriptor.packageId,profile:descriptor.profile||null}:null;
      if(attachedPlan&&draft.usePlan&&draft.planSource==="attached"&&draft.planChoicePackageId!==attachedPlan.packageId){
        draft.planChoicePackageId=attachedPlan.packageId;hasUnsavedChanges=true;setStatus("planUpdated");
      }else if(!attachedPlan&&draft.usePlan&&draft.planSource==="attached")setStatus("savedPlanUnavailable","error");
      savedAccessMode=settings.accessMode||"workspaceWrite";render();
    }catch(error){setStatus("loadFailed","error",error?.message);$("saveSettings").disabled=true;}
  })();
})();
