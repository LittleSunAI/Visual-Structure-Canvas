"use strict";

const fs = require("node:fs/promises");
const nativeFs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const lockfile = require("proper-lockfile");
const {assertExpectedRevision} = require("./domain");
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {readBoundedBuffer,readNativeBytes,createNativeReadBudget}=require('../multi-project/bounded-file-read');
const {savedBriefText}=require('../multi-project/control-center-read-utils');

async function readJson(filePath, fallback = null) {
  try { return JSON.parse(await fs.readFile(filePath, "utf8")); }
  catch (error) { if (error?.code === "ENOENT") return fallback; throw error; }
}

async function replaceAtomic(temporary,filePath,{rename=fs.rename,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),retries=8,assertCurrent}={}){
  const transient=new Set(["EPERM","EACCES","EBUSY"]);
  for(let attempt=0;;attempt+=1){
    try{assertCurrent?.();await rename(temporary,filePath);return;}
    catch(error){if(!transient.has(error?.code)||attempt>=retries)throw error;await wait(Math.min(200,10*(2**attempt)));}
  }
}

async function writeJsonAtomic(filePath, value, {assertCurrent} = {}) {
  if(assertCurrent!==undefined&&typeof assertCurrent!=='function')throw new TypeError('Native publication guard must be a trusted synchronous callback.');
  await fs.mkdir(path.dirname(filePath), {recursive:true});
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {encoding:"utf8", flag:"wx"});
  try{await replaceAtomic(temporary,filePath,{assertCurrent});}catch(error){await fs.unlink(temporary).catch(()=>{});throw error;}
}

async function writeTextAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), {recursive:true});
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, String(value), {encoding:"utf8", flag:"wx"});
  try{await replaceAtomic(temporary,filePath);}catch(error){await fs.unlink(temporary).catch(()=>{});throw error;}
}

const projectionName = value => {
  const source=String(value ?? "");
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/u.test(source)&&source!=="."&&source!==".."?`${source}.json`:`id-${crypto.createHash("sha256").update(source).digest("hex")}.json`;
};

function findingReviewMarkdown(review, findings = []) {
  if (!review) return null;
  const byId=new Map(findings.map(item=>[item.findingId,item])),labels={fix:"Исправить","false-positive":"Ложное срабатывание",deferred:"Отложить",excluded:"Не исправлять в этой сессии","accepted-risk":"Принять риск","needs-decision":"Нужно решение"},lines=["# Согласование находок",""];
  for(const group of review.groups||[]){lines.push(`## ${group.title||group.key||group.groupId}`,"",`- Решение: ${labels[group.disposition]||group.disposition}`,`- Причина: ${group.reason||"не задана"}`,`- Защищённые пути: ${(group.protectedPaths||[]).join(", ")||"нет"}`,"");for(const id of group.findingIds||[])lines.push(`- ${byId.get(id)?.claim||id}`);lines.push("");}
  return `${lines.join("\n").trimEnd()}\n`;
}

function quickJournals(session){return Array.isArray(session.quickPassJournals)?session.quickPassJournals:session.quickPassJournal?[session.quickPassJournal]:null;}
function quickBeforeReference(session,ji,ri,journal,record){return 'quick-before:'+ji+':'+ri+':'+crypto.createHash('sha256').update(JSON.stringify([session.sessionId,session.revision,ji,ri,journal.pass,journal.generation,journal.scopeHash,journal.planHash,journal.grantId,journal.state,journal.updatedAt,record])).digest('hex');}
function quickRecordOwned(session,journal,record){return journal?.sessionId===session.sessionId&&Number.isSafeInteger(journal.pass)&&journal.pass>0&&record?.pass===journal.pass&&typeof journal.grantId==='string'&&record.grantId===journal.grantId&&typeof journal.scopeHash==='string'&&record.scopeHash===journal.scopeHash&&typeof record.path==='string'&&record.path.length>0&&record.path.length<=4096&&!path.isAbsolute(record.path)&&!/[\0\r\n:]/u.test(record.path)&&record.path.split(/[\\/]/u).every(p=>p&&p!=='.'&&p!=='..')&&/^[a-f0-9]{64}$/.test(record.beforeBlob||'')&&record.beforeHash===record.beforeBlob;}
function campaignRecordBound(session,record){const steps=(session.implementationPlan?.steps||[]).filter(step=>step.stepId===record?.stepId),v=record?.verification;return steps.length===1&&typeof record?.path==='string'&&record.path.length>0&&record.path.length<=4096&&!path.isAbsolute(record.path)&&!/[\0\r\n:]/u.test(record.path)&&record.path.split(/[\\/]/u).every(p=>p&&p!=='.'&&p!=='..')&&(steps[0].writeSet||[]).includes(record.path)&&Number.isSafeInteger(record.attempt)&&record.attempt>0&&Number.isSafeInteger(record.resultVersion)&&record.resultVersion>0&&v?.implementationStepId===record.stepId&&v.resultVersion===record.resultVersion&&v.execution?.completed===true&&Array.isArray(v.execution.mutations)&&(v.execution.mutations||[]).filter(m=>m?.path===record.path).length===1&&(v.execution.mutations||[]).some(m=>m?.path===record.path&&(m.afterHash??null)===(record.afterHash??null));}
function campaignAfterReference(session,index,record){return 'campaign-after:'+index+':'+crypto.createHash('sha256').update(JSON.stringify([session.sessionId,session.revision,index,record])).digest('hex');}
function specDocument(session,index){
 const set=session.fixSpecificationSet,id=Array.isArray(set?.order)?set.order[index]:null,steps=Array.isArray(session.implementationPlan?.steps)?session.implementationPlan.steps:[],matching=steps.filter(s=>s?.stepId===id);
 if(typeof id!=='string'||set.order.filter(v=>v===id).length!==1||matching.length!==1||!set.units||!Object.hasOwn(set.units,id))return null;
 const unit=set.units[id];if(!unit||typeof unit!=='object'||Array.isArray(unit))return null;
 const ref=unit.acceptedRef||unit.draftRef;if(!/^[a-f0-9]{64}$/.test(ref?.hash||''))return {id,step:matching[0],unit,ref:null,assignmentMatches:null,checked:false};
 let assignmentMatches=null,currentAssignment=null;try{currentAssignment=require('./fix-specification-service').stepAssignment(session,matching[0]);if(unit.assignment)assignmentMatches=JSON.stringify(unit.assignment)===JSON.stringify(currentAssignment);}catch{assignmentMatches=false;}
 return {id,step:matching[0],unit,ref,currentAssignment,assignmentMatches,checked:unit.state==='accepted'&&unit.acceptedRef?.hash===ref.hash&&unit.checkRef?.hash===ref.hash};
}
function specReference(session,index,doc){return 'check-spec:'+index+':'+crypto.createHash('sha256').update(JSON.stringify([session.projectId,session.sessionId,session.revision,session.fixSpecificationSet?.setId,session.fixSpecificationSet?.revision,index,doc.id,doc.unit,doc.step,doc.currentAssignment])).digest('hex');}
const COMPLETED_CENTER_ROLES=new Set(['project-check','check-advisor-preparation','check-advisor-findings-review','fix-analysis','fix-planning','checker','quick-check','scope-analysis','semantic-analysis','finding-grouping','fix-execution','step-check','visual-check','fix-specification-author','fix-specification-check','fix-specification-analyze','fix-specification-edit','fix-specification-set-check']);
class ProjectCheckStore {
  constructor({rootProvider, clock = () => new Date().toISOString(), removeTree = (target,options) => fs.rm(target,options), cleanupTimeoutMs = 2000} = {}) {
    if (typeof rootProvider !== "function") throw new Error("ProjectCheckStore requires rootProvider.");
    this.rootProvider = rootProvider;
    this.clock = clock;
    this.removeTree = removeTree;
    this.cleanupTimeoutMs = Math.max(1, Number(cleanupTimeoutMs) || 2000);
    this.queues = new Map();
  }

  async removeTreeBounded(target,options){
    let timer=null;
    const cleanup=Promise.resolve().then(()=>this.removeTree(target,options)).then(()=>({cleaned:true}),error=>({cleaned:false,error}));
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve({cleaned:false,error:Object.assign(new Error("Session cleanup did not finish before the recovery deadline."),{code:"SESSION_CLEANUP_TIMEOUT"})}),this.cleanupTimeoutMs);});
    const result=await Promise.race([cleanup,timeout]);
    if(timer)clearTimeout(timer);
    return result;
  }

  paths(projectRoot, sessionId = null) {
    const root = path.resolve(this.rootProvider(projectRoot));
    const sessions = path.join(root, "sessions");
    if (sessionId != null && !/^check-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(String(sessionId))) {
      throw Object.assign(new Error("Invalid project check session ID."), {code:"INVALID_PROJECT_CHECK_SESSION_ID"});
    }
    const session = sessionId ? path.join(sessions, String(sessionId)) : null;
    return {
      root, index:path.join(root, "INDEX.json"), recoveryAudit:path.join(root, "RECOVERY_AUDIT.jsonl"), cancellations:path.join(root,"cancelled-sessions"), cancellationFile:sessionId&&path.join(root,"cancelled-sessions",`${sessionId}.json`), sessions, session,
      sessionFile:session && path.join(session, "SESSION.json"), events:session && path.join(session, "EVENTS.jsonl"), blobs:session && path.join(session, "blobs"),
      scope:session && path.join(session, "scope"), checkers:session && path.join(session, "checkers"), criteria:session && path.join(session, "criteria"),
      findings:session && path.join(session, "findings"), evidence:session && path.join(session, "evidence"), grants:session && path.join(session, "grants"),
      analysis:session && path.join(session, "analysis"), campaign:session && path.join(session, "campaign"), reports:session && path.join(session, "reports"), chat:session && path.join(session, "chat"),
      contextDelivery:session && path.join(session, "context-delivery")
    };
  }

  async list(projectRoot) {
    const paths = this.paths(projectRoot);
    const index = await readJson(paths.index, {schemaVersion:1, revision:0, sessions:[]});
    return index.sessions || [];
  }

  async #readPassive(projectRoot,file,options={}){
    const root=this.paths(projectRoot).root,relative=path.relative(root,file);if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Project check source escaped its native store.');
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw new Error('Linked project check source is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,options);await check();return value;
  }

  async getReadonly(projectRoot,sessionId,{projectId,signal,maxBytes=4*1024*1024}={}){
    if(!projectId)throw new Error('Project check passive read requires its captured project identity.');
    const value=await this.#readPassive(projectRoot,this.paths(projectRoot,sessionId).sessionFile,{signal,maxBytes});
    if(value&&(value.projectId!==String(projectId)||value.sessionId!==String(sessionId)||![1,2].includes(value.schemaVersion)||!Number.isSafeInteger(value.revision)||value.revision<1))throw new Error('Project check session identity or schema is invalid.');return value;
  }
  async executionContextReadonly(projectRoot,{projectId,signal}={}){
    const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions');invariant(typeof projectId==='string'&&projectId,'TARGET_MISMATCH','Captured check project is required.');const value=await this.#readPassive(projectRoot,path.join(this.paths(projectRoot).root,'execution-context.json'),{signal,maxBytes:16384});if(!value)return null;
    const ref=value.reference;invariant(value.schemaVersion===1&&value.projectId===projectId&&Number.isSafeInteger(value.revision)&&value.revision>0&&ref&&['sessionId','operationId','commandId','sourceRoot','storeRoot'].every(key=>typeof ref[key]==='string'&&ref[key]&&ref[key].length<=1024)&&physicalPath(ref.sourceRoot)===physicalPath(projectRoot)&&physicalPath(ref.storeRoot)===physicalPath(this.paths(projectRoot).root),'TARGET_MISMATCH','Native check execution context changed.');this.paths(projectRoot,ref.sessionId);return value;
  }

  async readCycleReceiptReadonly(projectRoot,sessionId,operationId,{projectId,signal,maxBytes=128*1024}={}){
    if(!projectId||typeof operationId!=='string'||!operationId||operationId.length>1024)throw new TypeError('Exact check cycle identity is required.');
    const paths=this.paths(projectRoot,sessionId),name=crypto.createHash('sha256').update(operationId).digest('hex')+'.json';
    let value=await this.#readPassive(projectRoot,path.join(paths.root,'execution-cycles',sessionId,name),{signal,maxBytes});
    if(value===null)value=await this.#readPassive(projectRoot,path.join(paths.contextDelivery,'execution-cycles',name),{signal,maxBytes});
    if(value&&(value.schemaVersion!==1||value.projectId!==String(projectId)||value.sessionId!==sessionId||value.operationId!==operationId))throw new Error('Native check cycle identity changed.');return value;
  }

  async readCompletedAdvisorTurnReadonly(projectRoot,sessionId,identity,options={}){
    if(!['check-advisor-preparation','check-advisor-findings-review'].includes(identity?.role))throw Object.assign(Error('Exact native advisor identity is required.'),{code:'TARGET_MISMATCH'});
    return this.readCompletedRoleTurnReadonly(projectRoot,sessionId,identity,options);
  }
  async readCompletedRoleTurnReadonly(projectRoot,sessionId,identity,{projectId,signal}={}){
    const fail=(code,message)=>{throw Object.assign(Error(message),{code});},before=await this.getReadonly(projectRoot,sessionId,{projectId,signal}),{role,assignmentId,operationId,threadId,turnId}=identity||{};
    if(!COMPLETED_CENTER_ROLES.has(role)||![assignmentId,operationId,threadId,turnId].every(v=>typeof v==='string'&&v&&v.length<=250&&!/[\r\n\0]/u.test(v)))fail('TARGET_MISMATCH','Exact native advisor identity is required.');
    if(!(before?.commandIds||[]).includes(operationId))fail('CHECK_ADVISOR_RECEIPT_UNAVAILABLE','Advisor command was not committed in this exact session.');
    const receiptFile=path.join(this.paths(projectRoot,sessionId).contextDelivery,'turns',threadId,turnId+'.json');
    if(![threadId,turnId].every(v=>/^[A-Za-z0-9_-]{1,160}$/.test(v)))fail('TARGET_MISMATCH','Native advisor thread/turn path is invalid.');
    const delivery=await this.#readPassive(projectRoot,receiptFile,{signal,maxBytes:128*1024});
    const legacyAnalysis=role==='project-check'&&delivery&&((delivery.role==='semantic-analysis'&&assignmentId==='semantic-analysis-'+sessionId&&before.semanticBranches?.analysis?.threadId===threadId&&before.semanticBranches.analysis.turnId===turnId)||(delivery.role==='scope-analysis'&&assignmentId.startsWith('scope-analysis-')&&before.implementationMap?.analysis?.threadId===threadId&&before.implementationMap.analysis.turnId===turnId));
    if(!delivery||delivery.schemaVersion!=='ContextDeliveryReceipt.v1'||delivery.sessionId!==sessionId||delivery.role!==role&&!legacyAnalysis||delivery.assignmentId!==assignmentId||delivery.threadId!==threadId||delivery.turnId!==turnId)fail('CHECK_ADVISOR_RECEIPT_UNAVAILABLE','Advisor delivery was not recorded in this exact session.');
    const digest=crypto.createHash('sha256').update(JSON.stringify([role,assignmentId,operationId])).digest('hex'),saved=await this.#readPassive(projectRoot,path.join(this.paths(projectRoot,sessionId).contextDelivery,'active-turns',digest+'.json'),{signal,maxBytes:1024*1024}),turn=saved?.turn;
    if(!saved||saved.schemaVersion!==1||saved.role!==role||saved.assignmentId!==assignmentId||saved.operationId!==operationId||saved.state!=='completed'||saved.threadId!==threadId||saved.turnId!==turnId||turn?.threadId!==threadId||turn?.turnId!==turnId||turn.instructionDelivery?.ownerKind!=='project-check'||turn.instructionDelivery.ownerId!==sessionId||turn.instructionDelivery.role!==role||JSON.stringify(turn.instructionDelivery)!==JSON.stringify(delivery.instructionDelivery)||turn.modelId!==delivery.modelId||turn.reasoningEffort!==delivery.reasoningEffort)fail('CHECK_ADVISOR_RECEIPT_CHANGED','Advisor completed turn differs from its exact native delivery.');
    if(JSON.stringify(before)!==JSON.stringify(await this.getReadonly(projectRoot,sessionId,{projectId,signal})))fail('CENTER_READ_CHANGED','Advisor session changed during read.');
    return {role,deliveryRole:delivery.role,assignmentId,operationId,threadId,turnId,modelId:turn.modelId,reasoningEffort:turn.reasoningEffort,usage:turn.usage??null,instructionDelivery:turn.instructionDelivery,output:turn.structuredOutput??null,savedReply:{source:'native-completed-checkpoint',response:typeof turn.response==='string'?turn.response:null,messages:Array.isArray(turn.messages)?turn.messages:null,fullServerConversation:false},recordedAt:saved.completedAt??null,promptId:delivery.promptId??null,promptVersion:delivery.promptVersion??null,fullRequestCaptured:false};
  }

  // Enumerate bounded metadata, then read only the addressed checkpoint page.
  // No normal observation/list(), cache, layout initialization or recovery.
  async completedTurnsPageReadonly(projectRoot,sessionId,{projectId,signal,cursor=null,limit=2}={}){
    const budget=createNativeReadBudget(12*1024*1024),result=await budget.run(async()=>{
    const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('TARGET_MISMATCH','Invalid native completed-turn page size.');
    const pageSize=Math.min(limit,2),before=await this.getReadonly(projectRoot,sessionId,{projectId,signal}),directory=path.join(this.paths(projectRoot,sessionId).contextDelivery,'active-turns'),names=[],issues=[],items=[];
    if(!before)fail('CENTER_DETAIL_UNAVAILABLE','Native check owner is unavailable.');
    const directorySource=async()=>{let current=this.paths(projectRoot).root;for(const part of ['',...path.relative(current,directory).split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink())fail('TARGET_MISMATCH','Linked native check history is unavailable.');}const stat=await fs.stat(directory);if(!stat.isDirectory())fail('TARGET_MISMATCH','Native check history is not a directory.');return Object.fromEntries(['dev','ino','size','mtimeMs','ctimeMs'].map(key=>[key,stat[key]]));};
    let source;try{source=await directorySource();}catch(error){if(error.code==='ENOENT'&&cursor===null)return {items,cursor:null,coverage:{complete:false,code:'CHECK_COMPLETED_TURNS_NOT_RECORDED'}};throw error;}
    let limited=false,scannedEntries=0;const entries=await fs.opendir(directory,{bufferSize:1});try{for(let n=0;n<5001;n++){signal?.throwIfAborted();const entry=await entries.read();if(!entry)break;scannedEntries++;if(n===5000){limited=true;break;}if(entry.isFile()&&/^[a-f0-9]{64}\.json$/.test(entry.name))names.push(entry.name);else if(entry.isSymbolicLink())issues.push({code:'CHECK_COMPLETED_TURN_LINK_REJECTED'});}}finally{await entries.close();}
    names.sort();const sourceRevision=crypto.createHash('sha256').update(JSON.stringify([projectId,sessionId,this.paths(projectRoot).root,before,source,names,limited])).digest('hex');
    if(cursor!==null&&(!cursor||cursor.kind!=='native-check-completed-turns'||cursor.revision!==sourceRevision||cursor.pageSize!==pageSize||!Number.isSafeInteger(cursor.offset)||cursor.offset<1||cursor.offset>=names.length))fail('CENTER_READ_CHANGED','Native completed-turn cursor changed.');
    const offset=cursor?.offset??0,end=Math.min(names.length,offset+pageSize);
    for(const name of names.slice(offset,end)){
      try{
        const saved=await this.#readPassive(projectRoot,path.join(directory,name),{signal,maxBytes:1024*1024});if(!saved||saved.schemaVersion!==1)fail('CHECK_COMPLETED_TURN_INVALID','Native checkpoint schema is invalid.');
        const expected=crypto.createHash('sha256').update(JSON.stringify([saved.role,saved.assignmentId,saved.operationId])).digest('hex')+'.json';if(expected!==name)fail('TARGET_MISMATCH','Native checkpoint identity differs from its file.');
        if(saved.state!=='completed')continue;
        if(!COMPLETED_CENTER_ROLES.has(saved.role))fail('CHECK_COMPLETED_TURN_ROLE_UNKNOWN','Native role is not supported by this reader.');
        const receipt=await this.readCompletedRoleTurnReadonly(projectRoot,sessionId,saved,{projectId,signal});items.push(receipt);if(receipt.role!==receipt.deliveryRole)issues.push({code:'CHECK_LEGACY_NATIVE_ROLE_DIFFERS_FROM_DELIVERY'});
      }catch(error){if(signal?.aborted||['CENTER_READ_LIMIT','READ_LIMIT','CENTER_READ_CHANGED','READ_SOURCE_CHANGED'].includes(error.code))throw error;issues.push({code:error.code||'CHECK_COMPLETED_TURN_UNAVAILABLE'});}
    }
    if(JSON.stringify(source)!==JSON.stringify(await directorySource())||JSON.stringify(before)!==JSON.stringify(await this.getReadonly(projectRoot,sessionId,{projectId,signal})))fail('CENTER_READ_CHANGED','Native completed-turn source changed during read.');
    if(limited)issues.push({code:'CHECK_COMPLETED_TURN_DIRECTORY_LIMITED'});
    return {items,cursor:end<names.length?{kind:'native-check-completed-turns',revision:sourceRevision,pageSize,offset:end}:null,sourceRevision,scope:'saved-native-completed-role-results',coverage:{complete:!limited&&!issues.length,directoryLimited:limited,issues},scannedEntries,returnedCheckpoints:end-offset,fullServerConversation:false};
    });return {...result,readIo:budget.snapshot()};
  }

  async advisorTurnsReadonly(projectRoot,sessionId,options={}){return this.roleTurnsReadonly(projectRoot,sessionId,{...options,roles:['check-advisor-preparation','check-advisor-findings-review']});}
  async fixTurnsReadonly(projectRoot,sessionId,options={}){return this.roleTurnsReadonly(projectRoot,sessionId,{...options,roles:['fix-analysis','fix-planning']});}
  async roleTurnsReadonly(projectRoot,sessionId,{projectId,signal,roles}={}){
    if(!Array.isArray(roles)||!roles.length||roles.some(role=>!['check-advisor-preparation','check-advisor-findings-review','fix-analysis','fix-planning'].includes(role)))throw Object.assign(Error('Select existing native role histories.'),{code:'TARGET_MISMATCH'});
    const before=await this.getReadonly(projectRoot,sessionId,{projectId,signal}),directory=path.join(this.paths(projectRoot,sessionId).contextDelivery,'active-turns'),items=[],issues=[],names=[];
    let current=this.paths(projectRoot).root;for(const part of ['',...path.relative(current,directory).split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw Object.assign(Error('Linked advisor history is unavailable.'),{code:'TARGET_MISMATCH'});}catch(error){if(error.code==='ENOENT')return {items,coverage:{complete:false,code:'CHECK_ADVISOR_RECEIPT_UNAVAILABLE'}};throw error;}}
    const entries=await fs.opendir(directory,{bufferSize:1});try{for(let n=0;n<257;n++){signal?.throwIfAborted();const entry=await entries.read();if(!entry)break;if(n===256){issues.push({code:'CHECK_ADVISOR_HISTORY_LIMITED'});break;}if(entry.isFile()&&/^[a-f0-9]{64}\.json$/.test(entry.name))names.push(entry.name);}}finally{await entries.close();}
    for(const name of names.sort().slice(0,30)){
      const saved=await this.#readPassive(projectRoot,path.join(directory,name),{signal,maxBytes:1024*1024});if(!saved||!roles.includes(saved.role)||saved.state!=='completed')continue;
      const expected=crypto.createHash('sha256').update(JSON.stringify([saved.role,saved.assignmentId,saved.operationId])).digest('hex')+'.json';if(expected!==name)throw Object.assign(Error('Native advisor checkpoint name differs from its identity.'),{code:'TARGET_MISMATCH'});
      items.push(await (saved.role.startsWith('check-advisor-')?this.readCompletedAdvisorTurnReadonly(projectRoot,sessionId,saved,{projectId,signal}):this.readCompletedRoleTurnReadonly(projectRoot,sessionId,saved,{projectId,signal}))); 
    }
    if(names.length>30)issues.push({code:'CHECK_ADVISOR_HISTORY_LIMITED'});
    if(JSON.stringify(before)!==JSON.stringify(await this.getReadonly(projectRoot,sessionId,{projectId,signal})))throw Object.assign(Error('Native advisor history changed during read.'),{code:'CENTER_READ_CHANGED'});
    return {items,coverage:{complete:!issues.length,issues}};
  }

  async quickChangesPageReadonly(projectRoot,sessionId,{projectId,signal,cursor=null,limit=30}={}){
    const {savedPage,savedRevision}=require('../multi-project/control-center-read-utils'),session=await this.getReadonly(projectRoot,sessionId,{projectId,signal});if(!session)throw Object.assign(Error('Native check owner unavailable.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    if(session.mode!=='quick')return {applicable:false,page:null,journalCount:null,afterContentCaptured:false,coverage:{complete:false,code:'CHECK_STRUCTURED_CHANGE_RECEIPTS_NOT_CONNECTED'}};
    const journals=quickJournals(session),rows=[],issues=[];if(journals===null)issues.push({code:'CHECK_QUICK_CHANGE_JOURNALS_NOT_RECORDED'});
    for(const [ji,journal]of(journals||[]).entries()){if(!Array.isArray(journal?.records)){issues.push({code:'CHECK_QUICK_CHANGE_RECORDS_UNAVAILABLE'});continue;}for(const [ri,record]of journal.records.entries()){const bound=quickRecordOwned(session,journal,record);if(!bound)issues.push({code:'CHECK_QUICK_CHANGE_SUBJECT_UNVERIFIED'});rows.push({path:record?.path??null,pass:journal.pass??null,state:record?.state??null,journalState:journal.state??null,rollback:journal.rollback??null,deleted:record?.deleted===true,at:record?.at??journal.updatedAt??null,bound,beforeReference:bound?quickBeforeReference(session,ji,ri,journal,record):null,beforeHash:record?.beforeHash??null,afterHash:record?.afterHash??null,afterContentCaptured:false,generation:journal.generation??null,planHash:journal.planHash??null,journalUpdatedAt:journal.updatedAt??null,scopeHash:journal.scopeHash??null,grantId:journal.grantId??null});}}
    return {applicable:true,page:{...savedPage(rows,{section:'changes',list:'quick-pass-changes',cursor,limit},savedRevision(session)),...(journals===null||journals.some(j=>!Array.isArray(j?.records))?{total:null}:{})},journalCount:journals?.length??null,afterContentCaptured:false,scope:'saved-native-quick-pass-change-receipts',coverage:{complete:!issues.length,issues}};
  }
  async readQuickBeforeReadonly(projectRoot,sessionId,reference,{projectId,signal,expectedDocumentHash,maxBytes=1024*1024}={}){
    const fail=(code,message)=>{throw Object.assign(Error(message),{code});},match=/^quick-before:([0-9]{1,7}):([0-9]{1,7}):([a-f0-9]{64})$/.exec(String(reference));if(!match||!/^sha256:[a-f0-9]{64}$/.test(expectedDocumentHash||''))fail('TARGET_MISMATCH','Exact saved-before reference and hash required.');
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1024*1024)fail('TARGET_MISMATCH','Saved-before byte limit exceeds its owner bound.');
    const before=await this.getReadonly(projectRoot,sessionId,{projectId,signal}),ji=Number(match[1]),ri=Number(match[2]),journal=before&&quickJournals(before)?.[ji],record=journal?.records?.[ri];if(!before||before.mode!=='quick'||!quickRecordOwned(before,journal,record)||quickBeforeReference(before,ji,ri,journal,record)!==reference)fail('CENTER_READ_CHANGED','Selected native quick-change reference changed.');if(expectedDocumentHash!=='sha256:'+record.beforeHash)fail('CENTER_READ_CHANGED','Selected native before version changed.');
    return {reference,path:record.path,pass:journal.pass,preview:'saved-before-only',afterContentCaptured:false,...await this.#readChangeBlobReadonly(projectRoot,sessionId,before,record.beforeBlob,{projectId,signal,expectedDocumentHash,maxBytes,corruptCode:'CHECK_QUICK_BEFORE_CORRUPT'})};
  }
  async #readChangeBlobReadonly(projectRoot,sessionId,before,blobHash,{projectId,signal,expectedDocumentHash,maxBytes=1024*1024,corruptCode='CHECK_CHANGE_BLOB_CORRUPT'}){
    const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
    const paths=this.paths(projectRoot,sessionId),file=path.join(paths.blobs,blobHash),relative=path.relative(paths.root,file),key=v=>process.platform==='win32'?v.toLowerCase():v;
    const check=async()=>{const canonical=await fs.realpath(paths.root);let current=paths.root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(canonical,path.relative(paths.root,current))))fail('TARGET_MISMATCH','Linked native quick-change blob unavailable.');}};
    signal?.throwIfAborted();await check();const handle=await fs.open(file,'r');try{const initial=await handle.stat();if(!initial.isFile())fail('TARGET_MISMATCH','Saved-before body is not a file.');const bytes=await readBoundedBuffer(handle,{maxBytes,signal}),after=await handle.stat(),named=await fs.stat(file);await check();if(['dev','ino','size','mtimeMs','ctimeMs'].some(k=>initial[k]!==after[k]||after[k]!==named[k])||JSON.stringify(before)!==JSON.stringify(await this.getReadonly(projectRoot,sessionId,{projectId,signal})))fail('CENTER_READ_CHANGED','Native saved change body changed during read.');const sha256='sha256:'+crypto.createHash('sha256').update(bytes).digest('hex');if(sha256!==expectedDocumentHash)fail(corruptCode,'Native saved change checksum changed.');let text=null;if(!bytes.includes(0))try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{}return {kind:text===null?'binary':'text',size:bytes.length,text,sha256,currentSourceVerified:false};}finally{await handle.close();}
  }

  async campaignChangesPageReadonly(projectRoot,sessionId,{projectId,signal,cursor=null,limit=30}={}){
    const {savedPage,savedRevision}=require('../multi-project/control-center-read-utils'),session=await this.getReadonly(projectRoot,sessionId,{projectId,signal});if(!session||session.mode!=='structured')throw Object.assign(Error('Exact structured Check owner required.'),{code:'TARGET_MISMATCH'});
    const records=session.campaign?.mutationRecords,issues=[];if(!Array.isArray(records))issues.push({code:session.campaign?'CHECK_CAMPAIGN_MUTATIONS_NOT_RECORDED':'CHECK_CAMPAIGN_NOT_RECORDED'});
    const page=savedPage(records||[],{section:'changes',list:'campaign-records',cursor,limit},savedRevision(session));
    const items=page.items.map((record,i)=>{record=record&&typeof record==='object'?record:{};const index=(cursor?.offset??0)+i,bound=campaignRecordBound(session,record),step=bound?session.implementationPlan.steps.find(step=>step.stepId===record.stepId):null,afterBound=bound&&record.afterType==='file'&&/^[a-f0-9]{64}$/.test(record.afterBlobHash||'')&&record.afterBlobHash===record.afterHash;if(!bound)issues.push({code:'CHECK_CAMPAIGN_MUTATION_SUBJECT_UNVERIFIED'});return {record,stepTitle:step?.title??null,subjectVerified:bound,afterReference:afterBound?campaignAfterReference(session,index,record):null,afterHash:afterBound?record.afterHash:null,exactBeforeCaptured:false};});
    return {page:{...page,items,...(!Array.isArray(records)?{total:null}:{})},campaignState:session.campaign?.state??null,scope:'saved-native-campaign-step-mutations',completeMutationInventory:false,coverage:{complete:!issues.length,issues}};
  }
  async readCampaignAfterReadonly(projectRoot,sessionId,reference,{projectId,signal,expectedDocumentHash}={}){
    const m=/^campaign-after:([0-9]{1,7}):([a-f0-9]{64})$/.exec(String(reference)),before=await this.getReadonly(projectRoot,sessionId,{projectId,signal}),index=Number(m?.[1]),record=m&&before?.campaign?.mutationRecords?.[index];if(!m||before?.mode!=='structured'||!campaignRecordBound(before,record)||record.afterType!=='file'||!/^[a-f0-9]{64}$/.test(record.afterBlobHash||'')||record.afterBlobHash!==record.afterHash||expectedDocumentHash!=='sha256:'+record.afterHash||campaignAfterReference(before,index,record)!==reference)throw Object.assign(Error('Exact saved campaign result reference changed.'),{code:'CENTER_READ_CHANGED'});
    return {reference,path:record.path,stepId:record.stepId,attempt:record.attempt,resultVersion:record.resultVersion,preview:'saved-campaign-after',exactBeforeCaptured:false,...await this.#readChangeBlobReadonly(projectRoot,sessionId,before,record.afterBlobHash,{projectId,signal,expectedDocumentHash,corruptCode:'CHECK_CAMPAIGN_AFTER_CORRUPT'})};
  }

  async fixSpecificationsPageReadonly(projectRoot,sessionId,{projectId,signal,cursor=null,limit=30}={}){
    const {savedPage,savedRevision,savedFields}=require('../multi-project/control-center-read-utils'),session=await this.getReadonly(projectRoot,sessionId,{projectId,signal});if(!session||session.mode!=='structured')throw Object.assign(Error('Exact structured Check owner required.'),{code:'TARGET_MISMATCH'});
    const set=session.fixSpecificationSet,order=Array.isArray(set?.order)?set.order:null,issues=[];if(!order)issues.push({code:'CHECK_SPECIFICATIONS_NOT_RECORDED'});
    const page=savedPage(order||[],{section:'work',list:'specifications',cursor,limit},savedRevision(session));
    const items=page.items.map((id,i)=>{const index=(cursor?.offset??0)+i,doc=specDocument(session,index);if(!doc){issues.push({code:'CHECK_SPECIFICATION_SUBJECT_UNVERIFIED'});return {stepId:id,subjectVerified:false,reference:null};}if(!['pending','checking','accepted'].includes(doc.unit.state))issues.push({code:'CHECK_SPECIFICATION_STATE_UNKNOWN'});if(!doc.ref&&doc.unit.state!=='pending')issues.push({code:'CHECK_SPECIFICATION_DOCUMENT_NOT_RECORDED'});if(doc.ref&&doc.assignmentMatches!==true)issues.push({code:doc.assignmentMatches===false?'CHECK_SPECIFICATION_ASSIGNMENT_CHANGED':'CHECK_SPECIFICATION_ASSIGNMENT_NOT_RECORDED'});return {stepId:doc.id,title:doc.step.title??null,state:doc.unit.state??null,writeSet:doc.step.writeSet??null,subjectVerified:true,assignmentMatches:doc.assignmentMatches,checked:doc.checked,reference:doc.ref?specReference(session,index,doc):null,hash:doc.ref?.hash??null,recordedAt:doc.ref?.at??null,receipt:doc.ref?.receipt??null,checkReceipt:doc.unit.checkRef?.receipt??null};});
    return {page:{...page,items,...(!order?{total:null}:{})},state:set?.state??null,consistencyEnabled:set?.consistencyEnabled??null,coverage:{complete:!issues.length,issues}};
  }
  async readFixSpecificationReadonly(projectRoot,sessionId,reference,{projectId,signal,expectedDocumentHash}={}){
    const m=/^check-spec:([0-9]{1,7}):([a-f0-9]{64})$/.exec(String(reference)),before=await this.getReadonly(projectRoot,sessionId,{projectId,signal}),index=Number(m?.[1]),doc=m&&before?.mode==='structured'?specDocument(before,index):null;
    if(!doc?.ref||specReference(before,index,doc)!==reference||expectedDocumentHash!=='sha256:'+doc.ref.hash)throw Object.assign(Error('Exact native specification reference changed.'),{code:'CENTER_READ_CHANGED'});
    return {reference,stepId:doc.id,title:doc.step.title??null,state:doc.unit.state??null,assignmentMatches:doc.assignmentMatches,checked:doc.checked,recordedAt:doc.ref.at??null,...await this.#readChangeBlobReadonly(projectRoot,sessionId,before,doc.ref.hash,{projectId,signal,expectedDocumentHash,corruptCode:'CHECK_SPECIFICATION_BLOB_CORRUPT'})};
  }

  async readEvidenceReadonly(projectRoot,sessionId,evidenceId,{projectId,signal,maxBytes=1024*1024}={}){
    if(typeof evidenceId!=='string'||!evidenceId||evidenceId.length>250||/[\r\n\0]/u.test(evidenceId))throw Object.assign(Error('Exact native evidence identity is required.'),{code:'TARGET_MISMATCH'});
    const before=await this.getReadonly(projectRoot,sessionId,{projectId,signal}),matches=(before?.evidence||[]).filter(item=>item.evidenceId===evidenceId);
    if(matches.length!==1)throw Object.assign(Error('Native evidence body is not recorded in this session.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    const inline=matches[0];
    if(['criterion-observation','source-observation','file-metadata','checker-model-observation'].includes(inline.type)&&!Object.hasOwn(inline,'blobHash')){
      const bytes=Buffer.from(JSON.stringify(inline),'utf8');if(!Number.isSafeInteger(maxBytes)||maxBytes<1||bytes.length>maxBytes)throw Object.assign(Error('Native observation exceeds the read budget.'),{code:'READ_LIMIT'});
      signal?.throwIfAborted();if(JSON.stringify(before)!==JSON.stringify(await this.getReadonly(projectRoot,sessionId,{projectId,signal})))throw Object.assign(Error('Native evidence owner changed during read.'),{code:'CENTER_READ_CHANGED'});signal?.throwIfAborted();
      return {evidenceId,kind:'native-check-observation',sha256:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex'),size:bytes.length,text:null,value:inline,preview:'saved-owner-record',currentSourceVerified:false};
    }
    if(!/^[a-f0-9]{64}$/u.test(inline.blobHash||''))throw Object.assign(Error('Native evidence body is not recorded in this session.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    const evidence=matches[0],paths=this.paths(projectRoot,sessionId),file=path.join(paths.blobs,evidence.blobHash),relative=path.relative(paths.root,file),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{const canonical=await fs.realpath(paths.root);let current=paths.root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(canonical,path.relative(paths.root,current))))throw Object.assign(Error('Linked native evidence body is unavailable.'),{code:'TARGET_MISMATCH'});}};
    signal?.throwIfAborted();await check();const handle=await fs.open(file,'r');
    try{const initial=await handle.stat(),bytes=await readBoundedBuffer(handle,{maxBytes,signal}),after=await handle.stat(),named=await fs.stat(file);await check();signal?.throwIfAborted();
      if(['dev','ino','size','mtimeMs','ctimeMs'].some(field=>initial[field]!==after[field]||after[field]!==named[field]))throw Object.assign(Error('Native evidence source changed during read.'),{code:'CENTER_READ_CHANGED'});
      const sha256=crypto.createHash('sha256').update(bytes).digest('hex');if(sha256!==evidence.blobHash)throw Object.assign(Error('Evidence blob is corrupt.'),{code:'CORRUPT_EVIDENCE_BLOB'});
      if(JSON.stringify(before)!==JSON.stringify(await this.getReadonly(projectRoot,sessionId,{projectId,signal})))throw Object.assign(Error('Native evidence owner changed during read.'),{code:'CENTER_READ_CHANGED'});
      let text=null;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{}
      return {evidenceId,sha256:'sha256:'+sha256,size:bytes.length,text,preview:text===null?'unsupported-binary':'literal-text',currentSourceVerified:false};
    }finally{await handle.close();}
  }

  async eventsPageReadonly(projectRoot,sessionId,{projectId,signal,cursor=null,limit=30,maxBytes=2*1024*1024}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>2*1024*1024)throw Object.assign(Error('Invalid native check event page budget.'),{code:'CENTER_READ_LIMIT'});
    const owner=await this.getReadonly(projectRoot,sessionId,{projectId,signal});if(!owner)throw Object.assign(Error('Native check event owner is unavailable.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    const paths=this.paths(projectRoot,sessionId),relative=path.relative(paths.root,paths.events),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{const canonical=await fs.realpath(paths.root);let current=paths.root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(canonical,path.relative(paths.root,current))))throw Object.assign(Error('Linked native check journal is unavailable.'),{code:'TARGET_MISMATCH'});}};
    let handle;signal?.throwIfAborted();try{await check();handle=await fs.open(paths.events,'r');}catch(error){if(error.code==='ENOENT'&&!cursor)return {items:[],cursor:null,total:null,sourceRevision:null,coverage:{complete:false,code:'CHECK_EVENTS_NOT_RECORDED'}};throw error;}
    try{
      const before=await handle.stat(),scope=crypto.createHash('sha256').update(JSON.stringify([key(await fs.realpath(paths.root)),projectId,sessionId])).digest('hex'),sourceRevision='sha256:'+crypto.createHash('sha256').update(JSON.stringify([scope,...['dev','ino','size','mtimeMs','ctimeMs'].map(field=>before[field])])).digest('hex');
      if(cursor!==null&&(!cursor||cursor.revision!==sourceRevision||cursor.scope!==scope||!Number.isSafeInteger(cursor.offset)||cursor.offset<1||cursor.offset>=before.size||!Number.isSafeInteger(cursor.sequence)||cursor.sequence<0))throw Object.assign(Error('Native check event cursor changed.'),{code:'CENTER_READ_CHANGED'});
      const start=cursor?.offset??0,items=[];let position=start,consumed=start,readBytes=0,sequence=cursor?.sequence??0,pending=Buffer.alloc(0);
      while(position<before.size&&items.length<limit&&readBytes<maxBytes){signal?.throwIfAborted();const buffer=Buffer.alloc(Math.min(65536,before.size-position,maxBytes-readBytes)),read=await readNativeBytes(handle,buffer,0,buffer.length,position);if(!read.bytesRead)throw Object.assign(Error('Native check events changed.'),{code:'CENTER_READ_CHANGED'});position+=read.bytesRead;readBytes+=read.bytesRead;pending=Buffer.concat([pending,buffer.subarray(0,read.bytesRead)]);let end;
        while(items.length<limit&&(end=pending.indexOf(10))>=0){const text=new TextDecoder('utf-8',{fatal:true}).decode(pending.subarray(0,end));consumed+=end+1;pending=pending.subarray(end+1);if(!text.trim())continue;let event;try{event=JSON.parse(text);}catch{throw Object.assign(Error('Native check event journal is corrupt.'),{code:'CHECK_EVENTS_CORRUPT'});}if(!event||typeof event.type!=='string'||typeof event.at!=='string'||!Number.isSafeInteger(event.sequence)||event.sequence<=sequence||!Number.isSafeInteger(event.revision)||event.revision<0)throw Object.assign(Error('Native check event schema/sequence is invalid.'),{code:'CHECK_EVENTS_CORRUPT'});sequence=event.sequence;items.push(event);}
      }
      if(items.length<limit&&position===before.size&&pending.length)throw Object.assign(Error('Native check event journal has an unfinished final row.'),{code:'CHECK_EVENTS_CORRUPT'});if(consumed===start&&position<before.size)throw Object.assign(Error('Native check event row exceeds its byte budget.'),{code:'CENTER_READ_LIMIT'});
      const after=await handle.stat(),named=await fs.stat(paths.events);await check();signal?.throwIfAborted();if(['dev','ino','size','mtimeMs','ctimeMs'].some(field=>before[field]!==after[field]||after[field]!==named[field])||JSON.stringify(owner)!==JSON.stringify(await this.getReadonly(projectRoot,sessionId,{projectId,signal})))throw Object.assign(Error('Native check event source changed.'),{code:'CENTER_READ_CHANGED'});
      const more=consumed<before.size,complete=start===0&&!more;return {items,cursor:more?{scope,revision:sourceRevision,offset:consumed,sequence}:null,total:complete?items.length:null,sourceRevision,readBytes,coverage:{complete,...(!complete?{code:'CHECK_EVENT_PAGE_ONLY'}:{})}};
    }finally{await handle.close();}
  }

  async listReadonly(projectRoot,{projectId,afterId=null,limit=30,signal}={}){
    if(!projectId||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('Project check passive page requires its project identity and a bounded limit.');if(afterId!==null)this.paths(projectRoot,afterId);
    const paths=this.paths(projectRoot),index=await this.#readPassive(projectRoot,paths.index,{signal});
    if(index===null){
      let handle,exists=false,empty=false;
      try{const stat=await fs.lstat(paths.sessions);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('Native check sessions namespace is unavailable.');exists=true;handle=await fs.opendir(paths.sessions);signal?.throwIfAborted();empty=await handle.read()===null;}
      catch(error){if(error.code!=='ENOENT')throw error;}finally{if(handle)await handle.close();}
      return {records:[],nextCursor:null,coverage:{complete:!exists||empty,storeAbsent:!exists,emptyDirectoryConfirmed:empty,issues:exists&&!empty?[{code:'CHECK_INDEX_MISSING'}]:[]}};
    }
    if(index.schemaVersion!==1||!Array.isArray(index.sessions))throw new Error('Project check index schema is invalid.');
    const issues=[],ids=[],seen=new Set();for(const entry of index.sessions){try{this.paths(projectRoot,entry.sessionId);if(!entry.sessionId||seen.has(entry.sessionId))throw new Error('Invalid indexed session.');seen.add(entry.sessionId);if(afterId===null||entry.sessionId>afterId)ids.push(entry.sessionId);}catch{issues.push({code:'CHECK_INDEX_ENTRY_INVALID'});}}
    ids.sort();const records=[];for(const sessionId of ids.slice(0,limit)){signal?.throwIfAborted();try{const session=await this.getReadonly(projectRoot,sessionId,{projectId,signal});if(!session)throw new Error('Indexed project check session is absent.');records.push({projectId:session.projectId,sessionId:session.sessionId,title:session.title,mode:session.mode,phase:session.phase,revision:session.revision,overviewBrief:{binding:{projectId:session.projectId,ownerType:'project-check',nativeKind:'check-session',ownerId:session.sessionId,revision:session.revision},assignment:savedBriefText(session.instruction),work:[],additionalWork:0,savedOnly:true,partial:false},createdAt:session.createdAt,updatedAt:session.updatedAt,resultStatus:session.result?.status??null,resultSummary:session.result?Object.fromEntries(['status','activeFindings','incompleteCriteria','gaps','unverifiedSteps'].filter(key=>session.result[key]!==undefined).map(key=>[key,session.result[key]])):null});}catch(error){if(signal?.aborted)throw error;issues.push({sessionId,code:'CHECK_SESSION_UNAVAILABLE'});}}
    return {records,nextCursor:ids.length>limit?ids[limit-1]:null,coverage:{complete:!issues.length,issues}};
  }

  async reconcileIndex(projectRoot) {
    const paths=this.paths(projectRoot);await fs.mkdir(paths.sessions,{recursive:true});
    const release=await lockfile.lock(paths.root,{realpath:false,retries:{retries:8,factor:1.5,minTimeout:10,maxTimeout:120}});
    try{
      await this.reconcileCancelledSessions(projectRoot,paths);
      const index=await readJson(paths.index,{schemaVersion:1,revision:0,sessions:[]}),sessions=[];
      for(const entry of await fs.readdir(paths.sessions,{withFileTypes:true})){
        if(!entry.isDirectory()||!/^check-[0-9a-f-]{36}$/iu.test(entry.name))continue;
        const session=await readJson(path.join(paths.sessions,entry.name,"SESSION.json"),null);if(!session)continue;
        sessions.push({sessionId:session.sessionId,title:session.title,mode:session.mode,phase:session.phase,revision:session.revision,updatedAt:session.updatedAt,result:session.result?.status||null,pendingKind:session.pendingRun?.kind||null,suspendedPhase:session.suspendedPhase||null,currentWork:session.currentWork||null,error:session.error||null});
      }
      sessions.sort((a,b)=>String(b.updatedAt||"").localeCompare(String(a.updatedAt||"")));
      const previous=JSON.stringify(index.sessions||[]),next=JSON.stringify(sessions);
      if(previous!==next){index.revision=Number(index.revision||0)+1;index.sessions=sessions;await writeJsonAtomic(paths.index,index);}
      return sessions;
    }finally{await release();}
  }

  async reconcileCancelledSessions(projectRoot,rootPaths=this.paths(projectRoot)){
    await fs.mkdir(rootPaths.cancellations,{recursive:true});
    const cleanups=[];
    for(const entry of await fs.readdir(rootPaths.cancellations,{withFileTypes:true})){
      if(!entry.isFile()||!/^check-[0-9a-f-]{36}\.json$/iu.test(entry.name))continue;
      const markerPath=path.join(rootPaths.cancellations,entry.name),marker=await readJson(markerPath,null),sessionId=entry.name.slice(0,-5);
      if(!marker||marker.sessionId!==sessionId||marker.restore?.verified!==true)continue;
      const sessionPaths=this.paths(projectRoot,sessionId);
      await fs.unlink(sessionPaths.sessionFile).catch(error=>{if(error?.code!=="ENOENT")throw error;});
      let committed=marker;
      if(marker.state!=="committed"){
        committed={...marker,state:"committed",recovered:true,committedAt:this.clock()};
        await this.appendEvent(rootPaths.recoveryAudit,{...committed,type:"session-cancel-committed",at:this.clock()});
        await writeJsonAtomic(markerPath,committed);
      }
      cleanups.push({sessionId,sessionPaths,markerPath,committed});
    }
    return Promise.all(cleanups.map(async({sessionId,sessionPaths,markerPath,committed})=>{
      try{
        const cleanup=await this.removeTreeBounded(sessionPaths.session,{recursive:true,force:true,maxRetries:1,retryDelay:50});
        if(!cleanup.cleaned)throw cleanup.error;
        await fs.unlink(markerPath).catch(error=>{if(error?.code!=="ENOENT")throw error;});
        return {sessionId,cleaned:true};
      }catch(error){
        const deferred={...committed,cleanupDeferred:true,cleanupError:{code:String(error?.code||"SESSION_CLEANUP_FAILED"),message:String(error?.message||error)},lastCleanupAttemptAt:this.clock()};
        await writeJsonAtomic(markerPath,deferred);return {sessionId,cleaned:false,error:deferred.cleanupError};
      }
    }));
  }

  async create(projectRoot, session, {assertCurrent} = {}) {
    assertCurrent?.();
    const paths = this.paths(projectRoot, session.sessionId);
    await fs.mkdir(paths.root, {recursive:true});
    const release = await lockfile.lock(paths.root, {realpath:false, retries:{retries:8, factor:1.5, minTimeout:10, maxTimeout:120}});
    try {
      await fs.mkdir(paths.blobs, {recursive:true});
      const existing = await readJson(paths.sessionFile, null);
      if (existing) throw Object.assign(new Error("Project check session already exists."), {code:"PROJECT_CHECK_EXISTS"});
      await writeJsonAtomic(paths.sessionFile, session,{assertCurrent});
      await this.writeProjection(paths, session);
      await this.appendEvent(paths.events, {sequence:1, at:this.clock(), type:"session-created", revision:session.revision, data:{mode:session.mode, scopeKind:session.scope.kind}});
      const rootPaths = this.paths(projectRoot);
      const index = await readJson(rootPaths.index, {schemaVersion:1, revision:0, sessions:[]});
      index.revision += 1;
      index.sessions = [{sessionId:session.sessionId, title:session.title, mode:session.mode, phase:session.phase, revision:session.revision, updatedAt:session.updatedAt}, ...(index.sessions || []).filter(item => item.sessionId !== session.sessionId)];
      await writeJsonAtomic(rootPaths.index, index);
      return session;
    } finally { await release(); }
  }

  async get(projectRoot, sessionId) {
    const session = await readJson(this.paths(projectRoot, sessionId).sessionFile, null);
    if (!session) throw Object.assign(new Error("Project check session not found."), {code:"PROJECT_CHECK_NOT_FOUND"});
    if (Number(session.schemaVersion) > 2) return {...session, readOnly:true};
    if (session.mode === "semantic") return {...session, effectiveMode:"quick", scopeStrategy:"semantic-parts", legacyMode:"semantic"};
    return session;
  }
  async migrate(projectRoot,sessionId){const paths=this.paths(projectRoot,sessionId);await fs.mkdir(paths.root,{recursive:true});const release=await lockfile.lock(paths.root,{realpath:false,retries:{retries:8,factor:1.5,minTimeout:10,maxTimeout:120}});try{const session=await readJson(paths.sessionFile,null);if(!session)return null;if(Number(session.schemaVersion||0)>=1)return session;await fs.copyFile(paths.sessionFile,`${paths.sessionFile}.v${Number(session.schemaVersion||0)}.backup`);const migrated={grants:[],criteria:[],findings:[],evidence:[],decisions:[],generation:0,commandIds:[],...session,schemaVersion:1,migratedAt:this.clock()};await writeJsonAtomic(paths.sessionFile,migrated);await this.appendEvent(paths.events,{sequence:Number(migrated.eventSequence||0)+1,at:this.clock(),type:"schema-migrated",revision:migrated.revision||0,data:{from:Number(session.schemaVersion||0),to:1}});return migrated;}finally{await release();}}

  async update(projectRoot, sessionId, {expectedRevision = null, commandId, type, data = null, assertCurrent}, updater) {
    if (!String(commandId || "").trim()) throw Object.assign(new Error("commandId is required."), {code:"INVALID_PROJECT_CHECK_COMMAND"});
    const key = `${path.resolve(projectRoot)}\0${sessionId}`;
    const previous = this.queues.get(key) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      const paths = this.paths(projectRoot, sessionId);
      await fs.mkdir(paths.root, {recursive:true});
      const release = await lockfile.lock(paths.root, {realpath:false, retries:{retries:8, factor:1.5, minTimeout:10, maxTimeout:120}});
      try {
        const session = await this.get(projectRoot, sessionId);
        if ((session.commandIds || []).includes(commandId)) return session;
        if (session.readOnly) throw Object.assign(new Error("A newer project-check schema is read-only."), {code:"PROJECT_CHECK_READ_ONLY"});
        assertExpectedRevision(session, expectedRevision);
        const sequence = Number(session.eventSequence || 1) + 1;
        await this.appendEvent(paths.events, {sequence, at:this.clock(), type:`${type}-intent`, revision:session.revision, commandId, data});
        const next = await updater(structuredClone(session));
        next.revision = session.revision + 1;
        next.eventSequence = sequence + 1;
        next.updatedAt = this.clock();
        next.commandIds = [...(session.commandIds || []), commandId].slice(-256);
        await writeJsonAtomic(paths.sessionFile, next, {assertCurrent});
        await this.writeProjection(paths, next);
        await this.appendEvent(paths.events, {sequence:next.eventSequence, at:this.clock(), type:`${type}-committed`, revision:next.revision, commandId});
        await this.updateIndex(projectRoot, next);
        return next;
      } finally { await release(); }
    });
    this.queues.set(key, operation);
    try { return await operation; }
    finally { if (this.queues.get(key) === operation) this.queues.delete(key); }
  }

  async updateIndex(projectRoot, session) {
    const paths = this.paths(projectRoot);
    // Callers hold the project-checks root lock, so the session projection and
    // shared index advance as one serialized transaction.
    const index = await readJson(paths.index, {schemaVersion:1, revision:0, sessions:[]});
    index.revision += 1;
    const summary = {sessionId:session.sessionId, title:session.title, mode:session.mode, effectiveMode:session.mode==="semantic"?"quick":session.mode, scopeStrategy:session.scopeStrategy||(session.mode==="semantic"?"semantic-parts":"whole"), phase:session.phase, revision:session.revision, updatedAt:session.updatedAt, result:session.result?.status || null,pendingKind:session.pendingRun?.kind||null,suspendedPhase:session.suspendedPhase||null,currentWork:session.currentWork||null,error:session.error||null};
    index.sessions = [summary, ...(index.sessions || []).filter(item => item.sessionId !== session.sessionId)].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    await writeJsonAtomic(paths.index, index);
  }

  async appendEvent(filePath, event) {
    await fs.mkdir(path.dirname(filePath), {recursive:true});
    await fs.appendFile(filePath, `${JSON.stringify(event)}\n`, "utf8");
  }

  async putBlob(projectRoot, sessionId, content) {
    const value = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
    const hash = crypto.createHash("sha256").update(value).digest("hex");
    const target = path.join(this.paths(projectRoot, sessionId).blobs, hash);
    try { await fs.writeFile(target, value, {flag:"wx"}); } catch (error) { if (error?.code !== "EEXIST") throw error; }
    return {hash, size:value.length};
  }

  async putFileBlob(projectRoot,sessionId,sourcePath){
    const paths=this.paths(projectRoot,sessionId);await fs.mkdir(paths.blobs,{recursive:true});
    const temporary=path.join(paths.blobs,`.stream-${process.pid}-${crypto.randomUUID()}.tmp`),handle=await fs.open(temporary,"wx"),hash=crypto.createHash("sha256");let size=0;
    try{
      for await(const chunk of nativeFs.createReadStream(sourcePath)){const value=Buffer.from(chunk);hash.update(value);size+=value.length;await handle.write(value);}
    }catch(error){await handle.close().catch(()=>{});await fs.unlink(temporary).catch(()=>{});throw error;}
    await handle.sync();await handle.close();
    const digest=hash.digest("hex"),target=path.join(paths.blobs,digest);
    try{await fs.rename(temporary,target);}catch(error){const exists=await fs.stat(target).then(info=>info.isFile(),()=>false);if(!exists){await fs.unlink(temporary).catch(()=>{});throw error;}await fs.unlink(temporary).catch(()=>{});}
    const verify=crypto.createHash("sha256");for await(const chunk of nativeFs.createReadStream(target))verify.update(chunk);
    if(verify.digest("hex")!==digest)throw Object.assign(new Error("Streamed blob read-back failed."),{code:"CORRUPT_EVIDENCE_BLOB",expected:digest});
    return {hash:digest,size};
  }

  async readBlob(projectRoot, sessionId, hash) {
    if (!/^[a-f0-9]{64}$/u.test(String(hash || ""))) throw Object.assign(new Error("Invalid blob hash."), {code:"INVALID_BLOB_HASH"});
    const value = await fs.readFile(path.join(this.paths(projectRoot, sessionId).blobs, hash));
    const actual = crypto.createHash("sha256").update(value).digest("hex");
    if (actual !== hash) throw Object.assign(new Error("Evidence blob is corrupt."), {code:"CORRUPT_EVIDENCE_BLOB", expected:hash, actual});
    return value;
  }
  async deleteBlob(projectRoot, sessionId, hash) {
    if (!/^[a-f0-9]{64}$/u.test(String(hash || ""))) throw Object.assign(new Error("Invalid blob hash."), {code:"INVALID_BLOB_HASH"});
    await fs.unlink(path.join(this.paths(projectRoot, sessionId).blobs, hash)).catch(error => { if (error?.code !== "ENOENT") throw error; });
  }
  async writeQuickPassJournal(projectRoot, sessionId, journal) { await writeJsonAtomic(path.join(this.paths(projectRoot, sessionId).campaign, "QUICK_PASS_JOURNAL.json"), journal); }
  async readQuickPassJournal(projectRoot, sessionId) { return readJson(path.join(this.paths(projectRoot, sessionId).campaign, "QUICK_PASS_JOURNAL.json"), null); }
  async writeBaseline(projectRoot, sessionId, baseline) { await writeJsonAtomic(path.join(this.paths(projectRoot, sessionId).campaign, "BASELINE.json"), baseline); }
  async pruneStructured(projectRoot,sessionId){const paths=this.paths(projectRoot,sessionId);for(const target of [paths.findings,paths.analysis,paths.reports]){const relative=path.relative(paths.session,target);if(relative.startsWith("..")||path.isAbsolute(relative))throw Object.assign(new Error("Retention target escapes session."),{code:"INVALID_RETENTION_PATH"});await fs.rm(target,{recursive:true,force:true,maxRetries:3,retryDelay:20});}}

  async cancelSession(projectRoot, sessionId, {expectedRevision, commandId, restore, author}) {
    if (!String(commandId || "").trim()) throw Object.assign(new Error("commandId is required."), {code:"INVALID_PROJECT_CHECK_COMMAND"});
    const paths = this.paths(projectRoot, sessionId), release = await lockfile.lock(paths.root, {realpath:false, retries:{retries:8,factor:1.5,minTimeout:10,maxTimeout:120}});
    try {
      const session = await this.get(projectRoot, sessionId);
      assertExpectedRevision(session, expectedRevision);
      const base = {sessionId, projectId:session.projectId, commandId, author:String(author || "user"), restore, at:this.clock()};
      const workerWorkspaceRoot=path.join(paths.campaign,"workspaces"),workerWorkspacePresent=await fs.stat(workerWorkspaceRoot).then(info=>info.isDirectory(),error=>{if(error?.code==="ENOENT")return false;throw error;});
      if(restore?.verified!==true)throw Object.assign(new Error("A verified restore is required before session cancellation."),{code:"PROJECT_CHECK_CANCEL_RESTORE_UNVERIFIED"});
      await fs.mkdir(paths.cancellations,{recursive:true});
      await writeJsonAtomic(paths.cancellationFile,{...base,state:"prepared"});
      await this.appendEvent(paths.recoveryAudit, {...base,type:"session-cancel-intent"});
      await fs.unlink(paths.sessionFile).catch(error=>{if(error?.code!=="ENOENT")throw error;});
      const index = await readJson(paths.index, {schemaVersion:1,revision:0,sessions:[]});
      index.revision += 1; index.sessions = (index.sessions || []).filter(item=>item.sessionId!==sessionId);
      await writeJsonAtomic(paths.index,index);
      const marker = {...base,type:"session-cancel-committed",at:this.clock()};
      await this.appendEvent(paths.recoveryAudit, marker);
      await writeJsonAtomic(paths.cancellationFile,{...base,state:"committed",committedAt:marker.at});
      let cleanupDeferred=workerWorkspacePresent,cleanupError=workerWorkspacePresent?{code:"WORKER_WORKSPACE_CLEANUP_DEFERRED",message:"Worker workspace cleanup is deferred until recovery, after worker processes have released Windows file handles."}:null;
      if(!cleanupDeferred){
        try{const cleanup=await this.removeTreeBounded(paths.session,{recursive:true,force:true,maxRetries:1,retryDelay:50});if(!cleanup.cleaned)throw cleanup.error;await fs.unlink(paths.cancellationFile).catch(error=>{if(error?.code!=="ENOENT")throw error;});}
        catch(error){cleanupDeferred=true;cleanupError={code:String(error?.code||"SESSION_CLEANUP_FAILED"),message:String(error?.message||error)};}
      }
      if(cleanupDeferred)await writeJsonAtomic(paths.cancellationFile,{...base,state:"committed",committedAt:marker.at,cleanupDeferred,cleanupError,lastCleanupAttemptAt:this.clock()});
      return {sessionId,cancelled:true,recoveryMarker:marker,cleanupDeferred,cleanupError};
    } finally { await release(); }
  }

  async cancellationReceipt(projectRoot,sessionId,commandId){
    const paths=this.paths(projectRoot,sessionId),marker=await readJson(paths.cancellationFile,null);
    const matches=value=>value?.sessionId===sessionId&&value.commandId===`${commandId}:commit`&&value.restore?.verified===true;
    if(marker?.state==="committed"&&matches(marker))return {sessionId,cancelled:true,recoveryMarker:marker,cleanupDeferred:marker.cleanupDeferred===true,cleanupError:marker.cleanupError||null};
    const source=await fs.readFile(paths.recoveryAudit,"utf8").catch(error=>error.code==="ENOENT"?"":Promise.reject(error)),lines=source.split(/\r?\n/u),records=[];
    for(let index=0;index<lines.length;index++){
      if(!lines[index].trim())continue;
      try{records.push(JSON.parse(lines[index]));}catch(error){if(index===lines.length-1&&!source.endsWith("\n"))break;throw error;}
    }
    const committed=records.findLast(value=>value.type==="session-cancel-committed"&&matches(value));
    if(!committed)return null;
    const remaining=await fs.stat(paths.session).then(()=>true,error=>error.code==="ENOENT"?false:Promise.reject(error));
    return {sessionId,cancelled:true,recoveryMarker:committed,cleanupDeferred:remaining,cleanupError:null};
  }

  async eventsFor(projectRoot, sessionId) {
    try {
      const source = await fs.readFile(this.paths(projectRoot, sessionId).events, "utf8");
      return source.split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
    } catch (error) { if (error?.code === "ENOENT") return []; throw error; }
  }

  async writeProjection(paths, session) {
    const singleton=async(filePath,value)=>{if(value===undefined||value===null)await fs.unlink(filePath).catch(error=>{if(error?.code!=="ENOENT")throw error;});else await writeJsonAtomic(filePath,value);};
    const textSingleton=async(filePath,value)=>{if(value===undefined||value===null)await fs.unlink(filePath).catch(error=>{if(error?.code!=="ENOENT")throw error;});else await writeTextAtomic(filePath,value);};
    const collection=async(directory,values,nameFor)=>{await fs.mkdir(directory,{recursive:true});const desired=new Map((values||[]).map(value=>[projectionName(nameFor(value)),value]));for(const entry of await fs.readdir(directory,{withFileTypes:true}))if(entry.isFile()&&entry.name.endsWith(".json")&&!desired.has(entry.name))await fs.unlink(path.join(directory,entry.name));await Promise.all([...desired].map(([name,value])=>writeJsonAtomic(path.join(directory,name),value)));};
    await Promise.all([
      singleton(path.join(paths.scope,"INPUT.json"),{instruction:session.instruction,instructionHash:session.instructionHash,setup:session.setup,scope:session.scope}),
      textSingleton(path.join(paths.scope,"CHECK_BRIEF.md"),session.checkBrief?.markdown),singleton(path.join(paths.scope,"CHECK_SETUP.json"),session.checkSetup),
      singleton(path.join(paths.scope,"INVENTORY.json"),session.inventory),singleton(path.join(paths.scope,"IMPLEMENTATION_MAP.json"),session.implementationMap),singleton(path.join(paths.scope,"SCOPE.json"),session.reviewedScope||session.scope),
      collection(paths.checkers,session.checkerSnapshots,checker=>checker.checkerId),collection(paths.criteria,session.criteria||session.criteriaPlan?.criteria,criterion=>`${criterion.checkerId}--${criterion.criterionId}`),collection(paths.findings,session.findings,finding=>finding.findingId),collection(paths.evidence,session.evidence,proof=>proof.evidenceId),collection(paths.grants,session.grants,grant=>grant.grantId),
      singleton(path.join(paths.analysis,"FINDING_REVIEW.json"),session.findingReview),textSingleton(path.join(paths.analysis,"FINDINGS_REVIEW.md"),findingReviewMarkdown(session.findingReview,session.findings)),singleton(path.join(paths.analysis,"FINDING_REVIEW_SNAPSHOT.json"),session.findingReviewSnapshot),singleton(path.join(paths.analysis,"FIX_ANALYSIS.json"),session.fixAnalysis),singleton(path.join(paths.analysis,"DECISIONS.json"),session.decisions),singleton(path.join(paths.analysis,"GLOBAL_PLAN.json"),session.fixPlan),
      singleton(path.join(paths.campaign,"CAMPAIGN.json"),session.campaign),singleton(path.join(paths.campaign,"PREFLIGHT.json"),session.baselinePreflight),singleton(path.join(paths.campaign,"BASELINE.json"),session.baseline),singleton(path.join(paths.campaign,"STEPS.json"),session.implementationPlan),singleton(path.join(paths.campaign,"QUICK_PASS_JOURNAL.json"),session.quickPassJournal),
      singleton(path.join(paths.reports,"FINAL.json"),session.report),singleton(path.join(paths.chat,"ADVISOR.json"),session.advisorConversation),singleton(path.join(paths.chat,"SESSION.json"),session.chatConversation||(session.quickSeries?{conversationId:session.quickSeries.conversationId,messages:session.quickSeries.messages||[]}:null))
    ]);
  }
}

module.exports = {ProjectCheckStore, readJson, writeJsonAtomic, replaceAtomic, projectionName, findingReviewMarkdown};
