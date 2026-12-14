"use strict";
const crypto=require("node:crypto");
const fail=(code,message)=>Object.assign(Error(message),{code});
const AXES={answerOwner:["user","assistant"],inTool:["ask","automatic"],route:["ask","automatic"]};
const rank=scope=>scope.kind==="work-item"?3:scope.kind==="project"?2:1;
class AdvisorOperatingPolicy{
 constructor(runtime){this.runtime=runtime;}
 matches(scope,address){return scope.kind==="global"||scope.kind==="project"&&scope.projectId===address.projectId||scope.kind==="work-item"&&scope.workItemId===address.workItemId&&scope.projectId===address.projectId;}
 async read(address={}){
  const document=await this.runtime.documents.get("permissions");
  if(address.workItemId){
   const preparations=(await this.runtime.documents.get("assignments")).entries,preparation=preparations.find(e=>e.kind==='assistant-preparation'&&e.projectId===address.projectId&&(e.id===address.workItemId||e.workItemId===address.workItemId));
   if(preparation?.continuationOf)return this.resolvePreparation(document,preparation,preparations);
  }
  return this.resolveEntries(document,address);
 }
 resolvePreparation(document,preparation,preparations){return require('./route-policy').forPreparation(this,document,preparation,preparations);}
 resolveEntries(document,address={}){
  const now=this.runtime.clock(),generation=this.runtime.accountGeneration();
  const entries=document.entries.filter(e=>e.kind==="assistant-policy"&&!e.revokedAt&&e.accountGeneration===generation&&(!e.validUntil||Date.parse(e.validUntil)>now)&&this.matches(e.scope,address)).sort((a,b)=>rank(b.scope)-rank(a.scope)||b.policyRevision-a.policyRevision||String(b.createdAt).localeCompare(String(a.createdAt)));
  const effective={answerOwner:"user",inTool:"ask",route:"ask"},sources={};
  for(const axis of Object.keys(AXES)){const applicable=entries.filter(e=>e.decisions[axis]!==undefined);if(applicable.length){const chosen=applicable[0],same=applicable.filter(e=>rank(e.scope)===rank(chosen.scope));if(same.some(e=>e.decisions[axis]!==chosen.decisions[axis])){effective[axis]=axis==="answerOwner"?"user":"ask";sources[axis]={conflict:true};}else{effective[axis]=chosen.decisions[axis];sources[axis]={id:chosen.id,revision:chosen.policyRevision};}}}
  return {effective,sources,entries};
 }
 async set(args,actor,bridge){
  let mutationStarted=false;try{
  const input=await bridge.resolve(args.sourceInputRef,"human-input",actor),source=await bridge.requireCurrentHumanSource(input,actor);
  const refs=args.action==="revoke"?args.policyRefs:args.replacePolicyRefs||[],old=[];
  for(const ref of refs)old.push(await bridge.resolve(ref,"policy",actor));
  let subject,deadline=null;const approvedRoutes=[];
  if(args.action==="set"){
   subject=await bridge.resolve(args.subjectRef,"subject",actor);
   if(!Object.keys(args.decisions).length||Object.entries(args.decisions).some(([axis,value])=>!AXES[axis]?.includes(value)))throw fail("ADVISOR_POLICY_INVALID","Укажите хотя бы одно из трёх разрешений.");
   if(args.validUntil!==null&&args.validUntil!==undefined){const time=Date.parse(args.validUntil);if(!Number.isFinite(time)||time<=this.runtime.clock())throw fail("ADVISOR_POLICY_DEADLINE","Нужен будущий срок в ISO формате с поясом.");deadline=new Date(time).toISOString();}
   if(!deadline&&subject.value.scope.kind!=="work-item")throw fail("ADVISOR_POLICY_DEADLINE","Выбрана общая область без срока. Если человек разрешил только одно поручение, используй его subjectRef из prepare_canvas_work или строки preparations в read_advisor_context; не добавляй срок и не расширяй разрешение на проект. Для явно общего указания или проекта нужен понятный срок.");
   for(const ref of args.approvedRouteRefs||[]){const route=await bridge.resolve(ref,"operation",actor);if(subject.value.scope.projectId&&route.value.projectId!==subject.value.scope.projectId)throw fail("ADVISOR_POLICY_SCOPE","Маршрут относится к другому проекту.");const project=route.frame.projects.find(p=>p.projectId===route.value.projectId);if(!project)throw fail("ADVISOR_POLICY_SCOPE","Проект маршрута больше не открыт.");if(!approvedRoutes.some(r=>r.projectId===project.projectId&&r.toolId===route.value.toolId))approvedRoutes.push({projectId:project.projectId,toolId:route.value.toolId,canonicalRoot:project.canonicalRoot});}
  }
  if(args.action==='set'&&args.decisions.route==='automatic'&&!approvedRoutes.length)throw Object.assign(fail('ADVISOR_POLICY_ROUTE_REQUIRED','Для route=automatic нужны approvedRouteRefs согласованных инструментов: получите их operationRef через read_canvas_control view=launch-options и сохраните разрешение заново в текущем человеческом обращении. Пустое разрешение не сохранено.'),{nativeDispatchNotStarted:true});
  if(bridge.confirmProjectAction)await bridge.confirmProjectAction(actor,{action:args.action==="revoke"?"Отозвать разрешение ассистента":"Сохранить разрешение ассистента",projectId:subject?.value.scope.projectId||null,targetId:subject?.value.scope.workItemId||subject?.value.scope.kind||"policies",details:JSON.stringify({decisions:args.decisions,validUntil:deadline,approvedRoutes})},{human:source,frame:input.frame});
  const id=`policy:${crypto.createHash("sha256").update(actor.requestId+"\0"+JSON.stringify(args)).digest("hex").slice(0,40)}`;let saved;
  const check=async()=>{await bridge.assertFrame(input.frame,actor);if(subject)await bridge.assertFrame(subject.frame,actor);};await check();
  mutationStarted=true;
  await this.runtime.documents.store("permissions").update(null,document=>{
   const replay=document.entries.find(e=>e.id===id);if(replay){saved=replay;return document;}
   for(const ref of old){const e=document.entries.find(e=>e.id===ref.value.id&&e.kind==="assistant-policy");if(!e||e.policyRevision!==ref.value.revision||e.revokedAt)throw fail("STALE_REVISION","Разрешение уже изменилось; прочитайте актуальную запись.");e.revokedAt=new Date(this.runtime.clock()).toISOString();e.policyRevision++;}
   saved={id,kind:"assistant-policy",scope:subject?.value.scope||{kind:"global",projectId:null,workItemId:null},decisions:args.action==="set"?args.decisions:{},policyRevision:1,accountGeneration:this.runtime.accountGeneration(),source:{kind:"human",inputId:source.id},validUntil:deadline,approvedRoutes,createdAt:new Date(this.runtime.clock()).toISOString(),...(args.action==="revoke"?{revokedAt:new Date(this.runtime.clock()).toISOString()}: {})};
   if(subject)saved.projectBindings=subject.frame.projects.filter(p=>!subject.value.scope.projectId||p.projectId===subject.value.scope.projectId).map(p=>({projectId:p.projectId,canonicalRoot:p.canonicalRoot}));
   document.entries.push(saved);return document;
  },{assertCurrent:bridge.commitGuard(input.frame,actor)});
  return {saved:true,policyRef:bridge.issue("policy",{id:saved.id,revision:saved.policyRevision},input.frame),scope:saved.scope,decisions:saved.decisions,validUntil:saved.validUntil,approvedRoutes:(saved.approvedRoutes||[]).map(({projectId,toolId})=>({projectId,toolId}))};
  }catch(error){if(!mutationStarted)error.nativeDispatchNotStarted=true;throw error;}
 }
 async authorizeLaunch(draft,actor,bridge,frame){
  const frameGuard=bridge.commitGuard(frame,actor);
  try{const human=await bridge.requireHuman(actor);await bridge.confirmProjectAction?.(actor,{action:"Запустить подготовленную работу",projectId:draft.projectId,targetId:draft.workItemId||draft.id,title:draft.title,details:draft.goal},{human,frame});return {kind:"human",inputId:human.id,assertCurrent:frameGuard};}
  catch(error){if(error.code!=="ADVISOR_HUMAN_SOURCE_REQUIRED")throw error;}
  // A background event cannot invent a task. Only an existing preparation
  // with real human provenance and an explicit, still-valid route is eligible.
  const original=(await this.runtime.textInputsStore.get()).entries.find(e=>e.id===draft.sourceInputId);
  if(original?.origin!=="human"||draft.accountGeneration!==this.runtime.accountGeneration())throw fail("ADVISOR_HUMAN_SOURCE_REQUIRED","У подготовки нет сохранённого подтверждения человеческого источника этого аккаунта.");
  const address={projectId:draft.projectId,workItemId:draft.workItemId||draft.id},preparations=(await this.runtime.documents.get('assignments')).entries,policy=this.resolvePreparation(await this.runtime.documents.get('permissions'),draft,preparations),source=policy.sources.route,entry=policy.entries.find(e=>e.id===source?.id&&e.policyRevision===source.revision),root=frame.projects.find(p=>p.projectId===draft.projectId)?.canonicalRoot;
  const permitted=(e,resolved)=>Boolean(e&&!e.revokedAt&&e.accountGeneration===this.runtime.accountGeneration()&&(!e.validUntil||Date.parse(e.validUntil)>this.runtime.clock())&&this.matches(e.scope,resolved.routeAddress||address)&&e.decisions.route==="automatic"&&e.approvedRoutes?.some(r=>r.toolId===draft.toolId&&r.projectId===draft.projectId&&r.canonicalRoot===root));
  if(policy.effective.route!=="automatic"||!permitted(entry,policy))throw fail("ADVISOR_LAUNCH_NOT_APPROVED","Нет действующего разрешения на самостоятельный запуск этого подготовленного поручения.");
  const assertCurrent=()=>{frameGuard();const document=this.runtime.documents.store("permissions").value||{entries:[]},current=document.entries.find(e=>e.id===entry.id),resolved=this.resolvePreparation(document,draft,this.runtime.documents.store('assignments').value?.entries||[]);if(current?.policyRevision!==entry.policyRevision||!permitted(current,resolved)||resolved.effective.route!=="automatic"||resolved.sources.route?.id!==entry.id||resolved.sources.route?.revision!==entry.policyRevision)throw fail("ADVISOR_LAUNCH_NOT_APPROVED","Разрешение изменилось до запуска.");};
  assertCurrent();return {kind:"policy",policyId:entry.id,policyRevision:entry.policyRevision,inputId:entry.source.inputId,assertCurrent};
 }
 async authorizeStep(draft,actor,bridge,frame){
  const frameGuard=bridge.commitGuard(frame,actor);
  try{const human=await bridge.requireHuman(actor);await bridge.confirmProjectAction?.(actor,{action:"Продолжить работу по шагам",projectId:draft.projectId,targetId:draft.workItemId||draft.id,title:draft.title},{human,frame});return {kind:'human',inputId:human.id,assertCurrent:frameGuard};}catch(error){if(error.code!=='ADVISOR_HUMAN_SOURCE_REQUIRED')throw error;}
  const original=(await this.runtime.textInputsStore.get()).entries.find(e=>e.id===draft.sourceInputId),address={projectId:draft.projectId,workItemId:draft.workItemId||draft.id},root=frame.projects.find(p=>p.projectId===draft.projectId)?.canonicalRoot,policy=await this.read(address),source=policy.sources.inTool,entry=policy.entries.find(e=>e.id===source?.id&&e.policyRevision===source.revision);
  if(original?.origin!=='human'||draft.accountGeneration!==this.runtime.accountGeneration())throw fail('ADVISOR_HUMAN_SOURCE_REQUIRED','У принятой работы нет человеческого источника текущего аккаунта.');
  const permitted=(e,p)=>e&&!e.revokedAt&&e.accountGeneration===this.runtime.accountGeneration()&&(!e.validUntil||Date.parse(e.validUntil)>this.runtime.clock())&&e.projectBindings?.some(b=>b.projectId===draft.projectId&&b.canonicalRoot===root)&&p.effective.inTool==='automatic'&&p.sources.inTool?.id===e.id&&p.sources.inTool?.revision===e.policyRevision;
  const assertCurrent=()=>{frameGuard();const document=this.runtime.documents.store('permissions').value||{entries:[]},current=document.entries.find(e=>e.id===entry?.id),resolved=this.resolveEntries(document,address);if(!permitted(current,resolved)||current.policyRevision!==entry?.policyRevision)throw fail('ADVISOR_STEP_NOT_APPROVED','Нет действующего разрешения продолжать внутри этого инструмента; разрешения отвечать или менять инструмент этого не заменяют.');};assertCurrent();return {kind:'policy',policyId:entry.id,policyRevision:entry.policyRevision,assertCurrent};
 }
}
module.exports={AdvisorOperatingPolicy,AXES};

