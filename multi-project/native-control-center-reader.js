"use strict";

const {createNativeReadBudget}=require('./bounded-file-read');
const {mergeNativeExecutionRecords,localActivitySourceKnown,displayExecutionOwner}=require('./execution-records');
const {invariant}=require('./errors');
const {sectionExecutionTargets,nativeExecutionView}=require('./native-control-center-execution-view');
const {createHash}=require('node:crypto');
const CONTROL_ID_KEYS=['projectId','ownerType','ownerId','nativeKind','nativeProjectId','taskId','runId','jobId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','workspaceId','planId','planWorkspaceId'];
const controlIdentity=value=>CONTROL_ID_KEYS.map(key=>value[key]??null);
const controlContext=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch]);
const queueIdentity=value=>value?[value.projectId,value.ownerType,value.ownerId,value.jobId,value.attempt,value.revision,Object.entries(value.nativeRef||{}).sort(([a],[b])=>a.localeCompare(b))]:null;

// This is a native metadata binding, not permission to execute or read source.
// Domain commands still validate exact native ownership/claims at their writer.
function nativeScopeRootBinding(context){
 invariant(context&&['projectId','projectUuid','sourceRoot','workingRoot','canvasStoreRoot'].every(key=>typeof context[key]==='string'&&context[key].trim()===context[key]&&context[key].length>0&&context[key].length<=4096)&&['sourceRoot','workingRoot','canvasStoreRoot'].every(key=>require('node:path').isAbsolute(context[key])),'CENTER_SCOPE_BINDING_UNAVAILABLE','Native catalog root identity is unavailable.');
 return createHash('sha256').update(JSON.stringify([context.projectId,context.projectUuid,context.sourceRoot,context.workingRoot,context.canvasStoreRoot,context.canonicalStoreRoot??context.canvasStoreRoot,context.namespace??context.entry?.namespace??null])).digest('hex');
}
const scopeAuthorizationContext=context=>[nativeScopeRootBinding(context),...['contextEpoch','accessMode','accessRevision','policyRevision','status'].map(key=>context[key]??context.entry?.[key]??null)];
// A short-lived read model, not an execution owner or persistent task registry.
// Providers are native owner API calls and return only their thin saved cards.
class NativeControlCenterReader{
  constructor({catalog,providers,queue,admission,links=async()=>[],liveOwners=null,liveOwnerSources=null,localActivityOwnerTypes=null,accountSnapshotReadonly=null,scopeOwnedProjectIdsReadonly=null,scopeNativeInventoryReadonly=null,queueControls={},maxBytes=16*1024*1024,providerMaxBytes=1024*1024,concurrency=2}={}){
    invariant(catalog?.resolveReadonly&&queue?.snapshot&&admission?.snapshot&&providers&&typeof providers==='object','CENTER_READ_CONFIGURATION','Native read owners are required.');
    invariant(Number.isSafeInteger(concurrency)&&concurrency>=1&&concurrency<=4,'CENTER_READ_CONFIGURATION','Invalid read concurrency.');
    const localActivitySourceConnected=typeof liveOwners==='function'||liveOwnerSources!==null;liveOwners??=()=>[];
    invariant(liveOwnerSources===null||Array.isArray(liveOwnerSources)&&liveOwnerSources.length<=32&&liveOwnerSources.every(source=>source&&Array.isArray(source.ownerTypes)&&source.ownerTypes.length>0&&source.ownerTypes.length<=16&&source.ownerTypes.every(type=>typeof type==='string'&&type.length<=100)&&(source.nativeOwnerTypes===undefined||Array.isArray(source.nativeOwnerTypes)&&source.nativeOwnerTypes.length<=16&&source.nativeOwnerTypes.every(type=>typeof type==='string'&&type.length<=100))&&typeof source.read==='function'),'CENTER_READ_CONFIGURATION','Local activity sources need bounded trusted native owner callbacks.');
    invariant(localActivityOwnerTypes===null||Array.isArray(localActivityOwnerTypes)&&localActivityOwnerTypes.every(type=>typeof type==='string'),'CENTER_READ_CONFIGURATION','Local activity coverage needs native owner kinds.');
    invariant(accountSnapshotReadonly===null||typeof accountSnapshotReadonly==='function','CENTER_READ_CONFIGURATION','Account observation needs its native readonly owner API.');
    invariant(queueControls&&typeof queueControls==='object'&&Object.values(queueControls).every(adapter=>typeof adapter.detailExact==='function'&&typeof adapter.commandExact==='function'&&typeof adapter.findCommand==='function'),'CENTER_READ_CONFIGURATION','Addressed native queue controls are invalid.');
    invariant(scopeOwnedProjectIdsReadonly===null||typeof scopeOwnedProjectIdsReadonly==='function','CENTER_READ_CONFIGURATION','Scope membership needs its trusted readonly native owner API.');
    invariant(scopeNativeInventoryReadonly===null||typeof scopeNativeInventoryReadonly==='function','CENTER_READ_CONFIGURATION','Native scope inventory needs its trusted readonly owner callback.');
    Object.assign(this,{catalog,providers,queue,admission,links,liveOwners,liveOwnerSources,localActivitySourceConnected,localActivityOwnerTypes,accountSnapshotReadonly,scopeOwnedProjectIdsReadonly,scopeNativeInventoryReadonly,queueControls,maxBytes,providerMaxBytes,concurrency});
    this.frames=new WeakMap();
  }

  captureLocalActivityReadonly(ownerType=null,nativeKind=null){
    const owners=[],issues=[],sources=this.liveOwnerSources??[{ownerTypes:this.localActivityOwnerTypes||[],read:this.liveOwners}];
    for(const source of sources){
      if(ownerType&&source.ownerTypes.length&&!source.ownerTypes.some(type=>type===ownerType||type.startsWith(ownerType+':')&&(!nativeKind||type===ownerType+':'+nativeKind)))continue;
      try{
        const allowedNativeTypes=source.nativeOwnerTypes??(this.liveOwnerSources===null?[]:source.ownerTypes.map(type=>type.split(':')[0]));
        const rows=source.read();if(rows&&typeof rows.then==='function'){Promise.resolve(rows).catch(()=>{});throw Object.assign(Error('Local native activity must be synchronous.'),{code:'CENTER_PROVIDER_INVALID'});}
        invariant(Array.isArray(rows)&&rows.length<=4096,'CENTER_READ_LIMIT','Native local activity rows exceed their bound.');
        invariant(rows.every(row=>row&&typeof row.projectId==='string'&&row.projectId.length>0&&row.projectId.length<=250&&typeof row.ownerType==='string'&&typeof row.ownerId==='string'&&row.ownerId.length>0&&row.ownerId.length<=1024&&['running','pausing'].includes(row.status)&&(!allowedNativeTypes.length||allowedNativeTypes.includes(row.ownerType))),'CENTER_PROVIDER_INVALID','Native local activity has invalid or foreign owner fields.');
        invariant(Buffer.byteLength(JSON.stringify(rows))<=1024*1024&&owners.length+rows.length<=8192,'CENTER_READ_LIMIT','Native local activity exceeds its byte/row bound.');owners.push(...rows);
      }catch(error){for(const type of source.ownerTypes.length?source.ownerTypes:[ownerType])issues.push({ownerType:type?.split(':')[0]??null,nativeKind:type?.includes(':')?type.slice(type.indexOf(':')+1):null,complete:false,code:'CENTER_LOCAL_ACTIVITY_UNAVAILABLE',causeCode:typeof error?.code==='string'?error.code.slice(0,100):null});}
    }
    return {owners,issues,coverage:{connected:this.localActivitySourceConnected,ownerTypes:this.liveOwnerSources?this.liveOwnerSources.flatMap(source=>source.ownerTypes):this.localActivityOwnerTypes,issues}};
  }

  captureTargetActivityReadonly(ownerType,nativeKind,targets){
    const subjects=[{ownerType,nativeKind},...[...new Set(targets.map(ref=>ref.ownerType).filter(type=>type!==ownerType))].map(type=>({ownerType:type,nativeKind:type==='project-workflow'?'workflow-task':null}))],parts=subjects.map(subject=>this.captureLocalActivityReadonly(subject.ownerType,subject.nativeKind));
    const owners=[...new Map(parts.flatMap(part=>part.owners).map(owner=>[JSON.stringify(owner),owner])).values()],issues=parts.flatMap(part=>part.issues),coverage={connected:parts.every(part=>part.coverage.connected),ownerTypes:parts.some(part=>part.coverage.ownerTypes===null)?null:[...new Set(parts.flatMap(part=>part.coverage.ownerTypes||[]))],issues};
    return {owners,issues,coverage,known:subjects.every(subject=>localActivitySourceKnown(coverage,subject))};
  }

  async scopeFrameReadonly({projectIds=null,signal}={}){
    invariant(typeof this.catalog.listReadonly==='function'&&typeof this.scopeOwnedProjectIdsReadonly==='function','CENTER_SCOPE_UNAVAILABLE','Readonly native scope owners are not connected.');
    const valid=id=>typeof id==='string'&&id.trim()===id&&id.length>0&&id.length<=4096&&!/[\r\n\0]/u.test(id);
    invariant(projectIds===null||Array.isArray(projectIds)&&projectIds.length<=1000&&projectIds.every(valid)&&new Set(projectIds).size===projectIds.length,'CENTER_SCOPE_INVALID','Native scope needs bounded distinct catalog IDs.');
    return createNativeReadBudget(this.maxBytes).run(async()=>{
      signal?.throwIfAborted();const catalog=structuredClone(await this.catalog.listReadonly({signal}));
      invariant(Array.isArray(catalog)&&catalog.length<=1000&&catalog.every(row=>valid(row.projectId))&&new Set(catalog.map(row=>row.projectId)).size===catalog.length,'CENTER_READ_LIMIT','Native scope catalog is ambiguous or exceeds its bound.');
      const wanted=projectIds===null?catalog.map(row=>row.projectId).sort():[...projectIds].sort(),available=new Set(catalog.map(row=>row.projectId)),contexts=[],bindings=[],sources=[];let bytes=0;
      for(const projectId of wanted){
        signal?.throwIfAborted();
        try{
          invariant(available.has(projectId),'PROJECT_UNAVAILABLE','Scope project is unavailable.');
          const context=structuredClone(await this.catalog.resolveReadonly(projectId,{signal}));invariant(context.projectId===projectId,'TARGET_MISMATCH','Native scope resolved another catalog owner.');
          const auth=JSON.stringify(scopeAuthorizationContext(context)),binding=nativeScopeRootBinding(context),ids=await this.scopeOwnedProjectIdsReadonly(structuredClone(context),{signal});
          invariant(Array.isArray(ids)&&ids.length>0&&ids.length<=1000&&ids.every(valid)&&new Set(ids).size===ids.length&&ids.includes(projectId),'CENTER_SCOPE_BINDING_UNAVAILABLE','Native scope owner membership is incomplete.');
          const current=await this.catalog.resolveReadonly(projectId,{signal}),latest=await this.scopeOwnedProjectIdsReadonly(structuredClone(current),{signal});
          invariant(JSON.stringify(scopeAuthorizationContext(current))===auth&&Array.isArray(latest)&&JSON.stringify([...ids].sort())===JSON.stringify([...latest].sort()),'CENTER_READ_CHANGED','Native scope context or aliases changed during capture.');
          const thin={projectId,projectUuid:context.projectUuid,sourceRoot:context.sourceRoot,workingRoot:context.workingRoot,canvasStoreRoot:context.canvasStoreRoot,canonicalStoreRoot:context.canonicalStoreRoot??context.canvasStoreRoot,namespace:context.namespace??context.entry?.namespace??null,...Object.fromEntries(['contextEpoch','accessMode','accessRevision','policyRevision','status'].map(key=>[key,context[key]??context.entry?.[key]??null]))};
          bytes+=Buffer.byteLength(JSON.stringify(thin));invariant(bytes<=2*1024*1024&&bindings.length+ids.length<=1000,'CENTER_READ_LIMIT','Native scope context or membership exceeds its bound.');
          contexts.push(thin);bindings.push(...ids.map(id=>({projectId:id,catalogProjectId:projectId,binding})));sources.push({projectId,complete:true});
        }catch(error){
          if(signal?.aborted)throw error;if(['CENTER_READ_CHANGED','CENTER_READ_LIMIT','READ_LIMIT'].includes(error.code))throw error;
          sources.push({projectId,complete:false,code:typeof error.code==='string'&&/^[A-Z0-9_]{1,100}$/u.test(error.code)?error.code:'CENTER_SCOPE_BINDING_UNAVAILABLE'});
        }
      }
      const after=await this.catalog.listReadonly({signal});invariant(Array.isArray(after)&&after.length<=1000&&after.every(row=>valid(row.projectId))&&new Set(after.map(row=>row.projectId)).size===after.length,'CENTER_READ_CHANGED','Native scope catalog changed during capture.');
      const afterIds=after.map(row=>row.projectId).sort();
      invariant(projectIds!==null?wanted.every(id=>!available.has(id)||afterIds.includes(id)):JSON.stringify(afterIds)===JSON.stringify([...available].sort()),'CENTER_READ_CHANGED','Native scope catalog membership changed during capture.');
      const projectBindings=require('./tool-queue-store').scopeProjectBindings(bindings,'global',null);
      for(const context of contexts){
        const current=await this.catalog.resolveReadonly(context.projectId,{signal}),ids=await this.scopeOwnedProjectIdsReadonly(structuredClone(current),{signal}),expected=projectBindings.filter(row=>row.catalogProjectId===context.projectId).map(row=>row.projectId).sort();
        invariant(JSON.stringify(scopeAuthorizationContext(current))===JSON.stringify(scopeAuthorizationContext(context))&&Array.isArray(ids)&&JSON.stringify([...ids].sort())===JSON.stringify(expected),'CENTER_READ_CHANGED','Earlier native scope root changed while another project was read.');
      }
      const revision=createHash('sha256').update(JSON.stringify([contexts.map(scopeAuthorizationContext),projectBindings,sources])).digest('hex');
      signal?.throwIfAborted();return {schemaVersion:1,contexts,projectBindings,revision,coverage:{complete:sources.every(source=>source.complete),sources}};
    });
  }

  // Explicit scope preview only. Overview/detail task reads never scan every
  // accepted invocation. The callback is connected by Main to native owner APIs,
  // not renderer records, and must account for owners outside the shared queue.
  async scopeInventoryReadonly({scope='global',projectId=null,signal}={}){
    invariant(['global','project'].includes(scope)&&(scope==='global'?projectId===null:typeof projectId==='string'&&projectId.trim()===projectId&&projectId.length>0&&projectId.length<=4096&&!/[\r\n\0]/u.test(projectId)),'CENTER_SCOPE_INVALID','Exact global or catalog project scope is required.');
    invariant(typeof this.scopeNativeInventoryReadonly==='function','CENTER_SCOPE_UNAVAILABLE','Native full-scope inventory owner is not connected.');
    return createNativeReadBudget(this.maxBytes).run(async()=>{
      const {nativeScopeTarget,queueControlRevision}=require('./tool-queue-store');
      const frame=await this.scopeFrameReadonly({projectIds:scope==='global'?null:[projectId],signal}),projects=new Set(frame.projectBindings.map(row=>row.projectId));
      const snapshot=structuredClone(this.queue.snapshot({includeControlReceipts:false}));
      invariant(snapshot&&Number.isSafeInteger(snapshot.revision)&&snapshot.revision>=0&&Array.isArray(snapshot.jobs)&&snapshot.jobs.length<=100000,'CENTER_READ_LIMIT','Native scope queue snapshot is invalid or exceeds its scan bound.');
      const queueTargets=[],ids=new Set();let unboundQueueJobs=0;
      for(const job of snapshot.jobs){
        signal?.throwIfAborted();
        if(['completed','cancelled','error'].includes(job.state)&&!job.resourceLease)continue;
        if(!projects.has(job.projectId)){if(scope==='global')unboundQueueJobs++;continue;}
        invariant(queueTargets.length<10000&&typeof job.jobId==='string'&&job.jobId&&!ids.has(job.jobId),'CENTER_READ_LIMIT','Native scope queue identity is ambiguous or exceeds its bound.');ids.add(job.jobId);
        queueTargets.push({projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,commandId:job.commandId,jobId:job.jobId,attempt:job.attempt,nativeRef:structuredClone(job.nativeRef),revision:queueControlRevision(job)});
      }
      queueTargets.sort((a,b)=>a.jobId<b.jobId?-1:a.jobId>b.jobId?1:0);
      const inventory=async()=>{
        const value=structuredClone(await this.scopeNativeInventoryReadonly(structuredClone(frame),{scope,projectId,queueSnapshot:{...structuredClone(snapshot),jobs:snapshot.jobs.filter(job=>projects.has(job.projectId))},signal}));signal?.throwIfAborted();
        invariant(value&&Object.keys(value).length===2&&Object.hasOwn(value,'targets')&&Object.hasOwn(value,'coverage')&&Array.isArray(value.targets)&&value.targets.length<=1000&&typeof value.coverage?.complete==='boolean'&&Buffer.byteLength(JSON.stringify(value.coverage))<=128*1024,'CENTER_PROVIDER_INVALID','Native scope owner inventory or coverage is invalid.');
        const seen=new Set(),targets=value.targets.map(input=>{
          const target=nativeScopeTarget(input);
          invariant(Object.keys(input).length===(input.originalSubject===undefined?6:7)&&Object.keys(input).every(key=>['id','kind','projectId','ownerType','ownerId','reference','originalSubject'].includes(key))&&input.id===target.id&&!seen.has(target.id)&&projects.has(target.projectId),'TARGET_MISMATCH','Native scope target is duplicated, changed or outside its captured roots.');seen.add(target.id);return target;
        }).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
        invariant(Buffer.byteLength(JSON.stringify([targets,queueTargets,frame.projectBindings],null,2))<=2*1024*1024,'CENTER_READ_LIMIT','Native scope composition exceeds its byte budget.');
        return {targets,coverage:value.coverage};
      };
      const captured=await inventory(),rechecked=await inventory();
      invariant(JSON.stringify(captured)===JSON.stringify(rechecked),'CENTER_READ_CHANGED','Native accepted owner composition changed during scope preview.');
      const after=await this.scopeFrameReadonly({projectIds:scope==='global'?null:[projectId],signal});
      invariant(after.revision===frame.revision&&this.queue.snapshot({includeControlReceipts:false}).revision===snapshot.revision,'CENTER_READ_CHANGED','Native queue or scope root changed during preview.');
      const coverage={complete:frame.coverage.complete&&captured.coverage.complete&&unboundQueueJobs===0,sources:[{kind:'native-scope-roots',...frame.coverage},{kind:'native-scope-owners',...captured.coverage},{kind:'native-scope-queue',complete:unboundQueueJobs===0,unboundQueueJobs}]};
      const revision=createHash('sha256').update(JSON.stringify([scope,projectId,frame.revision,snapshot.revision,queueTargets,captured.targets,coverage])).digest('hex');
      signal?.throwIfAborted();return {schemaVersion:1,scope,projectId,revision,queueRevision:snapshot.revision,projectBindings:frame.projectBindings,queueTargets,targets:captured.targets,coverage};
    });
  }

  read(frame){
    invariant(frame&&typeof frame==='object'&&Array.isArray(frame.projects),'CENTER_READ_CONFIGURATION','Captured read frame is required.');
    if(!this.frames.has(frame))this.frames.set(frame,this.#collect(frame));
    return this.frames.get(frame);
  }

  async #collect(frame){
    const budget=createNativeReadBudget(this.maxBytes),signal=frame.signal,projects=structuredClone(frame.projects);
    const coverage=[],records=[],projectBindings=[],contexts=new Map();
    return budget.run(async()=>{
      // Validate each closed or open project's durable binding once. Failure is
      // isolated; neither runtime slots nor storage initialization are consulted.
      for(const project of projects){
        signal?.throwIfAborted();
        try{contexts.set(project.projectId,await this.catalog.resolveReadonly(project.projectId,{signal}));}
        catch(error){if(signal?.aborted)throw error;coverage.push({projectId:project.projectId,ownerType:null,complete:false,code:'CENTER_PROJECT_UNAVAILABLE'});}
      }
      const work=[];
      // Interleave projects so the first project's large histories do not consume
      // every read before another project's first section can be considered.
      for(const [ownerType,provider]of Object.entries(this.providers))for(const project of projects){const context=contexts.get(project.projectId);if(context)work.push({ownerType,provider,context});}
      let cursor=0;
      const worker=async()=>{while(cursor<work.length){
        signal?.throwIfAborted();const {ownerType,provider,context}=work[cursor++],sectionBudget=createNativeReadBudget(this.providerMaxBytes);
        try{
          const page=await sectionBudget.run(()=>provider.list(context,{signal,limit:30}));
          invariant(page&&Array.isArray(page.records)&&page.coverage&&typeof page.coverage.complete==='boolean','CENTER_PROVIDER_INVALID','Native owner page is invalid.');
          invariant(page.records.length<=100,'CENTER_READ_LIMIT','Native owner returned too many cards.');
          if(page.projectBindings){invariant(ownerType==='project-workflow'&&Array.isArray(page.projectBindings)&&page.projectBindings.length<=100&&page.projectBindings.every(binding=>binding.projectId===context.projectId),'CENTER_PROVIDER_INVALID','Native Workflow owner bindings are invalid.');projectBindings.push(...page.projectBindings);}
          let rejected=0;
          for(const record of page.records){
            if(record?.projectId!==context.projectId||record.ownerType!==ownerType||typeof record.ownerId!=='string'||!record.ownerId||typeof record.nativeKind!=='string'||Buffer.byteLength(JSON.stringify(record))>65536){rejected++;continue;}
            records.push(structuredClone(record));
          }
          coverage.push({projectId:context.projectId,ownerType,...page.coverage,complete:page.coverage.complete&&!rejected,nextCursor:page.nextCursor??null,hasMore:page.nextCursor!=null,...(rejected?{rejected}:{}),io:sectionBudget.snapshot()});
        }catch(error){if(signal?.aborted)throw error;coverage.push({projectId:context.projectId,ownerType,complete:false,code:error.code==='CENTER_READ_LIMIT'?'CENTER_READ_LIMIT':'CENTER_PROVIDER_UNAVAILABLE',io:sectionBudget.snapshot()});}
      }};
      await Promise.all(Array.from({length:Math.min(this.concurrency,work.length)},worker));signal?.throwIfAborted();
      // Capture actual execution once, after the native inventory reads. A saved
      // RUNNING state by itself never supplies liveness.
      const queueSnapshot=structuredClone(this.queue.snapshot({includeControlReceipts:false}));
      let verifiedLinks=[];try{const result=await this.links({records,contexts,queueSnapshot,signal});verifiedLinks=Array.isArray(result)?result:result.links;if(result.issues?.length)coverage.push({ownerType:'project-workflow',complete:false,code:'CENTER_PARENT_LINK_UNCONFIRMED',issues:result.issues});}catch(error){if(signal?.aborted)throw error;coverage.push({ownerType:null,complete:false,code:'CENTER_PARENT_LINK_UNAVAILABLE'});}
      signal?.throwIfAborted();
      const admissionSnapshot=structuredClone(frame.captureExecution?frame.captureExecution().capacity:this.admission.snapshot());
      const local=this.captureLocalActivityReadonly();coverage.push(...local.issues);
      const union=mergeNativeExecutionRecords({nativeRecords:records,queueSnapshot,admissionRequests:admissionSnapshot.requests,projectIds:projects.map(project=>project.projectId),projectBindings,verifiedLinks,liveOwners:local.owners,localActivityCoverage:local.coverage});
      return {...union,sourceCoverage:coverage,io:budget.snapshot(),capacity:admissionSnapshot};
    });
  }

  adapter(ownerType){
    return {...(this.queueControls[ownerType]?{findCommand:target=>this.findCommand(ownerType,target),command:target=>this.command(ownerType,target)}:{}),section:target=>this.section(ownerType,target),page:target=>this.page(ownerType,target),detail:target=>this.detail(ownerType,target),list:async request=>{
      const result=await this.read(request.readFrame);
      const sources=result.sourceCoverage.filter(section=>section.ownerType===null||section.ownerType===ownerType);
      return {records:result.records.filter(record=>record.ownerType===ownerType),coverage:{complete:!result.issues.length&&sources.every(section=>section.complete),sources,issues:result.issues,io:result.io}};
    }};
  }

  async section(ownerType,target){
    const provider=this.providers[ownerType];invariant(provider?.section,'CENTER_SECTION_UNAVAILABLE','Native owner has no addressed section reader.');
    return createNativeReadBudget(16*1024*1024).run(async()=>{
      const context=await this.catalog.resolveReadonly(target.projectId,{signal:target.signal});
      const value=await provider.section(context,target),{executionOwnerIds,nativeAdmissionFingerprint,executionChildTargets,executionChildCoverage,...visible}=value;
      if(['statistics','settings'].includes(target.section)){
        try{invariant(this.accountSnapshotReadonly,'CENTER_ACCOUNT_OBSERVATION_UNAVAILABLE','Native account observation is not connected.');const account=await this.accountSnapshotReadonly();invariant(account&&account.limits?.scope==='shared-provider-account'&&Buffer.byteLength(JSON.stringify(account))<=65536,'CENTER_ACCOUNT_OBSERVATION_UNAVAILABLE','Native account observation is invalid or too large.');visible.account=structuredClone(account);if(!account.limits.coverage?.complete)visible.coverage={...visible.coverage,complete:false,issues:[...(visible.coverage.issues||[]),{code:'CENTER_ACCOUNT_OBSERVATION_PARTIAL'}]};}
        catch(error){if(target.signal?.aborted)throw error;visible.account=null;visible.coverage={...visible.coverage,complete:false,issues:[...(visible.coverage.issues||[]),{code:'CENTER_ACCOUNT_OBSERVATION_UNAVAILABLE'}]};}
      }
      if(!['overview','settings'].includes(target.section))return visible;
      const targets=sectionExecutionTargets(value),local=this.captureTargetActivityReadonly(ownerType,value.nativeKind,targets);
      const execution=nativeExecutionView({projectId:context.projectId,targets,queueSnapshot:this.queue.snapshot({includeControlReceipts:false}),admissionSnapshot:this.admission.snapshot(),liveOwners:local.owners,localActivitySourceConnected:local.known});
      if(executionChildCoverage?.complete===false){if(execution.activeConfirmed===false)execution.activeConfirmed=null;execution.coverage={...execution.coverage,complete:false,issues:[...execution.coverage.issues,...executionChildCoverage.issues]};}
      return {...visible,execution:{...execution,coverage:{...execution.coverage,issues:[...execution.coverage.issues,...local.issues]}},coverage:{...visible.coverage,complete:visible.coverage.complete&&execution.coverage.complete&&local.issues.length===0,issues:[...(visible.coverage.issues||[]),...execution.coverage.issues,...local.issues]}};
    });
  }

  async page(ownerType,target){
    const provider=this.providers[ownerType];invariant(provider,'TARGET_MISMATCH','Native owner provider is unavailable.');
    const limit=target.limit??30;invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=100,'CENTER_READ_LIMIT','Invalid native source page limit.');
    const budget=createNativeReadBudget(this.providerMaxBytes);
    return budget.run(async()=>{
      const signal=target.signal,context=await this.catalog.resolveReadonly(target.projectId,{signal}),page=await provider.list(context,{signal,limit,afterId:target.cursor??null,scopeRef:target.scopeRef??null});
      signal?.throwIfAborted();invariant(page&&Array.isArray(page.records)&&page.records.length<=100&&typeof page.coverage?.complete==='boolean','CENTER_PROVIDER_INVALID','Native source page is invalid.');
      const queueSnapshot=structuredClone(this.queue.snapshot({includeControlReceipts:false})),admission=this.admission.snapshot(),keys=new Set(page.records.flatMap(record=>record.nativeTargets||[]).map(ref=>JSON.stringify([ref.projectId,ref.ownerType,ref.ownerId]))),matches=ref=>keys.has(JSON.stringify([ref.projectId,ref.ownerType,ref.ownerId]));
      const requests=admission.requests.filter(request=>matches(displayExecutionOwner(request)));
      const local=this.captureLocalActivityReadonly(ownerType);
      const result=mergeNativeExecutionRecords({nativeRecords:page.records,queueSnapshot:{...queueSnapshot,jobs:queueSnapshot.jobs.filter(matches)},admissionRequests:requests,projectIds:[context.projectId],projectBindings:page.projectBindings||[],liveOwners:local.owners.filter(matches),localActivityCoverage:local.coverage});
      return {records:result.records.filter(record=>record.ownerType===ownerType),nextCursor:page.nextCursor??null,coverage:{...page.coverage,complete:page.coverage.complete&&!result.issues.length&&!local.issues.length,issues:[...(page.coverage.issues||[]),...result.issues,...local.issues]},readIo:budget.snapshot()};
    });
  }

  async detail(ownerType,target){
    invariant(target?.nativeKind&&typeof target.ownerId==='string','TARGET_MISMATCH','Native kind and owner identity are required.');
    const budget=createNativeReadBudget(this.providers[ownerType]?.detail?this.maxBytes:this.providerMaxBytes);
    return budget.run(async()=>{
      const signal=target.signal,context=await this.catalog.resolveReadonly(target.projectId,{signal}),provider=this.providers[ownerType];
      invariant(provider,'TARGET_MISMATCH','Native owner provider is unavailable.');
      let cursor=null;const seen=new Set();
      for(let pageNumber=0;pageNumber<10;pageNumber++){
        signal?.throwIfAborted();const direct=provider.detail?await provider.detail(context,target):null,page=provider.detail?{records:direct?[direct]:[],nextCursor:null,projectBindings:direct?.nativeProjectId?[{projectId:context.projectId,nativeProjectId:direct.nativeProjectId}]:[],coverage:{complete:true,source:'exact-native-owner'}}:await provider.list(context,{signal,limit:30,afterId:cursor});
          const candidates=page.records.filter(row=>row.ownerId===target.ownerId&&row.nativeKind===target.nativeKind&&(target.nativeProjectId===undefined||row.nativeProjectId===target.nativeProjectId));
          invariant(candidates.length<=1,'TARGET_MISMATCH','Native project identity is ambiguous.');
          const record=candidates[0];
        if(record){
          const captured=target.readFrame?.captureExecution?.(),queueSnapshot=this.queue.snapshot({includeControlReceipts:false}),admissionSnapshot=captured?.capacity||this.admission.snapshot();
          const keys=new Set((record.nativeTargets||[]).map(ref=>JSON.stringify([ref.projectId,ref.ownerType,ref.ownerId]))),matches=ref=>keys.has(JSON.stringify([ref.projectId,ref.ownerType,ref.ownerId]));
          const requests=admissionSnapshot.requests.filter(request=>matches(displayExecutionOwner(request)));
          const local=this.captureTargetActivityReadonly(ownerType,record.nativeKind,record.nativeTargets||[]);
          const result=mergeNativeExecutionRecords({nativeRecords:[record],queueSnapshot:{...queueSnapshot,jobs:queueSnapshot.jobs.filter(matches)},admissionRequests:requests,projectIds:[context.projectId],projectBindings:page.projectBindings||[],liveOwners:local.owners.filter(matches),localActivityCoverage:local.coverage});
          const current=result.records.find(row=>row.ownerId===record.ownerId&&row.nativeKind===record.nativeKind&&(row.nativeProjectId??row.projectId)===(record.nativeProjectId??record.projectId));
          invariant(current,'TARGET_MISMATCH','Native task binding is unavailable.');
          if(!local.known&&current.execution.active===false){current.execution.active=null;current.execution.coverage={...current.execution.coverage,complete:false};if(current.status==='idle')current.status='unconfirmed';}
          if(record.executionChildCoverage?.complete===false){if(current.execution.active===false)current.execution.active=null;current.execution.coverage={...current.execution.coverage,complete:false,issues:record.executionChildCoverage.issues};if(current.status==='idle')current.status='unconfirmed';}
          delete current.executionChildTargets;delete current.executionChildCoverage;
          return this.#controlDetail(ownerType,context,{...current,sourceCoverage:{...page.coverage,complete:page.coverage.complete&&!local.issues.length,issues:[...(page.coverage.issues||[]),...local.issues]},readIo:budget.snapshot()});
        }
        if(page.nextCursor==null)break;const key=JSON.stringify(page.nextCursor);invariant(!seen.has(key),'CENTER_READ_LIMIT','Native page cursor did not advance.');seen.add(key);cursor=page.nextCursor;
      }
      throw Object.assign(new Error('Native task is not available in the bounded read scope.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    });
  }

  async #controlDetail(ownerType,context,current){
    const adapter=this.queueControls[ownerType];if(!adapter)return current;
    if(ownerType==='auxiliary'&&current.nativeKind!=='ordinary-library-cleanup')return {...current,allowedActions:[],controlUnavailable:'AUXILIARY_NATIVE_CONTROL_NOT_CONNECTED'};
    // Enable each native owner only after its mapping/CAS gate. Do not infer a
    // control from an admission row, a child, or an ambiguous queue association.
    if(ownerType==='project-workflow'&&current.parentControlled)return {...current,allowedActions:[],controlUnavailable:'PARENT_NATIVE_CONTROL_REQUIRED'};
    if(ownerType==='experimental-testing'&&(!['testing-task','testing-preparation'].includes(current.nativeKind)||!current.operationId||current.controlUnavailable))return {...current,allowedActions:[],controlUnavailable:current.controlUnavailable||'TESTING_SELECT_NATIVE_INVOCATION'};
    if(ownerType==='idea-architect'&&(!(current.nativeKind==='plan-chain'||current.nativeKind==='idea-operation'&&current.nativePhaseControl===true)||current.controlUnavailable))return {...current,allowedActions:[],controlUnavailable:current.controlUnavailable||'IDEA_NATIVE_CONTROL_NOT_CONNECTED'};
    const projectId=ownerType==='project-workflow'?current.nativeProjectId:context.projectId,jobs=current.execution?.queueJobs?.filter(job=>job.projectId===projectId&&job.ownerType===ownerType&&!['completed','cancelled','error'].includes(job.state))??[];
    const nativeVersion=Number.isSafeInteger(current.revision)&&current.revision>=0||typeof current.revision==='string'&&/^sha256:[a-f0-9]{64}$/u.test(current.revision);
    if(jobs.length!==1||!nativeVersion)return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_CONTROL_BASIS_UNAVAILABLE'};
    if(ownerType==='project-autotests'&&(!current.attemptId||jobs[0].nativeRef?.operationId!==current.attemptId||jobs[0].nativeRef?.runId!==current.runId))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_ATTEMPT_UNAVAILABLE'};
    const job=jobs[0];let exact;
    if(ownerType==='auxiliary'&&(job.ownerId!==current.ownerId||job.commandId!==current.operationId||job.nativeRef?.operationId!==current.operationId||job.nativeRef?.workspaceId!==current.workspaceId||Object.keys(job.nativeRef||{}).length!==2))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_LIBRARY_INVOCATION_UNAVAILABLE'};
    if(ownerType==='project-logging'&&(job.nativeRef?.operationId!==current.operationId||typeof job.nativeRef?.invocationId!=='string')||ownerType==='project-cleanup'&&(job.nativeRef?.sessionId!==current.sessionId||typeof job.nativeRef?.operationId!=='string'))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_INVOCATION_UNAVAILABLE'};
    if(ownerType==='implementation-map'&&(job.ownerId!=='implementation-map:'+current.sessionId||job.nativeRef?.sessionId!==current.sessionId))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_INVOCATION_UNAVAILABLE'};
    if(ownerType==='project-workflow'&&(job.ownerId!==current.runId||job.nativeRef?.runId!==current.runId||job.nativeRef?.taskId!==current.taskId))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_INVOCATION_UNAVAILABLE'};
    if(ownerType==='project-content'&&(job.ownerId!==current.operationId||job.nativeRef?.operationId!==current.operationId||job.nativeRef?.taskId!==current.taskId))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_INVOCATION_UNAVAILABLE'};
    if(ownerType==='experimental-testing'&&(job.ownerId!==current.nativeInvocationOwnerId||job.nativeRef?.operationId!==current.operationId||job.nativeRef?.taskId!==current.taskId||current.nativeKind==='testing-preparation'&&(current.taskId!==undefined||job.ownerId!=='preparation:'+context.projectId||Object.keys(job.nativeRef||{}).length!==1)))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_INVOCATION_UNAVAILABLE'};
    if(ownerType==='idea-architect'&&(job.ownerId!==(current.nativeKind==='plan-chain'?'plan:'+current.planId:'phase:'+current.workspaceId+':'+current.operationId)||job.nativeRef?.operationId!==current.operationId||job.nativeRef?.workspaceId!==current.workspaceId||Object.keys(job.nativeRef||{}).length!==(current.nativeKind==='plan-chain'?3:2)||(current.nativeKind==='plan-chain'&&job.nativeRef?.planWorkspaceId!==current.planId)))return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_IDEA_INVOCATION_UNAVAILABLE'};
    try{exact=await adapter.detailExact(job);}catch{return {...current,allowedActions:[],controlUnavailable:'EXACT_NATIVE_CONTROL_BASIS_UNAVAILABLE'};}
    const queueTarget={projectId:exact.projectId,ownerType:exact.ownerType,ownerId:exact.ownerId,jobId:exact.jobId,attempt:exact.attempt,nativeRef:exact.nativeRef,revision:exact.revision};
    return {...current,allowedActions:current.resumeUnavailable?exact.allowedActions.filter(action=>action!=='resume'):exact.allowedActions,controlRevision:exact.revision,queueRevision:exact.queueRevision,queueOrder:exact.queueOrder,queueTarget};
  }

  async #queueRequest(ownerType,request,context){
    const q=request.queueTarget;
    const projectId=ownerType==='project-workflow'?request.nativeProjectId:context.projectId;
    invariant(request.ownerType===ownerType&&request.projectId===context.projectId&&q&&typeof projectId==='string'&&q.projectId===projectId&&q.ownerType===ownerType&&Object.keys(q).length===7&&['projectId','ownerType','ownerId','jobId','attempt','nativeRef','revision'].every(key=>Object.hasOwn(q,key)),'TARGET_MISMATCH','Exact native queue control binding is required.');
    invariant(typeof request.assertCurrent==='function'&&request.expectedRevision===q.revision,'TARGET_MISMATCH','Captured host control basis is required.');
    await this.providers[ownerType]?.assertControlBinding?.(context,request);
    const captured=controlContext(context),identity=controlIdentity(request);
    return {...q,...(request.action==='reorder'?{beforeJobId:request.beforeJobId,expectedQueueRevision:request.expectedQueueRevision}:{}),action:request.action,commandId:request.commandId,expectedRevision:q.revision,replayOnly:request.replayOnly===true,assertCurrent:async()=>{
      const host=await request.assertCurrent(),next=await this.catalog.resolveReadonly(context.projectId);
      invariant(controlContext(next)===captured,'TARGET_MISMATCH','Native project context changed before control.');
      await this.providers[ownerType]?.assertControlBinding?.(next,request);
      return createHash('sha256').update(JSON.stringify([host,captured,identity,request.expectedNativeRevision])).digest('hex');
    }};
  }

  async findCommand(ownerType,request){
    const adapter=this.queueControls[ownerType];invariant(adapter,'ACTION_NOT_ALLOWED','Native queue control is not connected.');
    const context=await this.catalog.resolveReadonly(request.projectId),mapped=await this.#queueRequest(ownerType,request,context);
    return adapter.findCommand(mapped);
  }

  async command(ownerType,request){
    const adapter=this.queueControls[ownerType];invariant(adapter,'ACTION_NOT_ALLOWED','Native queue control is not connected.');
    const context=await this.catalog.resolveReadonly(request.projectId),mapped=await this.#queueRequest(ownerType,request,context),known=await adapter.findCommand(mapped);
    const assertBinding=mapped.assertCurrent;
    const result=await adapter.commandExact({...mapped,assertCurrent:async()=>{
      const binding=await assertBinding();
      if(!known){
        const current=await this.detail(ownerType,request);
        invariant(JSON.stringify(controlIdentity(current))===JSON.stringify(controlIdentity(request)),'STALE_REVISION','Native task identity changed before queue control.');
        invariant(current.revision===request.expectedNativeRevision,'STALE_REVISION','Native owner revision changed before queue control.');
        invariant(current.controlRevision===request.expectedRevision,'STALE_REVISION','Native queue control revision changed before commit.');
        invariant(JSON.stringify(queueIdentity(current.queueTarget))===JSON.stringify(queueIdentity(request.queueTarget)),'STALE_REVISION','Native queue target changed before commit.');
      }
      return binding;
    }});
    if(request.action!=='stop'||result.job!==null||!result.controlReceipt)return result;
    // Pruning display history cannot erase the accepted stop intent. Ask only
    // the native owner for its exact retained cycle; never fall back to latest.
    const provider=this.providers[ownerType];if(!provider?.terminalProof)return result;
    try{
      const proof=await createNativeReadBudget(this.providerMaxBytes).run(()=>provider.terminalProof(context,request));await assertBinding();
      if(proof?.effectStopped===true)return {...result,nativeConfirmation:'terminal',terminalProof:proof};
    }catch(error){return {...result,proofUnavailable:error.code||'NATIVE_TERMINAL_PROOF_UNAVAILABLE'};}
    return result;
  }
}

module.exports={NativeControlCenterReader,nativeScopeRootBinding};
