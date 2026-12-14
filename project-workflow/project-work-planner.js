"use strict";

const crypto=require("crypto");
const {canonicalChecks}=require("./unified-project-settings");
const FINAL_ROLE=Object.freeze({SPEC:"finalSpec",FUNCTIONAL:"finalFunctional",UI_QUALITY:"finalUiQuality",SAFETY:"finalSafety",PERFORMANCE:"finalPerformance"});
function planError(message){const error=new Error(message);error.code="PROJECT_WORK_PLANNER_INVALID";return error;}
function workId(runId,stage,purpose,round){return `work-${crypto.createHash("sha256").update(`${runId}\n${stage}\n${purpose}\n${round}`,"utf8").digest("hex").slice(0,40)}`;}
function currentWork(state){return Object.values(state.workItems).filter(item=>!["DONE","CANCELLED"].includes(item.state));}
function isVerificationPlanTarget(targetRef){return /#verification-plan$/u.test(targetRef||"");}
function isTechAuthor(item){return item.kind==="THINK"&&item.role==="thinker"&&!isVerificationPlanTarget(item.targetRef)&&(String(item.contextKey||"").includes(":TECH:")||String(item.contextKey||"").includes(":final-revise:"));}
function latestItem(items,predicate){return items.filter(predicate).sort((left,right)=>String(left.createdAt||"").localeCompare(String(right.createdAt||""))||String(left.workItemId||"").localeCompare(String(right.workItemId||""))).at(-1)||null;}
function checkerFor(items,author){return author?items.find(item=>item.kind==="CHECK"&&item.role==="documentChecker"&&item.state==="DONE"&&item.targetRef===author.targetRef&&item.dependsOn?.includes(author.workItemId)):null;}
function finalVerificationEnabled(state){return state.settingsSnapshot.finalVerificationEnabled??state.settingsSnapshot.enabledChecks.length>0;}
function acceptedFinalChecks(state){if(!finalVerificationEnabled(state))return false;const accepted=state.settingsSnapshot.finalCheckBehavior==="check_and_fix"?"CLEAN":"PASS";if(!state.candidateRef)return false;const values=state.settingsSnapshot.enabledChecks.map(check=>state.finalChecks[check]);return values.length>0&&values.every(check=>check&&check.status===accepted&&check.candidateRevision===state.candidateRef.revision)&&new Set(values.map(check=>check.sweep)).size===1;}
function pin(state,{candidate=false}={}){return {transferRevision:state.transferRevision,documentRevision:state.transferRevision,baselineRevision:state.baselineRef.revision,...(state.executionBasis?{basisRevision:state.executionBasis.basisRevision}:{}),...(candidate&&state.candidateRef?{candidateRevision:state.candidateRef.revision}:{})};}
function definition(state,{id,kind,role,targetRef,objective,expectedOutcome,dependsOn=[],mutating=false,candidate=false,contextKey=null,specificationContext=null,resourceKeys=null}){return {kind,role,targetRef,objective,expectedOutcome,dependsOn,resourceKeys:resourceKeys|| (mutating?[`project:${state.projectId}:product`]:[]),mutating,contextKey:contextKey||`${state.runId}:${state.stage}:${id}`,pinned:pin(state,{candidate}),grantRef:["thinker","specAuthor","specEditor"].includes(role)?"project-grants/thinker.documents-write.v1":`project-grants/${role}.${mutating?"write":"read"}.v1`,...(specificationContext?{specificationContext}: {})};}
function checkerObjective(state,targetRef){
  if(state.stage==="SOURCE_IDEA_CHECK")return `Независимо проверить, достаточно ли совокупности immutable исходного замысла ${targetRef} и текущего задания для подготовки первого TECH. Не требовать переписывать исторический source и не считать пустой необязательный раздел дефектом, если недостающий смысл однозначно задан текущим заданием. Вернуть pass, когда по совокупности материалов понятны результат и границы работы; revise — только при реальной содержательной неоднозначности.`;
  return `Независимо проверить документ ${targetRef}.`;
}
async function verificationPlanValue(runtime,state){const revision=await runtime.readDocumentReference(state.documentRefs.verificationPlan);return JSON.parse(revision.artifact.serialized);}
async function planExecutionUnits(runtime,state){
  const revision=await runtime.readDocumentReference(state.documentRefs.planManifest),packageValue=JSON.parse(revision.artifact.serialized),documents=packageValue.documents||[],manifestDocument=documents.find(item=>item.kind==="PLAN_MANIFEST"),groupDocuments=documents.filter(item=>item.kind==="PLAN_GROUP");
  if(!manifestDocument||!groupDocuments.length)throw planError("Accepted PLAN package is incomplete.");
  const manifest=JSON.parse(manifestDocument.serialized);
  if(state.settingsSnapshot.executionMode!=="steps")return [{unitId:"whole",assignment:JSON.stringify({mode:"whole",orderedStepIds:manifest.orderedStepIds||[]})}];
  const planRoot=String(manifestDocument.relativePath||"").replace(/PLAN_MANIFEST\.json$/u,"")||"thinker/plan/",groups=new Map(groupDocuments.map(item=>[String(item.relativePath||"").startsWith(planRoot)?String(item.relativePath).slice(planRoot.length):String(item.relativePath).replace(/^thinker\/plan\//u,""),JSON.parse(item.serialized)])),values=[];
  for(const manifestGroup of manifest.groups){const group=groups.get(manifestGroup.path);if(!group||group.steps.length!==manifestGroup.stepIds.length)throw planError(`Accepted PLAN group ${manifestGroup.path} does not match its manifest.`);for(let index=0;index<group.steps.length;index+=1){const step=group.steps[index],stepId=manifestGroup.stepIds[index];values.push({unitId:stepId,assignment:JSON.stringify({group:{groupId:manifestGroup.groupId,title:group.title,purpose:group.purpose,protect:group.protect},step:{stepId,...step}})});}}
  if(!values.length)throw planError("Accepted PLAN contains no executable steps.");return values;
}
function verificationPlanPartition(plan){const checks=Array.isArray(plan?.checks)?plan.checks:[];return {automatic:checks.map((check,index)=>({check,index})).filter(item=>item.check.userAcceptanceRequired!==true),manual:checks.map((check,index)=>({check,index})).filter(item=>item.check.userAcceptanceRequired===true)};}
function completionResult(state,at,eventIds=[],{finalCheckRefs=null,executionEvidenceRefs=[],verificationPlanRefs=[]}={}){const finals=finalCheckRefs||state.settingsSnapshot.enabledChecks.map(check=>state.finalChecks[check]?.evidenceRef).filter(Boolean),execution=[...new Set(executionEvidenceRefs)],verification=[...new Set(verificationPlanRefs)],changeSummaryRef=execution.at(-1)||finals.at(-1),semantic={projectId:state.projectId,runId:state.runId,transferRevision:state.transferRevision,basisRevision:state.executionBasis.basisRevision,baselineRevision:state.baselineRef.revision,candidateRevision:state.candidateRef.revision,finalCheckRefs:finals,...(execution.length?{executionEvidenceRefs:execution}:{}),...(verification.length?{verificationPlanRefs:verification}:{})};return {...(state.schemaVersion==="ProjectRunState.v2"?{schemaVersion:"CompleteResult.v2"}:{}),completedAt:at,transferRevision:state.transferRevision,basisRevision:state.executionBasis.basisRevision,baselineRevision:state.baselineRef.revision,candidateRevision:state.candidateRef.revision,finalCheckRefs:finals,...(execution.length?{executionEvidenceRefs:execution}:{}),...(verification.length?{verificationPlanRefs:verification}:{}),changeSummaryRef,knownLimitations:[],significantEventIds:eventIds,resultHash:`sha256:${crypto.createHash("sha256").update(JSON.stringify(semantic),"utf8").digest("hex")}`};}

class ProjectWorkPlanner{
  constructor({store,planTargetProvider=null,documentAcceptor=null,now=()=>new Date().toISOString()}={}){if(!store||typeof store.readRunEvents!=="function")throw planError("ProjectWorkPlanner requires ProjectWorkflowStore.");if(planTargetProvider!==null&&typeof planTargetProvider!=="function")throw planError("planTargetProvider must be a function.");this.store=store;this.planTargetProvider=planTargetProvider;this.documentAcceptor=documentAcceptor;this.now=now;}
  async reconcile(runtime,inputState){
    let state=inputState;if(state.status!=="RUNNING"||state.admissionClosed)return state;
    if(state.stage==="EXECUTION"&&state.route==="PROJECT"&&state.settingsSnapshot.usePlan&&state.settingsSnapshot.specificationWorkflowVersion===1&&(!state.specificationSet||state.specificationSet.phase==="STALE")){
      const units=await planExecutionUnits(runtime,state),preparationFingerprint=state.candidateRef?.fingerprint||state.baselineRef.fingerprint;
      const initialized=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"INIT_SPEC_SET",specificationSet:{epoch:(state.specificationSet?.epoch||0)+1,basisRevision:state.executionBasis.basisRevision,techRef:state.documentRefs.techManifest,planRef:state.documentRefs.planManifest,preparationFingerprint,phase:"BUILDING",units:Object.fromEntries(units.map(unit=>[unit.unitId,{unitId:unit.unitId}]))}}});state=initialized.state;
    }
    const active=currentWork(state);
    if(active.length){
      if(["SOURCE_IDEA_CHECK","TECH","PLAN"].includes(state.stage)){const author=active.find(item=>item.kind==="THINK"&&item.role==="thinker"),checker=active.find(item=>item.kind==="CHECK"&&item.role==="documentChecker"&&item.targetRef===author?.targetRef);if(author&&!checker){const planned={id:workId(state.runId,state.stage,`checker:${author.targetRef}`,Object.keys(state.workItems).length+1),kind:"CHECK",role:"documentChecker",targetRef:author.targetRef,objective:checkerObjective(state,author.targetRef),expectedOutcome:"Проверка возвращает pass либо точные замечания."};const reduced=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"QUEUE_WORK",work:definition(state,{...planned,dependsOn:[author.workItemId]})}});state=reduced.state;}}
      return state;
    }
    // A checked final-audit TECH revision (and, when enabled, its refreshed
    // verification plan) may have been committed just before document
    // activation failed. Finish that durable boundary on resume. Accepted
    // input packages are only immutable as inputs; a later checked correction
    // must be activated as a new revision instead of falling back to the old
    // accepted TECH/PLAN pair.
    if(state.stage==="TECH"&&state.acceptedInputSet?.hasTech&&this.documentAcceptor){
      const items=Object.values(state.workItems),author=latestItem(items,item=>isTechAuthor(item)&&String(item.contextKey||"").includes(":final-revise:")),techChecker=checkerFor(items,author);
      let activationItem=techChecker;
      if(techChecker&&state.settingsSnapshot.verificationPlanEnabled){
        const verificationAuthor=latestItem(items,item=>item.kind==="THINK"&&item.role==="thinker"&&isVerificationPlanTarget(item.targetRef)&&String(item.createdAt||"")>=String(techChecker.createdAt||""));
        activationItem=checkerFor(items,verificationAuthor);
      }
      if(activationItem){const activated=await this.documentAcceptor.accept({runtime,state,item:activationItem});return this.reconcile(runtime,activated);}
    }
    if(state.stage==="VERIFICATION_PLAN_CHECKS"&&state.settingsSnapshot.verificationParticipation==="userAndAi"&&!state.userAcceptance){
      const plan=await verificationPlanValue(runtime,state),parts=verificationPlanPartition(plan);
      if(parts.manual.length){const acceptanceItems=parts.manual.map(({check,index})=>({acceptanceId:`acceptance-${index+1}`,checkNumber:index+1,action:String(check.procedure),expected:String(check.expectedResult)})),registered=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"REGISTER_USER_ACCEPTANCE",acceptanceItems,defer:parts.automatic.length>0}});state=registered.state;if(state.status!=="RUNNING")return state;}
    }
    if(state.stage==="FINAL_CHECKS"&&acceptedFinalChecks(state))return this.#complete(runtime,state);
    if(state.stage==="EXECUTION"&&!finalVerificationEnabled(state)&&Object.values(state.workItems).some(item=>item.kind==="EXECUTE"&&item.state==="DONE"))return this.#complete(runtime,state);
    const definitions=await this.#definitions(state,runtime),ids=[];
    for(const planned of definitions){const dependsOn=(planned.dependsOn||[]).map(index=>typeof index==="number"?ids[index]:index).filter(Boolean),reduced=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"QUEUE_WORK",work:definition(state,{...planned,dependsOn})}});state=reduced.state;ids.push(reduced.workItemId);}
    return state;
  }
  async #definitions(state,runtime){
    const round=Object.keys(state.workItems).length+1;
    if(state.stage==="PLAN")return this.#planDefinitions(state,round);
    if(state.stage==="SOURCE_IDEA_CHECK"){
      const checked=Object.values(state.workItems).some(item=>item.kind==="CHECK"&&item.role==="documentChecker"&&item.state==="DONE"&&item.targetRef===state.documentRefs.sourceIdea);
      return checked?[]:this.#pair(state,round,"source",state.documentRefs.sourceIdea,"Проверить исходную идею на достаточность для первого TECH.");
    }
    if(state.stage==="TECH"){
      const items=Object.values(state.workItems);
      const correctionAuthor=latestItem(items,item=>isTechAuthor(item)&&String(item.contextKey||"").includes(":final-revise:"));
      if(state.acceptedInputSet?.hasTech&&state.documentRefs.techManifest&&!correctionAuthor){
        if(state.settingsSnapshot.verificationPlanMode!=="generate")throw planError("An accepted TECH run reached TECH without a missing generated VERIFICATION_PLAN.");
        const verificationChecked=items.some(item=>item.kind==="CHECK"&&item.role==="documentChecker"&&item.state==="DONE"&&isVerificationPlanTarget(item.targetRef));
        if(verificationChecked)return [];
        const targetRef=`${state.documentRefs.techManifest}#verification-plan`;
        return this.#pair(state,round,"verification-plan",targetRef,"Создать отдельный VERIFICATION_PLAN.json по принятому immutable TECH без его переписывания.");
      }
      const author=latestItem(items,isTechAuthor);
      if(!author)return this.#pair(state,round,"tech",`${state.documentRefs.taskSnapshot}#tech`,"Создать самодостаточный TECH и TECH_MANIFEST.");
      const techChecker=checkerFor(items,author);
      if(!techChecker)return [];
      if(state.settingsSnapshot.verificationPlanEnabled){
        const verificationChecked=items.some(item=>item.kind==="CHECK"&&item.role==="documentChecker"&&item.state==="DONE"&&isVerificationPlanTarget(item.targetRef)&&item.dependsOn?.some(ownerId=>{const owner=state.workItems[ownerId];return owner?.kind==="THINK"&&owner.role==="thinker"&&isVerificationPlanTarget(owner.targetRef)&&String(owner.createdAt||"")>=String(techChecker.createdAt||"");}));
        if(!verificationChecked){const targetRef=`${state.documentRefs.taskSnapshot}#verification-plan`;return this.#pair(state,round,"verification-plan",targetRef,"Создать отдельный VERIFICATION_PLAN.json по принятому TECH.");}
      }
      return [];
    }
    if(state.stage==="EXECUTION"){
      if(state.settingsSnapshot.specificationWorkflowVersion===1&&state.route==="PROJECT"&&state.settingsSnapshot.usePlan){
        const set=state.specificationSet;if(!set||set.phase==="STALE")return [];
        const units=await planExecutionUnits(runtime,state),items=Object.values(state.workItems);
        if(set.phase!=="READY"){
          const pending=units.find(unit=>!set.units[unit.unitId]?.acceptedRef);
          if(pending){
            const previousAuthor=latestItem(items,item=>item.specificationContext?.epoch===set.epoch&&item.specificationContext?.unitId===pending.unitId&&item.specificationContext?.purpose==="AUTHOR");
            const previousCheck=previousAuthor&&items.find(item=>item.specificationContext?.epoch===set.epoch&&item.specificationContext?.unitId===pending.unitId&&item.specificationContext?.purpose==="CHECK"&&item.dependsOn?.includes(previousAuthor.workItemId));
            if(previousCheck?.state==="DONE"&&set.units[pending.unitId].draftRef){const repaired=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"BIND_SPEC_ARTIFACT",purpose:"accepted",unitId:pending.unitId,artifactRef:set.units[pending.unitId].draftRef}});return this.#definitions(repaired.state,runtime);}
            if(previousAuthor&&!previousCheck)return [{id:workId(state.runId,state.stage,`spec-check-${pending.unitId}`,round),kind:"CHECK",role:"documentChecker",targetRef:`${state.documentRefs.planManifest}#spec=${pending.unitId}`,objective:`Проверить исполнимую спецификацию для ${pending.unitId} против PLAN, TECH и актуального кода.`,expectedOutcome:"Спецификация достаточна для буквального исполнения без нового проектирования.",dependsOn:[previousAuthor.workItemId],specificationContext:{epoch:set.epoch,purpose:"CHECK",unitId:pending.unitId,inputRefs:[set.techRef,set.planRef,...(set.units[pending.unitId].draftRef?[set.units[pending.unitId].draftRef]:[])]},resourceKeys:[`project:${state.projectId}:product`] }];
            if(!previousAuthor){const unitIndex=units.findIndex(unit=>unit.unitId===pending.unitId),dependencyRefs=units.slice(0,unitIndex).map(unit=>set.units[unit.unitId]?.acceptedRef).filter(Boolean);return [{id:workId(state.runId,state.stage,`spec-author-${pending.unitId}`,round),kind:"THINK",role:"specAuthor",targetRef:`${state.documentRefs.planManifest}#spec=${pending.unitId}`,objective:pending.assignment,expectedOutcome:"Создана краткая исполнимая Markdown-спецификация текущей единицы плана.",specificationContext:{epoch:set.epoch,purpose:"AUTHOR",unitId:pending.unitId,inputRefs:[set.techRef,set.planRef,...dependencyRefs]},resourceKeys:[`project:${state.projectId}:product`]}];}
            return [];
          }
          if(state.settingsSnapshot.specConsistencyEnabled&&units.length>1){
            if(!set.analysisRef)return [{id:workId(state.runId,state.stage,"spec-analysis",round),kind:"THINK",role:"specAnalyzer",targetRef:`${state.documentRefs.planManifest}#spec-consistency`,objective:"Найти только реальные пересечения, противоречия и несовместимые допущения между принятыми спецификациями.",expectedOutcome:"Создан компактный JSON findings без переписывания спецификаций.",specificationContext:{epoch:set.epoch,purpose:"ANALYZE",inputRefs:Object.values(set.units).map(unit=>unit.acceptedRef)},resourceKeys:[`project:${state.projectId}:product`]}];
            const analysis=JSON.parse((await runtime.readDocumentReference(set.analysisRef)).artifact.serialized);if(!Array.isArray(analysis.findings))throw planError("Accepted specification analysis has no findings array.");if(!analysis.findings.length){const accepted=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"ACCEPT_SPEC_SET"}});return this.#definitions(accepted.state,runtime);}
            const analyzer=latestItem(items,item=>item.specificationContext?.epoch===set.epoch&&item.specificationContext?.purpose==="ANALYZE"),editor=latestItem(items,item=>item.specificationContext?.epoch===set.epoch&&item.specificationContext?.purpose==="EDIT");
            if(!editor)return [{id:workId(state.runId,state.stage,"spec-editor",round),kind:"THINK",role:"specEditor",targetRef:`${state.documentRefs.planManifest}#spec-edit`,objective:"Применить только подтверждённые findings анализа к затронутым спецификациям, не переписывая неизменённые документы.",expectedOutcome:"Создан SPECIFICATIONS.json с полными Markdown-текстами только изменяемых спецификаций.",dependsOn:analyzer?[analyzer.workItemId]:[],specificationContext:{epoch:set.epoch,purpose:"EDIT",inputRefs:[set.analysisRef,...Object.values(set.units).map(unit=>unit.acceptedRef)]},resourceKeys:[`project:${state.projectId}:product`]}];
            const setCheck=items.find(item=>item.specificationContext?.epoch===set.epoch&&item.specificationContext?.purpose==="SET_CHECK");
            if(!setCheck)return [{id:workId(state.runId,state.stage,"spec-set-check",round),kind:"CHECK",role:"documentChecker",targetRef:`${state.documentRefs.planManifest}#spec-set`,objective:"Независимо проверить согласованность полного набора спецификаций с учётом findings анализа.",expectedOutcome:"Набор спецификаций не конфликтует и готов к исполнению.",dependsOn:[editor.workItemId],specificationContext:{epoch:set.epoch,purpose:"SET_CHECK",inputRefs:[set.analysisRef,...Object.values(set.units).map(unit=>unit.draftRef||unit.acceptedRef)]},resourceKeys:[`project:${state.projectId}:product`]}];
            if(setCheck.state==="DONE"){const accepted=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"ACCEPT_SPEC_SET"}});return this.#definitions(accepted.state,runtime);}
            return [];
          }
          const accepted=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"ACCEPT_SPEC_SET"}});return this.#definitions(accepted.state,runtime);
        }
      }
      const targetRef=state.documentRefs.planManifest||state.documentRefs.techManifest||state.documentRefs.directOrder;
      if(state.route==="PROJECT"&&state.settingsSnapshot.usePlan&&state.settingsSnapshot.executionMode==="steps"){
        const units=await planExecutionUnits(runtime,state),values=[];let predecessor=null;
        for(const unit of units){const stepId=unit.unitId,assignment=unit.assignment,authorIndex=values.length,specRef=state.specificationSet?.units[stepId]?.acceptedRef;values.push({id:workId(state.runId,state.stage,`executor-${stepId}`,round),kind:"EXECUTE",role:"executor",targetRef:`${targetRef}#step=${stepId}`,objective:assignment,expectedOutcome:JSON.parse(assignment).step.title,dependsOn:predecessor===null?[]:[predecessor],mutating:true,...(specRef?{specificationContext:{epoch:state.specificationSet.epoch,purpose:"EXECUTE",unitId:stepId,inputRefs:[specRef]}}:{})});if(state.settingsSnapshot.stepCheckEnabled){values.push({id:workId(state.runId,state.stage,`step-check-${stepId}`,round),kind:"CHECK",role:"stepVerifier",targetRef:`${targetRef}#step=${stepId}`,objective:assignment,expectedOutcome:`Шаг ${stepId} выполнен в scope.`,dependsOn:[authorIndex],...(specRef?{specificationContext:{epoch:state.specificationSet.epoch,purpose:"RESULT_CHECK",unitId:stepId,inputRefs:[specRef]}}:{})});predecessor=values.length-1;}else predecessor=authorIndex;}
        if(!values.length)throw planError("Accepted PLAN contains no executable steps.");return values;
      }
      const specRef=state.specificationSet?.units?.whole?.acceptedRef;
      return [{id:workId(state.runId,state.stage,"executor",round),kind:"EXECUTE",role:"executor",targetRef,objective:"Выполнить принятую техническую основу.",expectedOutcome:"Изменения реализованы и узко проверены.",mutating:true,...(specRef?{specificationContext:{epoch:state.specificationSet.epoch,purpose:"EXECUTE",unitId:"whole",inputRefs:[specRef]}}:{})}];
    }
    if(state.stage==="FINAL_CHECKS"){
      let scopes=["whole"];
      if(state.settingsSnapshot.finalCheckScope==="items"&&state.documentRefs.planManifest){const revision=await runtime.readDocumentReference(state.documentRefs.planManifest),value=JSON.parse(revision.artifact.serialized),document=(value.documents||[]).find(item=>item.kind==="PLAN_MANIFEST");if(!document)throw planError("Accepted PLAN manifest is missing for item-scoped final checks.");scopes=JSON.parse(document.serialized).groups.map(group=>`group=${group.groupId}`);if(!scopes.length)throw planError("Accepted PLAN has no ordered groups.");}
      const values=[];for(const check of canonicalChecks(state.settingsSnapshot.enabledChecks))for(const scope of scopes){const previous=values.length?values.length-1:null;values.push({id:workId(state.runId,state.stage,`${check}:${scope}`,round),kind:state.settingsSnapshot.finalCheckBehavior==="check_and_fix"?"FIX":"CHECK",role:FINAL_ROLE[check],targetRef:`candidate:${state.candidateRef.revision}:${scope}:${check.toLowerCase()}`,objective:`Выполнить финальную проверку ${check} для ${scope}.`,expectedOutcome:state.settingsSnapshot.finalCheckBehavior==="check_and_fix"?"Вернуть clean либо выполнить допустимые исправления.":"Вернуть pass либо точные замечания.",dependsOn:previous===null?[]:[previous],mutating:state.settingsSnapshot.finalCheckBehavior==="check_and_fix",candidate:true,contextKey:`${state.runId}:final-check:${check}:${scope}`});}return values;
    }
    if(state.stage==="VERIFICATION_PLAN_CHECKS"){
      const plan=await verificationPlanValue(runtime,state),parts=verificationPlanPartition(plan),checks=state.settingsSnapshot.verificationParticipation==="userAndAi"?parts.automatic:parts.automatic.concat(parts.manual).sort((left,right)=>left.index-right.index);if(!Array.isArray(plan.checks)||!plan.checks.length)throw planError("Accepted VERIFICATION_PLAN contains no checks.");
      if(!checks.length)return [];
      if(state.settingsSnapshot.verificationPlanExecutionMode!=="items")return [{id:workId(state.runId,state.stage,"verification",round),kind:"CHECK",role:"documentChecker",targetRef:state.documentRefs.verificationPlan,objective:JSON.stringify({instruction:"Выполнить только перечисленные автоматические пункты принятой программы проверки результата.",checks:checks.map(({check,index})=>({checkNumber:index+1,...check}))}),expectedOutcome:"Все доступные AI/tool проверки VERIFICATION_PLAN подтверждены доказательствами.",candidate:true}];
      const values=[];for(const {check,index} of checks){const previous=values.length?values.length-1:null;values.push({id:workId(state.runId,state.stage,`verification-${index+1}`,round),kind:"CHECK",role:"documentChecker",targetRef:`${state.documentRefs.verificationPlan}#check=${index+1}`,objective:JSON.stringify({checkNumber:index+1,title:check.title,procedure:check.procedure,expectedResult:check.expectedResult,technicalSections:check.technicalSections,requiresApplication:check.requiresApplication,requiresVisualEvidence:check.requiresVisualEvidence}),expectedOutcome:String(check.expectedResult||"Пункт VERIFICATION_PLAN подтверждён."),dependsOn:previous===null?[]:[previous],candidate:true,contextKey:`${state.runId}:verification-plan:${index+1}`});}return values;
    }
    return [];
  }
  #pair(state,round,purpose,targetRef,objective){return [{id:workId(state.runId,state.stage,`${purpose}-author`,round),kind:"THINK",role:"thinker",targetRef,objective,expectedOutcome:"Целевой документ готов к независимой проверке."},{id:workId(state.runId,state.stage,`${purpose}-checker`,round),kind:"CHECK",role:"documentChecker",targetRef,objective:state.stage==="SOURCE_IDEA_CHECK"?checkerObjective(state,targetRef):`Независимо проверить ${purpose}.`,expectedOutcome:"Проверка возвращает pass либо точные замечания.",dependsOn:[0]}];}
  async #planDefinitions(state,round){const base=state.documentRefs.techManifest,items=Object.values(state.workItems),done=target=>items.some(item=>item.kind==="CHECK"&&item.role==="documentChecker"&&item.state==="DONE"&&item.targetRef===target),mapTarget=`${base}#plan-map`;if(!done(mapTarget))return this.#pair(state,round,"PLAN.json",mapTarget,"Создать PLAN.json с ordered-картой групп по принятому TECH.");if(!this.planTargetProvider)throw planError("Sequential PLAN construction requires planTargetProvider.");const groups=await this.planTargetProvider(state.projectId);for(const group of groups){const target=`${base}#plan-group=${encodeURIComponent(group)}`;if(!done(target))return this.#pair(state,round,group,target,`Создать группу PLAN ${group} по PLAN.json и TECH.`);}const wholeTarget=`${base}#plan-whole`;if(done(wholeTarget))return [];const acceptedChecks=items.filter(item=>item.targetRef.startsWith(`${base}#`)&&item.kind==="CHECK"&&item.role==="documentChecker"&&item.state==="DONE"&&(/#plan-map$/u.test(item.targetRef)||/#plan-group=/u.test(item.targetRef))).map(item=>item.workItemId);return [{id:workId(state.runId,state.stage,"plan-whole-check",round),kind:"CHECK",role:"documentChecker",targetRef:wholeTarget,objective:"Проверить полноту, согласованность и буквальную исполнимость PLAN.json, всех ordered-групп и TECH перед manifest.",expectedOutcome:"Весь PLAN package покрывает принятый TECH и исполним без скрытых решений.",dependsOn:acceptedChecks}];}
  async #complete(runtime,state){const events=await this.store.readRunEvents(state.projectId,state.runId),significant=events.filter(event=>["RUN_CREATED","BASIS_ACTIVATED","WORK_REVISE","RUN_WAITING","USER_ACCEPTANCE_RECORDED"].includes(event.type)).map(event=>event.eventId),executionRoles=new Set(["executor","stepVerifier"]),finalCheckRefs=[...new Set(state.settingsSnapshot.enabledChecks.map(check=>state.finalChecks[check]?.evidenceRef).filter(Boolean))],executionEvidenceRefs=[...new Set(events.filter(event=>event.type==="WORK_DONE"&&executionRoles.has(state.workItems[event.workItemId]?.role)).flatMap(event=>[event.payload?.evidenceRef,...(event.payload?.receiptRefs||[])].filter(Boolean)))],verificationPlanRefs=[...new Set([...events.filter(event=>event.type==="WORK_DONE"&&state.workItems[event.workItemId]?.role==="documentChecker"&&String(state.workItems[event.workItemId]?.targetRef||"").startsWith(state.documentRefs.verificationPlan)&&event.payload?.evidenceRef).map(event=>event.payload.evidenceRef),...(state.userAcceptance?.items||[]).flatMap(item=>item.history.filter(entry=>["passed","skipped"].includes(entry.action)).map(entry=>entry.evidenceRef))])];const result=completionResult(state,this.now(),significant,{finalCheckRefs,executionEvidenceRefs,verificationPlanRefs});return (await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"COMPLETE_RUN",result}})).state;}
}
module.exports={ProjectWorkPlanner,acceptedFinalChecks,completionResult,finalVerificationEnabled};
