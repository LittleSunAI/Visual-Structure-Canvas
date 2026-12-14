"use strict";

const fs=require("fs/promises"),path=require("path"),crypto=require("crypto");
const {PLAN_PROFILE,PLAN_STATE,IDEA_STAGE}=require("./constants");
const {readJson,readText,writeAtomic,writeJsonAtomic,sha256,now,withLock}=require("./atomic-store");
const {inside,normalizeRelative}=require("./paths");
const {stageAllows}=require("./stage-policy");
const {DELIVERY_POLICY,isDeliveryPath,readDeliveryDocuments,assertReviewedDocuments}=require("./technical-delivery-policy");
const {stalePlan,inspectPlanSource}=require("./lifecycle-dependencies");
const boundary=require("./plan-artifact-boundary");
const {PlanChainJob,sameHashes}=require("./plan-chain-job");
const {exactPlanTerminal}=require("./plan-checkpoint-proof");
const planReader=require("./plan-reader");
const {normalizeDocument,controlResult,correctionFiles}=require("./plan-document-form");
const {InstructionCatalog}=require("../localization/instruction-catalog");
const planInstructionSet=require("./plan-instruction-parts");
const IMPLEMENTATION_PACKAGE_POLICY_VERSION="independent-technical-documents-v4";

// PLAN control is parsed locally from an explicit short answer. API-enforced
// schemas would make optional explanations mandatory; document schemas stay intact.
const AUTHOR_OUTPUT_SCHEMA=null;
const REVIEW_OUTPUT_SCHEMA=null;

const planId=()=>`plan-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
const digest=value=>`sha256:${sha256(value)}`;
const profileStage=profile=>profile===PLAN_PROFILE.DETAILED?"PLAN_DETAILED":"PLAN_STANDARD";
const promptName=(profile,role)=>`plan-${profile}-${role}.system.md`;
const isObject=value=>value&&typeof value==="object"&&!Array.isArray(value);
function requiredText(value,label){const result=String(value||"").trim();if(!result)throw new Error(`${label} is required.`);return result;}
function stringList(value,label,{optional=false}={}){if(value==null&&optional)return [];if(!Array.isArray(value))throw new Error(`${label} must be an array.`);return value.map((item,index)=>requiredText(item,`${label}[${index}]`));}
function onlyKeys(value,allowed,label){const extra=Object.keys(value).filter(key=>!allowed.includes(key));if(extra.length)throw new Error(`${label} contains unsupported fields: ${extra.join(", ")}.`);}

function validateGround(value,manifest,label="ground"){
  if(!isObject(value))throw new Error(`${label} must be an object.`);onlyKeys(value,["document","headings"],label);
  const document=requiredText(value.document,`${label}.document`);if(!document.startsWith("technical/"))throw new Error(`${label}.document must start with technical/.`);
  const record=(manifest.documents||[]).find(item=>item.relative_path===document);if(!record)throw new Error(`${label}.document does not exist: ${document}.`);
  const requested=stringList(value.headings,`${label}.headings`);if(!requested.length)throw new Error(`${label}.headings must not be empty.`);
  for(const heading of requested)if(!(record.headings||[]).includes(heading))throw new Error(`${document} has no heading: ${heading}.`);return {document,headings:requested};
}

function validatePlan(value,profile,manifest){
  if(!isObject(value))throw new Error("PLAN.json must contain an object.");onlyKeys(value,["schema_version","profile","title","strategy","invariants","groups","coverage"],"PLAN.json");
  if(Number(value.schema_version)!==1)throw new Error("PLAN.json schema_version must be 1.");if(value.profile!==profile)throw new Error(`PLAN.json profile must be ${profile}.`);
  requiredText(value.title,"PLAN.json.title");requiredText(value.strategy,"PLAN.json.strategy");stringList(value.invariants,"PLAN.json.invariants",{optional:true});
  if(!Array.isArray(value.groups)||!value.groups.length)throw new Error("PLAN.json groups must not be empty.");
  const groups=value.groups.map((group,index)=>{if(!isObject(group))throw new Error(`PLAN.json.groups[${index}] must be an object.`);onlyKeys(group,["number","title","purpose"],`PLAN.json.groups[${index}]`);const number=Number(group.number);if(number!==index+1)throw new Error("PLAN.json group numbers must be sequential from 1.");return {number,title:requiredText(group.title,`PLAN.json.groups[${index}].title`),purpose:requiredText(group.purpose,`PLAN.json.groups[${index}].purpose`),relative_path:`groups/${String(number).padStart(2,"0")}.json`};});
  if(!Array.isArray(value.coverage)||!value.coverage.length)throw new Error("PLAN.json coverage must not be empty.");
  value.coverage.forEach((entry,index)=>{if(!isObject(entry))throw new Error(`PLAN.json.coverage[${index}] must be an object.`);onlyKeys(entry,["requirement","groups","technical_references"],`PLAN.json.coverage[${index}]`);requiredText(entry.requirement,`PLAN.json.coverage[${index}].requirement`);const covered=(Array.isArray(entry.groups)?entry.groups:[]).map(Number);if(!covered.length||covered.some(number=>!groups.some(group=>group.number===number)))throw new Error(`PLAN.json.coverage[${index}].groups contains no valid group.`);if(!Array.isArray(entry.technical_references)||!entry.technical_references.length)throw new Error(`PLAN.json.coverage[${index}].technical_references must not be empty.`);entry.technical_references.forEach((ground,groundIndex)=>validateGround(ground,manifest,`PLAN.json.coverage[${index}].technical_references[${groundIndex}]`));});return groups;
}

function validateGroup(value,manifest,expected=null){
  if(!isObject(value))throw new Error("Group JSON must contain an object.");onlyKeys(value,["schema_version","group_number","title","purpose","steps"],"group JSON");if(Number(value.schema_version)!==1)throw new Error("Group JSON schema_version must be 1.");
  const groupNumber=Number(value.group_number),title=requiredText(value.title,"group.title"),purpose=requiredText(value.purpose,"group.purpose");if(expected&&groupNumber!==expected.number)throw new Error(`Group JSON group_number must be ${expected.number}.`);if(expected&&title!==expected.title)throw new Error("Group JSON title must match PLAN.json.");if(expected&&purpose!==expected.purpose)throw new Error("Group JSON purpose must match PLAN.json.");
  if(!Array.isArray(value.steps)||!value.steps.length)throw new Error("Group JSON steps must not be empty.");
  value.steps.forEach((step,index)=>{if(!isObject(step))throw new Error(`group.steps[${index}] must be an object.`);onlyKeys(step,["number","title","implementation","grounds","protect"],`group.steps[${index}]`);if(Number(step.number)!==index+1)throw new Error("Group step numbers must be sequential from 1.");requiredText(step.title,`group.steps[${index}].title`);requiredText(step.implementation,`group.steps[${index}].implementation`);if(!Array.isArray(step.grounds)||!step.grounds.length)throw new Error(`group.steps[${index}].grounds must not be empty.`);step.grounds.forEach((ground,groundIndex)=>validateGround(ground,manifest,`group.steps[${index}].grounds[${groundIndex}]`));if(step.protect!=null&&typeof step.protect!=="string")throw new Error(`group.steps[${index}].protect must be a string.`);});return value.steps.length;
}

function validateVerification(value,manifest){
  if(!isObject(value))throw new Error("VERIFICATION_PLAN.json must contain an object.");onlyKeys(value,["schema_version","title","preconditions","checks","unavailable_environment_policy"],"VERIFICATION_PLAN.json");if(Number(value.schema_version)!==1)throw new Error("VERIFICATION_PLAN.json schema_version must be 1.");requiredText(value.title,"VERIFICATION_PLAN.json.title");stringList(value.preconditions,"VERIFICATION_PLAN.json.preconditions",{optional:true});
  if(!Array.isArray(value.checks)||!value.checks.length)throw new Error("VERIFICATION_PLAN.json checks must not be empty.");value.checks.forEach((check,index)=>{if(!isObject(check))throw new Error(`verification.checks[${index}] must be an object.`);onlyKeys(check,["number","title","procedure","expected_result","technical_references","requires_running_application","requires_visual_evidence","user_acceptance_required"],`verification.checks[${index}]`);if(Number(check.number)!==index+1)throw new Error("Verification check numbers must be sequential from 1.");requiredText(check.title,`verification.checks[${index}].title`);requiredText(check.procedure,`verification.checks[${index}].procedure`);requiredText(check.expected_result,`verification.checks[${index}].expected_result`);if(!Array.isArray(check.technical_references)||!check.technical_references.length)throw new Error(`verification.checks[${index}].technical_references must not be empty.`);check.technical_references.forEach((ground,groundIndex)=>validateGround(ground,manifest,`verification.checks[${index}].technical_references[${groundIndex}]`));if(check.requires_running_application!=null&&typeof check.requires_running_application!=="boolean")throw new Error(`verification.checks[${index}].requires_running_application must be boolean.`);if(check.requires_visual_evidence!=null&&typeof check.requires_visual_evidence!=="boolean")throw new Error(`verification.checks[${index}].requires_visual_evidence must be boolean.`);if(check.user_acceptance_required!=null&&typeof check.user_acceptance_required!=="boolean")throw new Error(`verification.checks[${index}].user_acceptance_required must be boolean.`);});requiredText(value.unavailable_environment_policy,"VERIFICATION_PLAN.json.unavailable_environment_policy");return value.checks.length;
}

function validatePlanTopology(planGroups,metadataGroups){
  if(planGroups.length!==metadataGroups.length)throw new Error("PLAN.json group topology cannot change after group documents are created.");
  for(let index=0;index<planGroups.length;index+=1){const planned=planGroups[index],stored=metadataGroups[index];if(planned.number!==stored.number||planned.relative_path!==stored.relative_path)throw new Error("PLAN.json group topology cannot change after group documents are created.");}
  return planGroups;
}

class PlanService{
  constructor({storeProvider,chatService,promptLibrary,getInstructionLocale=()=>"ru"}={}){Object.assign(this,{storeProvider,chatService,promptLibrary,getInstructionLocale});this.instructionCatalog=new InstructionCatalog();this.jobs=new Map();this.restoredProjects=new Set();this.resumingProjects=new Map();this.turnAdapter=null;}
  forStore(store,projectPath=null){const bound=Object.create(this);bound.storeProvider=()=>store;bound.projectPath=projectPath||this.projectPath||null;return bound;}
  jobKey(store,workspaceId,planId){return `${path.resolve(store.paths.root).toLowerCase()}\0${workspaceId}\0${planId}`;}
  async restoreJobsForProject(){
    const store=this.storeProvider(),projectKey=path.resolve(store.paths.root).toLowerCase();if(this.restoredProjects.has(projectKey))return;
    for(const workspace of await store.listWorkspaces({includeArchived:true})){
      const workspaceId=workspace.idea_workspace_id||workspace.workspace_id;
      for(const operation of await store.listOperations(workspaceId)){
        if(operation.operation_kind!=="PLAN_CHAIN"||!(["PREPARING","RUNNING","PAUSED"].includes(operation.status)||operation.status==="STOPPED"&&["dispatching","running"].includes(operation.checkpoint?.status)))continue;
        if(typeof operation.plan_workspace_id!=="string"||operation.idea_workspace_id!==workspaceId)continue;
        try{planReader.identifier(operation.plan_workspace_id,"plan workspace id");store.paths.plan(workspaceId,operation.plan_workspace_id);}catch(error){continue;}
        if(operation.project_path&&this.projectPath&&path.resolve(operation.project_path).toLowerCase()!==path.resolve(this.projectPath).toLowerCase())continue;
        const key=this.jobKey(store,workspaceId,operation.plan_workspace_id);if(this.jobs.has(key))continue;
        const job=new PlanChainJob({store,workspaceId,planId:operation.plan_workspace_id,projectPath:this.projectPath||operation.project_path,chatService:this.chatService,turnAdapter:this.turnAdapter});
        if(job.operationId!==operation.operation_id)continue;
        job.record=operation;job.running=false;
        if(!["PAUSED","STOPPED"].includes(operation.status))await job.save({status:"PAUSED",waiting_for:null,last_error:{code:"APP_RESTARTED",message:"Цепочка восстановлена; прежнее назначение и чат сохранены."}});
        if(job.record.admission_lease_id&&!["dispatching","running"].includes(job.record.checkpoint?.status)){
          if(job.turnAdapter?.reconcile)await job.turnAdapter.reconcile(job);
          else if(!job.record.queue_invocation)await job.save({admission_lease_id:null});
        }
        this.jobs.set(key,job);
      }
    }
    this.restoredProjects.add(projectKey);
  }
  async resumeSystemJobs({onError=()=>{}}={}){
    if(!this.projectPath)return {started:[]};
    const projectKey=path.resolve(this.projectPath).toLowerCase();
    if(this.resumingProjects.has(projectKey))return {started:[]};
    await this.restoreJobsForProject();
    if(this.resumingProjects.has(projectKey))return {started:[]};
    const eligible=[...this.jobs.values()].filter(job=>{
      const record=job.record;
      if(job.running||!job.projectPath||path.resolve(job.projectPath).toLowerCase()!==projectKey||record?.status!=="PAUSED")return false;
      if(record.control_intent)return record.control_intent==="pause"&&["project-close","application-shutdown"].includes(record.control_reason);
      return record.last_error?.code==="APP_RESTARTED";
    });
    if(!eligible.length)return {started:[]};
    // Project open schedules the existing chain. UI reads do not restart work;
    // run() rechecks manual control and reconciles any unknown provider turn.
    const work=(async()=>{for(const job of eligible){try{await this.run({workspaceId:job.workspaceId,planWorkspaceId:job.planId,resume:false});}catch(error){onError(error,job);}}})();
    this.resumingProjects.set(projectKey,work);
    const clear=()=>{if(this.resumingProjects.get(projectKey)===work)this.resumingProjects.delete(projectKey);};
    void work.then(clear,clear);
    return {started:eligible.map(job=>job.planId)};
  }
  recordsForProject(projectPath,projectId){return [...this.jobs.values()].filter(job=>job.projectPath&&path.resolve(job.projectPath).toLowerCase()===path.resolve(projectPath).toLowerCase()).map(job=>job.projection(projectId));}
  writerForScope(scope={}){
    if(!scope)return null;
    return [...this.jobs.values()].find(job=>(job.running||["dispatching","running"].includes(job.record?.checkpoint?.status))&&job.workspaceId===scope.workspaceId&&job.projectPath&&scope.projectPath&&path.resolve(job.projectPath).toLowerCase()===path.resolve(scope.projectPath).toLowerCase())||null;
  }
  async control({workspaceId,planWorkspaceId,intent,reason="user"}){
    const controlled=await this.queueAdapter?.controlService(this,{workspaceId,planWorkspaceId,intent,reason});if(controlled)return controlled;
    const store=this.storeProvider(),key=this.jobKey(store,workspaceId,planWorkspaceId);
    let job=this.jobs.get(key);
    if(!job){const metadata=await planReader.readMetadata(store.paths,workspaceId,planWorkspaceId);if(!metadata)throw new Error("PlanWorkspace was not found.");job=new PlanChainJob({store,workspaceId,planId:planWorkspaceId,projectPath:this.projectPath,chatService:this.chatService,turnAdapter:this.turnAdapter});job.record=await store.getOperation(workspaceId,job.operationId);if(!job.record)throw new Error("PLAN chain was not started.");}
    if(job.record?.operation_kind!=="PLAN_CHAIN"||job.record.plan_workspace_id!==planWorkspaceId||job.record.idea_workspace_id&&job.record.idea_workspace_id!==workspaceId)throw Object.assign(new Error("Владелец checkpoint плана не совпадает; чужой ход не остановлен."),{code:"PLAN_CHECKPOINT_INVALID"});
    this.jobs.set(key,job);return job.control(intent,{reason});
  }
  async pauseProject(projectPath,{reason="project-close",timeoutMs=3500}={}){
    const jobs=[...this.jobs.values()].filter(job=>job.projectPath&&path.resolve(job.projectPath).toLowerCase()===path.resolve(projectPath).toLowerCase()&&(job.running||["dispatching","running"].includes(job.record?.checkpoint?.status)));
    await Promise.all(jobs.map(job=>job.control("pause",{reason})));
    if(jobs.some(job=>job.running))await Promise.race([Promise.all(jobs.map(job=>job.settled)),new Promise(resolve=>setTimeout(resolve,timeoutMs))]);
    for(const job of jobs){
      if(["dispatching","running"].includes(job.record?.checkpoint?.status)){
        const terminal=await job.chatService.reconcileIdeaArchitectRoleCheckpoint(job.record.checkpoint).catch(()=>null);
        const checkpoint=exactPlanTerminal(job.record.checkpoint,terminal);
        if(!checkpoint)return {status:"unconfirmed",reason:"plan-provider-terminal-unconfirmed"};
        await job.save({checkpoint});await job.turnAdapter?.reconcile?.(job);
      }
      if(job.running)return {status:"unconfirmed",reason:"plan-chain-still-active"};
    }
    return {status:"checkpointed",owners:jobs.map(job=>job.ownerId)};
  }
  async repairPlanLinks(workspaceId){
    const store=this.storeProvider(),workspace=store.paths.workspace(workspaceId),registered=Object.keys(store.paths.layout?.workspaces?.[workspaceId]?.plans||{});
    for(const idValue of registered){
      try{
      planReader.identifier(idValue,"plan workspace id");
      const paths=store.paths.plan(workspaceId,idValue);await boundary.safeFile(workspace.root,path.relative(workspace.root,paths.root).replace(/\\/g,"/"));
      const metadata=await planReader.readMetadata(store.paths,workspaceId,idValue);if(!metadata)continue;
      if(metadata.plan_id!==idValue||metadata.idea_workspace_id!==workspaceId||Number(metadata.schema_version)!==2)continue;
      const current=await readJson(workspace.metadata,null),technical=await readJson(store.paths.technical(workspaceId,metadata.technical_workspace_id).metadata,null);
      if(!current||!technical||technical.idea_workspace_id!==workspaceId)continue;
      if(!(current.plan_workspace_ids||[]).includes(idValue))await store.updateMetadata(workspaceId,value=>({plan_workspace_ids:[...new Set([...(value.plan_workspace_ids||[]),idValue])]}));
      if(!(technical.plan_workspace_ids||[]).includes(idValue))await store.updateTechnicalMetadata(workspaceId,metadata.technical_workspace_id,value=>({plan_workspace_ids:[...new Set([...(value.plan_workspace_ids||[]),idValue])]}));
      }catch(error){if(!planReader.localDataError(error))throw error;}
    }
  }
  async sourceState(metadata){
    const store=this.storeProvider(),workspace=await store.getWorkspace(metadata.idea_workspace_id);
    const current=workspace.planWorkspaces.find(item=>item.plan_id===metadata.plan_id)||metadata;
    if(current.damaged)throw Object.assign(new Error(current.last_error?.message||"Повреждена ветка плана."),{code:"PLAN_METADATA_INVALID"});
    const technical=workspace.technicalWorkspaces.find(item=>item.technical_workspace_id===metadata.technical_workspace_id);
    const source=await inspectPlanSource(store.paths,metadata.idea_workspace_id,current,technical,workspace.sessions.stages?.[`TECHNICAL:${metadata.technical_workspace_id}`]);
    return {...source,metadata:current,technical};
  }
  async assertCurrent(metadata,{allowFrozen=false}={}){
    const source=await this.sourceState(metadata);
    if(allowFrozen&&metadata?.plan_id){
      const frozen=await readJson(this.storeProvider().paths.plan(metadata.idea_workspace_id,metadata.plan_id).technicalManifest,null);
      const manifestBody=frozen?{...frozen}:null;if(manifestBody)delete manifestBody.package_hash;
      if(frozen?.package_hash===metadata.source_manifest_hash&&frozen.technical_workspace_id===metadata.technical_workspace_id
          && Array.isArray(frozen.documents)&&frozen.documents.length&&digest(JSON.stringify(manifestBody))===frozen.package_hash
          && frozen.documents.some(item=>item.relative_path==="technical/final/TECHNICAL_DESIGN.md"&&item.content_hash===frozen.canonical_hash)){
        const sourceRoot=this.storeProvider().paths.plan(metadata.idea_workspace_id,metadata.plan_id).root;
        for(const document of frozen.documents||[]){
          const relative=normalizeRelative(document.relative_path),file=await boundary.safeFile(path.join(sourceRoot,"source"),relative);
          if(!inside(path.join(sourceRoot,"source"),file)||digest(await fs.readFile(file))!==document.content_hash){const error=new Error("Замороженный технический источник плана изменился.");error.code="PLAN_SOURCE_STALE";throw error;}
        }
        return source;
      }
      const error=new Error("Замороженный технический источник плана повреждён.");error.code="PLAN_SOURCE_STALE";throw error;
    }
    if(!source.fresh||source.metadata.stale||source.metadata.state===PLAN_STATE.STALE){
      const error=new Error("Технический источник изменился; создайте новый план из проверенного TECH.");error.code="PLAN_SOURCE_STALE";throw error;
    }
    if(!source.reviewed){const error=new Error("Повторно проверьте текущий TECH перед продолжением плана.");error.code="TECHNICAL_REVIEW_REQUIRED";throw error;}
    return source;
  }
  async update(workspaceId,idValue,patch){
    const file=this.storeProvider().paths.plan(workspaceId,idValue).metadata;
    return withLock(`${file}.mutation`,async()=>{
      const current=await readJson(file,null);if(!current)throw new Error("PlanWorkspace was not found.");
      const changes=typeof patch==="function"?await patch(current):patch;
      const next={...current,...changes,updated_at:now()};await writeJsonAtomic(file,next);return next;
    });
  }
  async roleTurn(options){
    const request={...options,...(this.projectPath?{projectPath:this.projectPath}:{})};
    const invoke=value=>this.chatService.runIdeaArchitectRoleTurn(value);
    return this.chainJob?this.chainJob.turn(request,invoke):invoke(request);
  }
  captureInstructions(){
    return planInstructionSet.capture(this.getInstructionLocale(),this.instructionCatalog);
  }
  async rolePrompt(metadata,role){
    const part=planInstructionSet.planInstructions(metadata);
    return part?part(`${metadata.profile}-${role}`):this.promptLibrary.read(promptName(metadata.profile,role));
  }
  async create(input,options={}){
    if(options.creation){
      const store=this.storeProvider(),{workspaceId}=input;
      return require('./workspace-creation').initializeOwned(store,input,{kind:'plan',parentId:workspaceId,...options,
        setup:async id=>{await store.registerPlanStorage(workspaceId,id,{assertCurrent:options.assertCurrent});return store.paths.plan(workspaceId,id);},
        readOwner:id=>store.readPlanMetadataReadonly(workspaceId,id),replay:async id=>(await store.readPlanMetadataReadonly(workspaceId,id)).metadata,
        initialize:(id,trusted)=>this.initializePlan(input,{...trusted,planId:id,instructionSet:options.instructionSet})});
    }
    return this.initializePlan(input,options);
  }
  async initializePlan({workspaceId,technicalWorkspaceId,profile},{planId:ownedId=null,createdAt:ownedCreatedAt=null,creation=null,assertCurrent,writeJson=writeJsonAtomic,writeText=writeAtomic,onInitialized=null,instructionSet=undefined}={}){
    assertCurrent?.();
    if(!Object.values(PLAN_PROFILE).includes(profile))throw new Error("Unknown plan profile.");const store=this.storeProvider(),workspace=await store.getWorkspace(workspaceId),technicalId=technicalWorkspaceId||workspace.metadata.active_technical_workspace_id,technical=workspace.technicalWorkspaces.find(item=>item.technical_workspace_id===technicalId),result=technical?.latest_successful_technical_result,session=workspace.sessions.stages?.[`${IDEA_STAGE.TECHNICAL}:${technicalId}`]||{};
    if(!technical||technical.status==="INITIALIZING"||technical.stale||technical.readiness!=="TECHNICAL_READY"||!result||Number(result.workspace_revision)!==Number(technical.workspace_revision)||session.last_outcome!=="READY_TO_TRANSITION"||Number(session.last_revision)!==Number(technical.workspace_revision))throw new Error("A successfully reviewed technical stage is required before planning.");const sourceRoot=store.paths.technical(workspaceId,technicalId).root,canonical=await readText(path.join(sourceRoot,"final","TECHNICAL_DESIGN.md"),"");if(digest(canonical)!==result.artifact_hash)throw new Error("The reviewed technical design changed and must be reviewed again.");
    const sourceDocuments=await withLock(`${store.paths.workspace(workspaceId).metadata}.mutation`,async()=>{
      const current=await readJson(store.paths.technical(workspaceId,technicalId).metadata,null);
      if(!current||current.readiness!=="TECHNICAL_READY"||current.stale
          || Number(current.workspace_revision)!==Number(technical.workspace_revision)
          || current.latest_successful_technical_result?.check_id!==result.check_id){
        throw new Error("Техническая проработка изменилась. Откройте её заново.");
      }
      const documents=await readDeliveryDocuments(sourceRoot,{validate:true});
      assertReviewedDocuments(current.latest_successful_technical_result,documents);
      return documents;
    });
    const selection=instructionSet===undefined?this.captureInstructions():instructionSet;
    if(selection)planInstructionSet.resolve(selection);
    const idValue=ownedId||planId(),storageKey=await store.registerPlanStorage(workspaceId,idValue,{assertCurrent}),paths=store.paths.plan(workspaceId,idValue);assertCurrent?.();await fs.mkdir(paths.technicalSource,{recursive:true});await fs.mkdir(paths.groups,{recursive:true});await fs.mkdir(paths.journal,{recursive:true});const documents=[];
    const createdAt=ownedCreatedAt||now();
    for(const source of sourceDocuments){const relative=source.relative_path;await writeText(path.join(paths.technicalSource,...relative.split("/")),source.content.toString('utf8'),{assertCurrent});documents.push({relative_path:`technical/${relative}`,content_hash:source.content_hash,size:source.size,headings:source.headings});}
    documents.sort((a,b)=>a.relative_path.localeCompare(b.relative_path,"ru"));
    const manifest={schema_version:1,delivery_policy:DELIVERY_POLICY,technical_workspace_id:technicalId,technical_revision:Number(technical.workspace_revision),technical_check_id:result.check_id,canonical_hash:result.artifact_hash,documents,captured_at:createdAt};manifest.package_hash=digest(JSON.stringify(manifest));
    await writeJson(paths.technicalManifest,manifest,{assertCurrent});await writeJson(paths.plan,{schema_version:1,profile,title:"",strategy:"",invariants:[],groups:[],coverage:[]},{assertCurrent});
    const metadata={schema_version:2,plan_id:idValue,storage_key:storageKey,idea_workspace_id:workspaceId,technical_workspace_id:technicalId,profile,source_technical_revision:Number(technical.workspace_revision),source_technical_check_id:result.check_id,source_manifest_hash:manifest.package_hash,state:PLAN_STATE.DRAFT,stale:false,current_operation:"freeze_source",author_thread_id:null,reviewer_thread_id:null,groups:[],artifact_revisions:{"PLAN.json":1},last_review:null,step_index:[],implementation_packages:[],created_at:createdAt,updated_at:createdAt,...(creation?{assistant_creation:creation}:{})};
    if(selection)Object.assign(metadata,{instruction_set:selection,instruction_set_hash:selection.hash});
    await this.assertCurrent(metadata);await writeJson(paths.metadata,metadata,{assertCurrent});
    await store.updateMetadata(workspaceId,current=>({plan_workspace_ids:[...new Set([...(current.plan_workspace_ids||[]),idValue])]}),{assertCurrent});
    await store.updateTechnicalMetadata(workspaceId,technicalId,current=>({plan_workspace_ids:[...new Set([...(current.plan_workspace_ids||[]),idValue])]}),{assertCurrent});
    await onInitialized?.();return metadata;
  }
  async normalizeFiles(metadata,files,allowed){
    const store=this.storeProvider(),workspaceRoot=store.paths.workspace(metadata.idea_workspace_id).root,key=store.paths.planStorageKey(metadata.idea_workspace_id,metadata.plan_id),observations=[];
    for(const relative of allowed){
      if(!boundary.assignedDocument(relative))throw new Error("Unsafe normalization assignment: "+relative);
      if(!files.has(relative))continue;
      const original=files.get(relative),normalized=normalizeDocument(original);if(!normalized.changed)continue;
      const rawHash=sha256(original),archive=await boundary.safeFile(workspaceRoot,`.plan-work/${key}/originals/${rawHash}/${relative}`);
      await writeAtomic(archive,original);files.set(relative,normalized.content);
      observations.push({relative_path:relative,original_hash:rawHash,annotations:normalized.annotations});
    }
    return observations;
  }
  async normalizeDocuments(metadata,allowed){
    const paths=this.storeProvider().paths.plan(metadata.idea_workspace_id,metadata.plan_id),before=await boundary.artifacts(paths.root,metadata),after=new Map(before),observations=await this.normalizeFiles(metadata,after,allowed);
    if(!observations.length)return metadata;
    return this.update(metadata.idea_workspace_id,metadata.plan_id,async current=>{
      await boundary.assertFiles(paths.root,before);
      for(const observation of observations)await writeAtomic(await boundary.safeFile(paths.root,observation.relative_path),after.get(observation.relative_path));
      return {last_normalization:observations,normalization_notes:[...(current.normalization_notes||[]).filter(item=>!observations.some(next=>next.relative_path===item.relative_path)),...observations]};
    });
  }
  async resumeAuthorAssignment(metadata){
    const previous=this.chainJob?.record?.checkpoint;
    if(previous?.kind!=="PLAN_AUTHOR"||previous.applied||!["prepared","interrupted","completed"].includes(previous.status))return metadata;
    let assignment=previous.assignment;
    if(!assignment){
      const local=await this.chatService.ideaArchitectLocalHistory?.(this.projectPath,[previous.threadId])||[];
      let messages=local;
      if(!messages.some(message=>String(message.text||"").endsWith("\n\n"+previous.tag))&&previous.threadId&&this.chatService.historyService?.read){await this.chatService.ensureConnected?.();messages=[...messages,...(await this.chatService.historyService.read(previous.threadId)).messages||[]];}
      for(const message of messages){
        const raw=String(message.text||""),suffix="\n\n"+previous.tag;if(!raw.endsWith(suffix))continue;
        const text=raw.slice(0,-suffix.length);if(this.chainJob.signature({kind:"PLAN_AUTHOR",stage:profileStage(metadata.profile),text})!==previous.signature)continue;
        const prefix="Dispatcher operation:\n",separator="\n\nAllowed JSON files in your writable cwd: ",end=text.indexOf(separator);
        if(!text.startsWith(prefix)||end<0)continue;const tail=text.slice(end+separator.length),stop=tail.indexOf(". Read-only frozen source");if(stop<0)continue;
        assignment={command:text.slice(prefix.length,end),allowed:tail.slice(0,stop).split(", ")};break;
      }
      // An old unsent preparation has no paid response to replay. Keep its legacy route.
      if(!assignment&&previous.status==="prepared"&&!previous.turnId)return metadata;
    }
    if(!assignment||typeof assignment.command!=="string"||!Array.isArray(assignment.allowed)||!assignment.allowed.length||assignment.allowed.some(relative=>!boundary.assignedDocument(relative)))throw Object.assign(new Error("Назначение прежнего автора не подтверждено; ответ и черновик сохранены, новый ход не отправлен."),{code:"PLAN_ASSIGNMENT_UNCONFIRMED"});
    metadata=await this.authorTurn(metadata,{...assignment,replayOnly:true});
    if(metadata.groups?.length)metadata=await this.reconcileMap(metadata,this.storeProvider().paths.plan(metadata.idea_workspace_id,metadata.plan_id),await readJson(this.storeProvider().paths.plan(metadata.idea_workspace_id,metadata.plan_id).technicalManifest,null));
    return metadata;
  }
  async authorTurnOnce(metadata,{command,allowed,replayOnly=false}){
    await this.assertCurrent(metadata,{allowFrozen:true});
    const store=this.storeProvider(),paths=store.paths.plan(metadata.idea_workspace_id,metadata.plan_id);
    const workspaceRoot=store.paths.workspace(metadata.idea_workspace_id).root,key=store.paths.planStorageKey(metadata.idea_workspace_id,metadata.plan_id);
    await boundary.safeFile(workspaceRoot,path.relative(workspaceRoot,paths.root).replace(/\\/g,"/"));
    const edit=await boundary.safeFile(workspaceRoot,`.plan-work/${key}/edit`),context=await boundary.safeFile(workspaceRoot,`.plan-work/${key}/context`);
    const canonical=await boundary.artifacts(paths.root,metadata,{source:true}),assigned=new Map();
    for(const relative of allowed){if(!boundary.assignedDocument(relative))throw new Error(`Unsafe author assignment: ${relative}`);if(canonical.has(relative))assigned.set(relative,canonical.get(relative));}
    const prompt=await this.rolePrompt(metadata,"author");
    const roleOptions={userRulesLocale:metadata.instruction_set?.locale,workspaceId:metadata.idea_workspace_id,operationId:`plan:${metadata.plan_id}`,threadId:metadata.author_thread_id||null,onThreadCreated:async threadId=>{metadata=await this.update(metadata.idea_workspace_id,metadata.plan_id,{author_thread_id:threadId});},title:`Plan ${metadata.profile} / author`,kind:"PLAN_AUTHOR",stage:profileStage(metadata.profile),transactionRoot:edit,instructionRoot:this.promptLibrary.root,developerInstructions:prompt,text:`${planInstructionSet.render(metadata,"authorAssignment",{command,allowed:allowed.join(", "),context})}`,outputSchema:AUTHOR_OUTPUT_SCHEMA,planInputHashes:boundary.hashes(canonical),planAssignment:{command,allowed:[...allowed]}};
    if(replayOnly&&!this.chainJob?.reusable(roleOptions))throw Object.assign(new Error("Вход прежнего назначения автора изменился; сохранённый ответ не принят и повторный ход не отправлен."),{code:"PLAN_ASSIGNMENT_UNCONFIRMED"});
    if(this.chainJob?.reusable(roleOptions))await boundary.assertSnapshot(context,canonical);
    else{await boundary.resetCopy(context,canonical);await boundary.resetCopy(edit,assigned);}
    const result=await this.roleTurn(roleOptions);
    const output=controlResult(result,"PLAN_AUTHOR");
    if(!output){await this.update(metadata.idea_workspace_id,metadata.plan_id,{last_author_response:result,last_error:{code:"PLAN_CONTROL_UNCLEAR",message:"Ответ автора сохранён, но результат назначения не указан."}});throw Object.assign(new Error("Ответ автора не содержит completed/continue/blocked; черновик сохранён."),{code:"PLAN_CONTROL_UNCLEAR"});}
    const after=await boundary.snapshot(edit),normalization=await this.normalizeFiles(metadata,after,allowed),changed=allowed.filter(relative=>after.has(relative)&&!after.get(relative).equals(assigned.get(relative)||Buffer.alloc(0)));
    if(allowed.some(relative=>assigned.has(relative)&&!after.has(relative)))throw new Error("Plan author deleted an assigned document.");
    await boundary.assertSnapshot(context,canonical);await this.assertCurrent(metadata,{allowFrozen:true});
    const updated=await this.update(metadata.idea_workspace_id,metadata.plan_id,async current=>{
      await boundary.assertFiles(paths.root,canonical);
      for(const relative of changed)await writeAtomic(await boundary.safeFile(paths.root,relative),after.get(relative));
      return {author_thread_id:result.threadId,last_author_result:output,last_author_response:result,last_normalization:normalization,normalization_notes:[...(current.normalization_notes||[]).filter(item=>!changed.includes(item.relative_path)&&!normalization.some(next=>next.relative_path===item.relative_path)),...normalization],last_write_observation:{changed,outsideAssignment:[...after.keys()].filter(relative=>!allowed.includes(relative)),protectedState:[]},last_error:null};
    });
    await this.chainJob?.applied();if(output.status==="blocked")throw Object.assign(new Error(output.summary||"Автор сообщил о препятствии; черновик сохранён."),{code:"PLAN_AUTHOR_BLOCKED"});return updated;
  }
  async authorTurn(metadata,request){for(;;){metadata=await this.authorTurnOnce(metadata,request);if(metadata.last_author_result?.status==="completed")return metadata;request={...request,replayOnly:false,command:`${planInstructionSet.render(metadata,"continueAssignment",{command:request.command})}`};}}
  async syncReviewer(metadata){
    const store=this.storeProvider(),workspaceRoot=store.paths.workspace(metadata.idea_workspace_id).root,key=store.paths.planStorageKey(metadata.idea_workspace_id,metadata.plan_id);
    const reviewerRoot=await boundary.safeFile(workspaceRoot,`.plan-review/${key}`),source=store.paths.plan(metadata.idea_workspace_id,metadata.plan_id);
    await boundary.safeFile(workspaceRoot,path.relative(workspaceRoot,source.root).replace(/\\/g,"/"));
    await boundary.resetCopy(reviewerRoot,await boundary.artifacts(source.root,metadata,{source:true}));return reviewerRoot;
  }
  async reviewerTurn(metadata,command,{artifacts=null}={}){
    await this.assertCurrent(metadata,{allowFrozen:true});
    const previous=this.chainJob?.record?.checkpoint;
    if(previous?.kind==="PLAN_REVIEWER"&&previous.status==="completed"&&!previous.applied){
      const store=this.storeProvider(),key=store.paths.planStorageKey(metadata.idea_workspace_id,metadata.plan_id),root=await boundary.safeFile(store.paths.workspace(metadata.idea_workspace_id).root,`.plan-review/${key}`);
      if(!sameHashes(boundary.hashes(await boundary.snapshot(root)),previous.input_hashes)){
        await this.chainJob.save({checkpoint:{...previous,applied:true,status:"rejected"}});
        const error=new Error("Копия прежней проверки изменилась; её verdict не принят.");error.code="PLAN_REVIEW_CONTENT_CHANGED";throw error;
      }
    }
    const reviewerRoot=await this.syncReviewer(metadata),reviewed=await boundary.snapshot(reviewerRoot),prompt=await this.rolePrompt(metadata,"reviewer");
    const scope=artifacts||[...reviewed.keys()].filter(relative=>boundary.assignedDocument(relative));
    const mapOnly=scope.length===1&&scope[0]==="PLAN.json";
    command+=`${planInstructionSet.render(metadata,"reviewScope",{scope:scope.join(", "),only:mapOnly?planInstructionSet.part(metadata,"scopeOnly"):"",reviewDetails:planInstructionSet.part(metadata,mapOnly?"mapReview":"artifactReview")})}`;
    const result=await this.roleTurn({userRulesLocale:metadata.instruction_set?.locale,workspaceId:metadata.idea_workspace_id,operationId:`plan:${metadata.plan_id}`,threadId:metadata.reviewer_thread_id||null,onThreadCreated:async threadId=>{metadata=await this.update(metadata.idea_workspace_id,metadata.plan_id,{reviewer_thread_id:threadId});},title:`Plan ${metadata.profile} / reviewer`,kind:"PLAN_REVIEWER",stage:profileStage(metadata.profile),readOnly:true,transactionRoot:reviewerRoot,instructionRoot:this.promptLibrary.root,developerInstructions:prompt,text:`${planInstructionSet.render(metadata,"reviewerAssignment",{command,notes:JSON.stringify(metadata.normalization_notes||[])})}`,outputSchema:REVIEW_OUTPUT_SCHEMA,planInputHashes:boundary.hashes(reviewed)});
    const output=controlResult(result,"PLAN_REVIEWER");
    if(!output){await this.update(metadata.idea_workspace_id,metadata.plan_id,{last_reviewer_response:result,last_error:{code:"PLAN_CONTROL_UNCLEAR",message:"Ответ проверяющего сохранён, но verdict не указан."}});throw Object.assign(new Error("Ответ проверяющего не содержит pass/revise/blocked; результат не принят."),{code:"PLAN_CONTROL_UNCLEAR"});}
    await boundary.assertSnapshot(reviewerRoot,reviewed);await this.assertCurrent(metadata,{allowFrozen:true});
    const canonicalRoot=this.storeProvider().paths.plan(metadata.idea_workspace_id,metadata.plan_id).root;
    metadata=await this.update(metadata.idea_workspace_id,metadata.plan_id,async current=>{
      await boundary.assertFiles(canonicalRoot,reviewed);
      if(digest(JSON.stringify(current.normalization_notes||[]))!==digest(JSON.stringify(metadata.normalization_notes||[])))throw Object.assign(new Error("Пояснения проверяемого плана изменились."),{code:"PLAN_REVIEW_CONTENT_CHANGED"});
      return {reviewer_thread_id:result.threadId,last_reviewer_response:result,last_review:{...output,artifact_hashes:boundary.hashes(reviewed),reviewed_at:now(),normalization_notes_hash:digest(JSON.stringify(metadata.normalization_notes||[]))},last_error:null};
    });
    if(output.verdict==="blocked")throw Object.assign(new Error(output.summary||"Проверяющий сообщил о препятствии; принятие не выполнено."),{code:"PLAN_REVIEWER_BLOCKED"});return {metadata,review:output};
  }
  async assertReviewBytes(metadata,relatives){
    const root=this.storeProvider().paths.plan(metadata.idea_workspace_id,metadata.plan_id).root;
    if(metadata.last_review?.verdict!=="pass")throw new Error("An independent pass is required.");
    if(metadata.last_review.normalization_notes_hash&&metadata.last_review.normalization_notes_hash!==digest(JSON.stringify(metadata.normalization_notes||[])))throw Object.assign(new Error("Проверенные пояснения изменились до принятия."),{code:"PLAN_REVIEW_CONTENT_CHANGED"});
    for(const relative of relatives){const expected=metadata.last_review.artifact_hashes?.[relative];if(!expected||boundary.hash(await fs.readFile(await boundary.safeFile(root,relative)))!==expected){const error=new Error("Reviewed artifact changed before acceptance: "+relative);error.code="PLAN_REVIEW_CONTENT_CHANGED";throw error;}}
  }
  async reviewLoop(metadata,{label,allowed,validate}){
    let previousFormatError=null;
    for(;;){
      metadata=await this.normalizeDocuments(metadata,allowed);
      try{if(validate)await validate();}
      catch(error){const message=String(error?.message||error);if(previousFormatError===message&&metadata.last_write_observation?.changed?.length===0)throw Object.assign(new Error(`Исправление не изменило документ: ${message}. Черновик и ответ сохранены.`),{code:"PLAN_FORMAT_BLOCKED"});previousFormatError=message;metadata=await this.authorTurn(metadata,{allowed,command:planInstructionSet.render(metadata,"formatCorrection",{label,message})});continue;}
      const checked=await this.reviewerTurn(metadata,label,{artifacts:allowed});metadata=checked.metadata;
      if(checked.review.verdict==="pass")return metadata;
      metadata=await this.authorTurn(metadata,{allowed:correctionFiles(checked.review.issues,allowed),command:planInstructionSet.render(metadata,"reviewCorrection",{label,issues:JSON.stringify(checked.review.issues||[],null,2)})});
    }
  }
  async writeAndReviewGroups(metadata,paths,manifest){for(let index=0;index<metadata.groups.length;index+=1){const group=metadata.groups[index];if(group.status!=="accepted")metadata=await this.normalizeDocuments(metadata,[group.relative_path]);if(group.status==="accepted"&&(group.accepted_hash||metadata.artifact_hashes?.[group.relative_path])===boundary.hash(await fs.readFile(await boundary.safeFile(paths.root,group.relative_path))))continue;const groupFile=path.join(paths.root,...group.relative_path.split("/"));let readyForReview=false;try{validateGroup(await readJson(groupFile,null),manifest,group);readyForReview=true;}catch{}if(!readyForReview){const groups=metadata.groups.map((item,i)=>i===index?{...item,status:"working"}:item);metadata=await this.update(metadata.idea_workspace_id,metadata.plan_id,{state:PLAN_STATE.WRITING_GROUPS,current_operation:`write_group_${group.number}`,groups});metadata=await this.authorTurn(metadata,{allowed:[group.relative_path],command:`Fully prepare only group ${group.number} ${JSON.stringify(group.title)} in ${group.relative_path}. Preserve the ${metadata.profile} depth and the title/purpose from PLAN.json.`});}metadata=await this.update(metadata.idea_workspace_id,metadata.plan_id,{groups:metadata.groups.map((item,i)=>i===index?{...item,status:"reviewing",revision:Number(item.revision||0)+(readyForReview?0:1)}:item),state:PLAN_STATE.WRITING_GROUPS,current_operation:`review_group_${group.number}`});metadata=await this.reviewLoop(metadata,{label:`group ${group.number} in ${group.relative_path}`,allowed:[group.relative_path],validate:async()=>validateGroup(await readJson(groupFile,null),manifest,group)});metadata=await this.update(metadata.idea_workspace_id,metadata.plan_id,async current=>{await this.assertReviewBytes(current,[group.relative_path]);return {groups:current.groups.map((item,i)=>i===index?{...item,status:"accepted",accepted_hash:current.last_review.artifact_hashes[group.relative_path]}:item)};});}return metadata;}
  async reconcileMap(metadata,paths,manifest){const planned=validatePlan(await readJson(paths.plan,null),metadata.profile,manifest),previous=new Map(metadata.groups.map(item=>[item.relative_path,item])),desired=new Set(planned.map(item=>item.relative_path));for(const group of metadata.groups)if(!desired.has(group.relative_path)){const target=path.join(paths.root,...group.relative_path.split("/"));if(!inside(paths.groups,target))throw new Error("Unsafe plan group path during map reconciliation.");await fs.rm(target,{force:true});}const groups=[];for(const group of planned){const old=previous.get(group.relative_path),target=path.join(paths.root,...group.relative_path.split("/")),exists=await readText(target,null)!==null,changed=!old||!exists||old.number!==group.number||old.title!==group.title||old.purpose!==group.purpose||(old.status==="accepted"&&(old.accepted_hash||metadata.artifact_hashes?.[group.relative_path])!==boundary.hash(await fs.readFile(await boundary.safeFile(paths.root,group.relative_path))));if(!exists)await writeJsonAtomic(target,{schema_version:1,group_number:group.number,title:group.title,purpose:group.purpose,steps:[]});groups.push({...group,status:changed?"pending":old.status,accepted_hash:changed?null:old.accepted_hash,revision:Number(old?.revision||0)});}return this.update(metadata.idea_workspace_id,metadata.plan_id,{state:PLAN_STATE.REVIEWING_WHOLE,current_operation:"reconcile_map",groups});}
  async reviewWholePlan(metadata,paths,manifest){
    let previousFormatError=null;
    for(;;){
      const allowed=["PLAN.json",...metadata.groups.map(item=>item.relative_path)];
      metadata=await this.normalizeDocuments(metadata,allowed);
      let planned,problem=null;
      try{planned=validatePlanTopology(validatePlan(await readJson(paths.plan,null),metadata.profile,manifest),metadata.groups);for(const group of planned)validateGroup(await readJson(await boundary.safeFile(paths.root,group.relative_path),null),manifest,group);}
      catch(error){problem=error;}
      if(problem){const message=String(problem.message||problem);if(previousFormatError===message&&metadata.last_write_observation?.changed?.length===0)throw Object.assign(new Error(`Исправление whole PLAN не изменило документ: ${message}. Черновик сохранён.`),{code:"PLAN_FORMAT_BLOCKED"});previousFormatError=message;metadata=await this.authorTurn(metadata,{allowed,command:planInstructionSet.render(metadata,"wholeFormatCorrection",{message})});}
      else{
        const checked=await this.reviewerTurn(metadata,"the whole JSON plan: full coverage, consistency and no repeated design",{artifacts:allowed});metadata=checked.metadata;
        if(checked.review.verdict==="pass")return this.update(metadata.idea_workspace_id,metadata.plan_id,async current=>{
          const relatives=["PLAN.json",...planned.map(group=>group.relative_path)];await this.assertReviewBytes(current,relatives);
          return {accepted_artifact_hashes:Object.fromEntries(relatives.map(relative=>[relative,current.last_review.artifact_hashes[relative]])),groups:current.groups.map((item,index)=>({...item,title:planned[index].title,purpose:planned[index].purpose,status:"accepted"}))};
        });
        metadata=await this.authorTurn(metadata,{allowed:correctionFiles(checked.review.issues,allowed),command:planInstructionSet.render(metadata,"wholeReviewCorrection",{issues:JSON.stringify(checked.review.issues||[])})});
      }
      metadata=await this.normalizeDocuments(metadata,allowed);
      metadata=await this.reconcileMap(metadata,paths,manifest);
      metadata=await this.writeAndReviewGroups(metadata,paths,manifest);
      metadata=await this.update(metadata.idea_workspace_id,metadata.plan_id,{state:PLAN_STATE.REVIEWING_WHOLE,current_operation:"review_whole_plan"});
    }
  }
  async wholePlanAccepted(metadata,paths){
    const notes=metadata.normalization_notes||[];
    if(!metadata.accepted_artifact_hashes||!Array.isArray(notes)||notes.length||!metadata.groups?.length||metadata.groups.some(group=>group.status!=="accepted"))return false;
    for(const relative of ["PLAN.json",...metadata.groups.map(group=>group.relative_path)]){
      const actual=boundary.hash(await fs.readFile(await boundary.safeFile(paths.root,relative)));
      if(metadata.accepted_artifact_hashes[relative]!==actual)return false;
      const group=metadata.groups.find(item=>item.relative_path===relative);if(group&&group.accepted_hash!==actual)return false;
    }
    return true;
  }
  async run({workspaceId,planWorkspaceId,resume=false,queueNative=false}){
    await require("./deletion-fence").assertAccepting(this.storeProvider().paths.workspace(workspaceId).root);
    if(this.queueAdapter&&!this.queueAdapter.isNative())return this.queueAdapter.run(this,{workspaceId,planWorkspaceId,resume});
    if(queueNative&&!this.queueAdapter?.isNative())throw Object.assign(Error("Продолжение плана требует допуска сохранённого цикла."),{code:"CYCLE_LEASE_REQUIRED"});
    const store=this.storeProvider(),key=this.jobKey(store,workspaceId,planWorkspaceId);
    if([...this.jobs.values()].some(job=>(job.running||(job.planId!==planWorkspaceId&&["dispatching","running"].includes(job.record?.checkpoint?.status)))&&job.workspaceId===workspaceId&&path.resolve(job.store.paths.root).toLowerCase()===path.resolve(store.paths.root).toLowerCase()))throw Object.assign(new Error("Для этой идеи уже выполняется подготовка плана."),{code:"PLAN_OPERATION_BUSY"});
    const job=new PlanChainJob({store,workspaceId,planId:planWorkspaceId,projectPath:this.projectPath||null,chatService:this.chatService,turnAdapter:this.turnAdapter});
    job.running=true;job.settled=new Promise(resolve=>{job.settle=resolve;});this.jobs.set(key,job);const execution=Object.create(this);execution.chainJob=job;
    try{
      const accepted=await store.getOperation(workspaceId,job.operationId),settings=accepted?.assistant_settings;
      if(settings){
        const metadata=(await store.readPlanMetadataReadonly(workspaceId,planWorkspaceId))?.metadata;
        if(!metadata||metadata.profile!==settings.profile||(metadata.instruction_set_hash??null)!==(settings.instructionSet?.hash??null))throw Object.assign(Error('План привязан к другому набору инструкций.'),{code:'STALE_REVISION'});
        const prompts=await Promise.all(['author','reviewer'].map(role=>this.rolePrompt(metadata,role)));
        if(require('./assistant-work').hash(prompts)!==settings.promptHash)throw Object.assign(Error('Инструкции принятой подготовки плана изменились.'),{code:'STALE_REVISION'});
      }
      await job.begin({resume});const result=await execution.runPlan({workspaceId,planWorkspaceId});await job.boundary();await job.finish();return result;
    }
    catch(error){if(error.code!=="PLAN_CHECKPOINT_INVALID")await job.finish(error).catch(()=>{});throw error;}
    finally{job.running=false;job.settle();if(this.jobs.get(key)===job&&(!job.record||job.record.status==="COMMITTED"||job.record.status==="STOPPED"&&!["dispatching","running"].includes(job.record.checkpoint?.status)))this.jobs.delete(key);}
  }
  async runPlan({workspaceId,planWorkspaceId}){
    const store=this.storeProvider(),paths=store.paths.plan(workspaceId,planWorkspaceId);return withLock(`${paths.metadata}.run`,async()=>{let metadata=await readJson(paths.metadata,null);if(!metadata)throw new Error("PlanWorkspace was not found.");const inspected=await this.assertCurrent(metadata,{allowFrozen:true});if(inspected.fresh)metadata=inspected.metadata;if(metadata.state===PLAN_STATE.READY)return metadata;if(metadata.state===PLAN_STATE.STALE){if(metadata.state_before_stale===PLAN_STATE.READY)throw Object.assign(new Error("Технический источник изменился; завершённый старый план не принимается заново."),{code:"PLAN_SOURCE_STALE"});metadata={...metadata,state:metadata.state_before_stale||PLAN_STATE.DRAFT};}const manifest=await readJson(paths.technicalManifest,null);
      try{metadata=await this.resumeAuthorAssignment(metadata);metadata=await this.normalizeDocuments(metadata,["PLAN.json","VERIFICATION_PLAN.json",...metadata.groups.filter(item=>item.status!=="accepted").map(item=>item.relative_path)]);if(!metadata.groups?.length){const parse=async()=>validatePlan(await readJson(paths.plan,null),metadata.profile,manifest);let groups=[],mapReady=false;try{groups=await parse();mapReady=groups.length>0;}catch{}if(!mapReady){metadata=await this.update(workspaceId,planWorkspaceId,{state:PLAN_STATE.MAPPING,current_operation:"analyze_and_write_map"});metadata=await this.authorTurn(metadata,{allowed:["PLAN.json"],command:`Perform three analytical passes and write the complete ${metadata.profile} map to PLAN.json. Do not create group documents yet.`});}metadata=await this.update(workspaceId,planWorkspaceId,{state:PLAN_STATE.REVIEWING_MAP,current_operation:"review_map",groups:[]});metadata=await this.reviewLoop(metadata,{label:"the complete PLAN.json map and its technical coverage",allowed:["PLAN.json"],validate:async()=>{groups=await parse();}});groups=await parse();for(const group of groups){const groupFile=path.join(paths.root,...group.relative_path.split("/"));if(await readText(groupFile,null)===null)await writeJsonAtomic(groupFile,{schema_version:1,group_number:group.number,title:group.title,purpose:group.purpose,steps:[]});}metadata=await this.update(workspaceId,planWorkspaceId,{groups:groups.map(item=>({...item,status:"pending",revision:0}))});}
        metadata=await this.writeAndReviewGroups(metadata,paths,manifest);
        if(!await this.wholePlanAccepted(metadata,paths)){metadata=await this.update(workspaceId,planWorkspaceId,{state:PLAN_STATE.REVIEWING_WHOLE,current_operation:"review_whole_plan"});metadata=await this.reviewWholePlan(metadata,paths,manifest);}const planArtifacts=["PLAN.json",...metadata.groups.map(item=>item.relative_path)];let verificationReady=false;try{validateVerification(await readJson(paths.verification,null),manifest);verificationReady=true;}catch{}metadata=await this.update(workspaceId,planWorkspaceId,{state:PLAN_STATE.WRITING_VERIFICATION,current_operation:verificationReady?"review_verification_plan":"write_verification_plan"});if(!verificationReady)metadata=await this.authorTurn(metadata,{allowed:["VERIFICATION_PLAN.json"],command:"Create VERIFICATION_PLAN.json containing only applicable final end-to-end checks after complete implementation. Do not add per-step checks. Explicitly state how to handle an unavailable runtime environment."});metadata=await this.reviewLoop(metadata,{label:"the separate final VERIFICATION_PLAN.json",allowed:["VERIFICATION_PLAN.json"],validate:async()=>validateVerification(await readJson(paths.verification,null),manifest)});
        const stepIndex=[];for(const group of metadata.groups){const document=await readJson(path.join(paths.root,...group.relative_path.split("/")),null);for(const step of document.steps)stepIndex.push({id:`${metadata.plan_id}-g${group.number}-s${step.number}`,group:group.number,step:Number(step.number),title:step.title,group_document:group.relative_path,hash:digest(JSON.stringify(step))});}const artifactHashes={};for(const relative of [...planArtifacts,"VERIFICATION_PLAN.json"])artifactHashes[relative]=digest(await readText(path.join(paths.root,...relative.split("/")),""));await this.assertCurrent(metadata,{allowFrozen:true});return this.update(workspaceId,planWorkspaceId,async current=>{
          await this.assertReviewBytes(current,["VERIFICATION_PLAN.json"]);
          for(const relative of planArtifacts)if(current.accepted_artifact_hashes?.[relative]!==artifactHashes[relative])throw new Error("Whole-plan accepted artifact changed: "+relative);
          for(const group of current.groups)if(group.accepted_hash!==artifactHashes[group.relative_path])throw new Error("Independently reviewed group changed: "+group.relative_path);
          for(const [relative,expected] of Object.entries(artifactHashes))if(boundary.hash(await fs.readFile(await boundary.safeFile(paths.root,relative)))!==expected)throw new Error("Accepted artifact changed before READY: "+relative);
          return {state:PLAN_STATE.READY,current_operation:null,accepted_at:now(),artifact_hashes:artifactHashes,step_index:stepIndex,groups:current.groups.map(item=>({...item,status:"accepted"})),last_error:null};
        });
      }catch(error){await this.update(workspaceId,planWorkspaceId,{...(error?.code==="PLAN_SOURCE_STALE"?stalePlan(metadata,null,now()):{state:error?.code?.includes("BLOCKED")?PLAN_STATE.BLOCKED:metadata.state}),last_error:{message:String(error?.message||error),code:error?.code||null,at:now()}}).catch(()=>{});throw error;}});
  }
  async createAndRun(payload){const created=await this.create(payload);return this.run({workspaceId:payload.workspaceId,planWorkspaceId:created.plan_id});}
  async view(workspaceId,planWorkspaceId){
    const store=this.storeProvider();let metadata=null;
    try{
      metadata=await planReader.readMetadata(store.paths,workspaceId,planWorkspaceId);if(!metadata)return null;
      const paths=store.paths.plan(workspaceId,planWorkspaceId),technicalManifest=await readJson(await boundary.safeFile(paths.root,"source/TECHNICAL_MANIFEST.json"),null);
      if(Number(metadata.schema_version)!==2)return {...metadata,state:PLAN_STATE.STALE,stale:true,legacy_format:true,current_operation:null,documents:[],technicalManifest,last_error:{code:"LEGACY_MARKDOWN_PLAN",message:"Этот план создан в заменённом Markdown-формате. Создайте новую JSON-ветку плана.",at:metadata.updated_at||null}};
      const documents=[];
      for(const relative of ["PLAN.json",...metadata.groups.map(item=>item.relative_path),"VERIFICATION_PLAN.json"]){
        const content=await readText(await boundary.safeFile(paths.root,relative),null);if(content===null)continue;
        let data=null,error=null;try{data=JSON.parse(content);}catch(problem){error={code:"PLAN_DOCUMENT_JSON_INVALID",message:problem.message};}
        documents.push({relativePath:relative,title:path.basename(relative,".json").replace(/[_-]+/g," "),content,format:"json",data,error,sha256:sha256(content),revision:Number(metadata.artifact_revisions?.[relative]||1)});
      }
      if(!technicalManifest||!Array.isArray(technicalManifest.documents)||technicalManifest.documents.some(item=>!item||typeof item.relative_path!=="string"||!item.relative_path.startsWith("technical/")))throw Object.assign(new Error("Повреждён frozen manifest ветки плана."),{code:"PLAN_METADATA_INVALID"});
      for(const item of technicalManifest.documents)await boundary.safeFile(paths.root,"source/"+item.relative_path);
      const source=await this.sourceState(metadata),projected=source.fresh?source.metadata:{...stalePlan(source.metadata,source.technical),stale_reason:{...stalePlan(source.metadata,source.technical).stale_reason,code:source.reason}},documentErrors=documents.filter(item=>item.error).map(item=>({relative_path:item.relativePath,...item.error}));
      return {...projected,...(documentErrors.length?{state:PLAN_STATE.BLOCKED,last_error:documentErrors[0]}:{}),documents,technicalManifest,document_errors:documentErrors};
    }catch(error){if(!planReader.localDataError(error))throw error;return planReader.diagnostic(workspaceId,planWorkspaceId,error,metadata);}
  }
  async list(workspaceId){const store=this.storeProvider(),workspace=await store.getWorkspace(workspaceId),result=[];for(const idValue of workspace.metadata.plan_workspace_ids||[]){const value=await this.view(workspaceId,idValue);if(value)result.push(value);}return result;}
  async createImplementationPackage(workspaceId,planWorkspaceId){
    const store=this.storeProvider(),paths=store.paths.plan(workspaceId,planWorkspaceId);
    await store.getWorkspace(workspaceId);
    const metadata=await readJson(paths.metadata,null);
    if(!metadata||metadata.state!==PLAN_STATE.READY||metadata.stale)throw new Error("Create and accept a current plan before implementation.");
    const {technical}=await this.assertCurrent(metadata);await this.assertCurrent(metadata,{allowFrozen:true});
    const manifest=await readJson(paths.technicalManifest,null),captured=await boundary.artifacts(paths.root,metadata,{source:true});
    const relatives=["PLAN.json",...metadata.groups.map(group=>group.relative_path),"VERIFICATION_PLAN.json"],artifactHashes={};
    for(const relative of relatives){
      const bytes=captured.get(relative),expected=metadata.artifact_hashes?.[relative];
      if(!bytes||!expected||boundary.hash(bytes)!==expected)throw new Error("Accepted plan artifact changed: "+relative);
      artifactHashes[relative]=expected;
    }
    const indexed=[];
    for(const group of metadata.groups){
      const document=JSON.parse(captured.get(group.relative_path).toString("utf8"));validateGroup(document,manifest,group);
      for(const step of document.steps)indexed.push({id:metadata.plan_id+"-g"+group.number+"-s"+step.number,group:group.number,step:Number(step.number),title:step.title,group_document:group.relative_path,hash:digest(JSON.stringify(step))});
    }
    if(JSON.stringify(indexed)!==JSON.stringify(metadata.step_index))throw new Error("Accepted plan step index changed.");
    validatePlan(JSON.parse(captured.get("PLAN.json").toString("utf8")),metadata.profile,manifest);
    validateVerification(JSON.parse(captured.get("VERIFICATION_PLAN.json").toString("utf8")),manifest);
    const sourceIdeaHash=String(technical.source_idea?.artifact_hash||""),packagePolicy=manifest.delivery_policy===DELIVERY_POLICY?"technical-delivery-plan-v1":IMPLEMENTATION_PACKAGE_POLICY_VERSION;
    const packageId="impl-"+sha256(packagePolicy+"|"+metadata.plan_id+"|"+metadata.source_manifest_hash+"|"+sourceIdeaHash+"|"+JSON.stringify(artifactHashes)).slice(0,20);
    const packagePaths=store.paths.stageImplementationPackage(workspaceId,profileStage(metadata.profile),packageId);
    const workspaceRoot=store.paths.workspace(workspaceId).root;
    await boundary.safeFile(workspaceRoot,path.relative(workspaceRoot,packagePaths.root).replace(/\\/g,"/"));
    const contents=new Map(),documents=[];
    const add=(bytes,relative,canonical,purpose)=>{if(!bytes)throw new Error("Missing accepted artifact: "+relative);contents.set(relative,bytes);documents.push({relative_path:relative,title:path.basename(relative).replace(/[_-]+/g," "),purpose,size:bytes.length,content_hash:boundary.hash(bytes),canonical});};
    for(const item of manifest.documents){
      const full=item.relative_path;if(!full.startsWith("technical/"))throw new Error("Invalid frozen technical document: "+full);
      const relative=full.slice("technical/".length);
      if(!(manifest.delivery_policy===DELIVERY_POLICY?isDeliveryPath(relative):stageAllows(IDEA_STAGE.TECHNICAL,relative)))throw new Error("Invalid frozen technical document: "+full);
      const bytes=captured.get("source/"+full);if(!bytes||boundary.hash(bytes)!==item.content_hash)throw new Error("Frozen technical document changed: "+full);
      add(bytes,full,false,"Frozen technical source for implementation.");
    }
    add(captured.get("PLAN.json"),"plan/PLAN.json",true,"Accepted plan map and implementation order.");
    for(const group of metadata.groups)add(captured.get(group.relative_path),"plan/"+group.relative_path,false,"Accepted implementation group and its steps.");
    add(captured.get("VERIFICATION_PLAN.json"),"plan/VERIFICATION_PLAN.json",false,"Final checks after complete implementation.");
    const proposed={schema_version:2,document_policy:packagePolicy,package_id:packageId,storage_layout:1,storage_key:packageId,workspace_storage_key:store.paths.workspaceStorageKey(workspaceId),source_storage_key:"plan-"+metadata.profile+"-"+metadata.plan_id,documents_directory:"documents",idea_workspace_id:workspaceId,source_stage:profileStage(metadata.profile),source_revision:Number(metadata.source_technical_revision),plan_workspace_id:metadata.plan_id,plan_profile:metadata.profile,technical_workspace_id:metadata.technical_workspace_id,technical_revision:metadata.source_technical_revision,generation:technical.generation,check_id:metadata.source_technical_check_id,source_idea_hash:technical.source_idea?.artifact_hash||null,canonical_document:"plan/PLAN.json",canonical_hash:artifactHashes["PLAN.json"],step_index:indexed,technical_manifest_hash:metadata.source_manifest_hash,created_at:now(),documents};
    const verifyExisting=async()=>{
      const existing=await readJson(packagePaths.manifest,null);if(!existing)return null;
      if(existing.package_id!==packageId||JSON.stringify(existing.step_index)!==JSON.stringify(indexed)||existing.documents?.length!==documents.length)throw new Error("Existing implementation package is inconsistent.");
      for(const key of ["document_policy","idea_workspace_id","plan_workspace_id","plan_profile","source_stage","source_revision","technical_workspace_id","technical_revision","canonical_document","canonical_hash","technical_manifest_hash","documents_directory"]){if(existing[key]!==proposed[key])throw new Error("Existing implementation package identity changed: "+key);}
      const expected=new Map([...contents].map(([relative,bytes])=>["documents/"+relative,bytes]));await boundary.assertFiles(packagePaths.root,expected);
      for(const document of documents){const record=existing.documents.find(item=>item.relative_path===document.relative_path);if(record?.content_hash!==document.content_hash||record.size!==document.size)throw new Error("Existing package document manifest changed.");}
      return existing;
    };
    let actual=await verifyExisting(),temporary=null,publicationError=null;
    if(!actual){
      temporary=packagePaths.root+"."+process.pid+"."+crypto.randomBytes(4).toString("hex")+".tmp";
      await boundary.copyFiles(path.join(temporary,"documents"),contents);await writeJsonAtomic(path.join(temporary,"MANIFEST.json"),proposed);
    }
    try{
      await this.assertCurrent(metadata);
      await this.update(workspaceId,planWorkspaceId,async current=>{
        if(current.state!==PLAN_STATE.READY||current.stale||current.source_manifest_hash!==metadata.source_manifest_hash||JSON.stringify(current.artifact_hashes)!==JSON.stringify(metadata.artifact_hashes)||JSON.stringify(current.step_index)!==JSON.stringify(indexed))throw new Error("Accepted plan changed before publication.");
        await boundary.assertFiles(paths.root,captured);
        if(!actual){
          await fs.mkdir(path.dirname(packagePaths.root),{recursive:true});
          try{await fs.rename(temporary,packagePaths.root);temporary=null;actual=proposed;}
          catch(error){if(!["EEXIST","ENOTEMPTY"].includes(error.code))throw error;actual=await verifyExisting();if(!actual)throw error;}
        }
        const records=[...(current.implementation_packages||[])];
        if(!records.some(item=>item.package_id===packageId))records.push({package_id:packageId,source_stage:actual.source_stage,source_revision:Number(metadata.source_technical_revision),plan_workspace_id:metadata.plan_id,created_at:actual.created_at,chat_thread_ids:[],implementation_sessions:[]});
        return {implementation_packages:records};
      });
      return {...actual,package_root:packagePaths.root,manifest_path:packagePaths.manifest};
    }catch(error){publicationError=error;throw error;}
    finally{
      if(temporary){try{await boundary.snapshot(temporary);await fs.rm(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:100});}catch(error){if(!publicationError)throw error;publicationError.cleanup_error={code:error.code||null,message:String(error.message||error),path:temporary};}}
    }
  }
  async mutatePackage(workspaceId,planWorkspaceId,packageId,mutator){
    let result;await this.update(workspaceId,planWorkspaceId,current=>{
      const packages=[...(current.implementation_packages||[])],index=packages.findIndex(item=>item.package_id===packageId);
      if(index<0)throw new Error("Implementation package was not found.");
      packages[index]=mutator({...packages[index]})||packages[index];result=packages[index];return {implementation_packages:packages};
    });return result;
  }
  registerImplementationSession(workspaceId,planWorkspaceId,packageId,sessionId){return this.mutatePackage(workspaceId,planWorkspaceId,packageId,record=>{
    if((record.implementation_sessions||[]).some(item=>item.implementation_session_id===sessionId))return record;
    return {...record,implementation_sessions:[...(record.implementation_sessions||[]),{implementation_session_id:sessionId,created_at:now(),updated_at:now(),chat_thread_id:null,managed_task_id:null,last_destination:null}]};
  });}
  linkImplementationChat(workspaceId,planWorkspaceId,packageId,sessionId,threadId){return this.mutatePackage(workspaceId,planWorkspaceId,packageId,record=>({...record,chat_thread_ids:[...new Set([...(record.chat_thread_ids||[]),threadId])],implementation_sessions:(record.implementation_sessions||[]).map(item=>item.implementation_session_id===sessionId?{...item,chat_thread_id:threadId,last_destination:"chat",updated_at:now()}:item)}));}
  linkImplementationTask(workspaceId,planWorkspaceId,packageId,sessionId,taskId){return this.mutatePackage(workspaceId,planWorkspaceId,packageId,record=>({...record,implementation_sessions:(record.implementation_sessions||[]).map(item=>item.implementation_session_id===sessionId?{...item,managed_task_id:taskId,last_destination:"managed_task",updated_at:now()}:item)}));}
}

module.exports={PlanService,AUTHOR_OUTPUT_SCHEMA,REVIEW_OUTPUT_SCHEMA,validatePlan,validateGroup,validateVerification,validatePlanTopology,profileStage};
