"use strict";
const OWNERS=Object.freeze(['ui-design','idea-architect','smart-memory','project-check','project-autotests','project-logging','experimental-testing','project-cleanup','project-content','ordinary-chat','code-map','implementation-map','project-workflow']);
const KEYS=['projectId','ownerType','ownerId','nativeKind','nativeProjectId','taskId','runId','jobId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','workspaceId','planId','planWorkspaceId','nativeRef'];
const fail=(code,message)=>Object.assign(Error(message),{code});
const copy=v=>JSON.parse(JSON.stringify(v));

// Catalog addresses deliberately have a different kind from control addresses.
// Reading a closed project's saved work must never grant launch/file authority.
class AdvisorCatalogRead {
 constructor(bridge){this.bridge=bridge;}
 handles(args){const ref=this.bridge.refs.get(args.cursor||args.targetRef);return args.readScope==='catalog'||args.view==='canvas'||ref?.frame.readScope==='catalog';}
 async read(args,actor){
  const b=this.bridge;
  if(args.view==='page'){
   const kind=b.refs.get(args.cursor)?.kind,ref=await b.resolve(args.cursor,kind,actor);
   if(kind==='text-page')return b.textPage(ref.value.text,ref.frame,ref.value.metadata,ref.value.offset);
   if(kind==='catalog-page')return this.inventory(ref.value,ref.frame,actor);
   if(kind==='catalog-section-page')return this.section(ref.value,ref.frame,actor);
   if(kind==='catalog-canvas-page')return this.canvas(ref.value,ref.frame,actor);
   throw fail('ADVISOR_REFERENCE_STALE','Неизвестная страница каталога.');
  }
  const frame=await b.frame(actor,{catalog:true});
  if(args.view==='canvas')return this.canvas(args,frame,actor);
  if(args.view==='overview'){
   if(args.ownerType&&!OWNERS.includes(args.ownerType))throw fail('ADVISOR_OWNER_UNKNOWN','Неизвестный источник.');
   const ids=args.projectIds||frame.projects.map(p=>p.projectId);
   if(!Array.isArray(ids)||ids.length>100||ids.some(id=>!frame.projects.some(p=>p.projectId===id)))throw fail('ADVISOR_PROJECT_NOT_CATALOGUED','Проект отсутствует в доступном каталоге.');
   const jobs=ids.flatMap(projectId=>(args.ownerType?[args.ownerType]:OWNERS).map(ownerType=>({projectId,ownerType,cursor:null,seen:[]})));
   return this.inventory({jobs},frame,actor);
  }
  const ref=await b.resolve(args.targetRef,'catalog-target',actor),session=await this.ownerSession(ref.value,ref.frame);
  if(args.view==='section')return this.section({owner:ref.value,targetRef:args.targetRef,section:args.section,...(args.channel!==undefined?{channel:args.channel}:{}),...(args.reference!==undefined?{reference:args.reference}:{})},ref.frame,actor);
  if(args.view!=='detail')throw fail('ADVISOR_READ_VIEW','Недопустимое действие чтения.');
  const card=await session.center.detail(session.id,ref.value.target);await b.assertFrame(ref.frame,actor);
  const {allowedActions,queueTarget,conditions,...visible}=card;
  return b.textPage(JSON.stringify({...visible,allowedActions:[],readOnly:true}),ref.frame,{format:'json',readScope:'catalog',targetRef:args.targetRef});
 }
 async ownerSession(owner,frame){const session=await this.bridge.session(owner.target.projectId,frame);if(session.id!==owner.sessionId)throw fail('ADVISOR_REFERENCE_STALE','Сессия чтения изменилась.');return session;}
 async inventory(request,frame,actor){
  const b=this.bridge,jobs=copy(request.jobs),batch=jobs.splice(0,6),results=[];
  // Each invocation has a finite work budget. Native continuation goes behind
  // other sources, so one long archive cannot starve the rest of the catalog.
  for(let start=0;start<batch.length;start+=2){
   const settled=await Promise.all(batch.slice(start,start+2).map(async job=>{
    try{
     const session=await b.session(job.projectId,frame),page=await session.center.page(session.id,{projectId:job.projectId,ownerType:job.ownerType,cursor:job.cursor,limit:20});
     const records=page.records.map(row=>{
      const target=Object.fromEntries(KEYS.filter(k=>row[k]!==undefined).map(k=>[k,row[k]]));
      if(target.projectId!==job.projectId||target.ownerType!==job.ownerType||!target.ownerId||!target.nativeKind)throw fail('TARGET_MISMATCH','Источник вернул другую задачу.');
      return {projectId:row.projectId,ownerType:row.ownerType,ownerId:row.ownerId,nativeKind:row.nativeKind,title:String(row.title||row.ownerId).slice(0,240),status:row.status,updatedAt:row.updatedAt??null,targetRef:b.issue('catalog-target',{target,sessionId:session.id},frame)};
     });
     let continuation=null;
     if(page.nextCursor!=null){const key=JSON.stringify(page.nextCursor);if(job.seen.includes(key))throw fail('CENTER_READ_LIMIT','Страница источника не продвигается.');continuation={...job,cursor:page.nextCursor,seen:[...job.seen.slice(-63),key]};}
     return {job,records,coverage:page.coverage,continuation};
    }catch(error){await b.assertFrame(frame,actor);if(error.code==='ADVISOR_REFERENCE_STALE')throw error;return {job,records:[],coverage:{complete:false,issues:[{code:error.code||'CENTER_SOURCE_UNAVAILABLE'}]}};}
   }));results.push(...settled);
  }
  await b.assertFrame(frame,actor);for(const row of results)if(row.continuation)jobs.push(row.continuation);
  const nextCursor=jobs.length?b.issue('catalog-page',{jobs},frame):null;
  const output={readScope:'catalog',readOnly:true,projects:frame.projects.map(p=>({projectId:p.projectId,name:p.name})),records:results.flatMap(r=>r.records),sources:results.map(r=>({projectId:r.job.projectId,ownerType:r.job.ownerType,sourceHealthy:r.coverage.complete===true,listingExhausted:!r.continuation,coverage:r.coverage})),listingExhausted:!nextCursor,nextCursor};
  return b.textPage(JSON.stringify(output),frame,{format:'json',source:'canvas-catalog'});
 }
 async section(request,frame,actor){
  const b=this.bridge,session=await this.ownerSession(request.owner,frame),target=request.owner.target;
  const before=await session.center.detail(session.id,target);
  const result=await session.center.section(session.id,{...target,section:request.section,...(request.channel!==undefined?{channel:request.channel}:{}),...(request.reference!==undefined?{reference:request.reference}:{}),...(request.cursor!==undefined?{cursor:request.cursor}:{})});
  const after=await session.center.detail(session.id,target);
  if(JSON.stringify(before.revision)!==JSON.stringify(after.revision))throw fail('STALE_REVISION','Задача изменилась во время чтения.');
  await b.assertFrame(frame,actor);const output=copy(result),data=output.data;
  const containers=data&&typeof data==='object'?[data,...Object.values(data).filter(v=>v&&typeof v==='object'&&!Array.isArray(v))]:[];
  for(const value of containers)if(value.cursor!=null&&(Array.isArray(value.items)||Array.isArray(value.messages)))value.cursor=b.issue('catalog-section-page',{...request,cursor:value.cursor},frame);
  return b.textPage(JSON.stringify({...output,readOnly:true}),frame,{format:'json',readScope:'catalog',targetRef:request.targetRef,section:request.section});
 }
 async canvas(request,frame,actor){
  const b=this.bridge;if(!frame.projects.some(p=>p.projectId===request.projectId)||request.space!=='ideas')throw fail('ADVISOR_PROJECT_NOT_CATALOGUED','Укажите карту идей доступного проекта.');
  if(request.reference){const ref=await b.resolve(request.reference,'catalog-canvas-material',actor);if(ref.value.projectId!==request.projectId||ref.value.capsuleId!==request.capsuleId)throw fail('TARGET_MISMATCH','Документ относится к другой капсуле.');request={...request,...ref.value};}
  const {readIdeasCanvas}=require('./ideas-canvas-read');const result=await readIdeasCanvas(b.runtime.projectCatalog,request);await b.assertFrame(frame,actor);
  if(result.documents)result.documents=result.documents.map(({documentId,...rest})=>({...rest,reference:b.issue('catalog-canvas-material',{projectId:request.projectId,capsuleId:request.capsuleId,documentId,expectedRevision:result.revision},frame),name:documentId}));
  if(result.continuation){result.nextCursor=b.issue('catalog-canvas-page',{...request,...result.continuation},frame);delete result.continuation;}
  return b.textPage(JSON.stringify(result),frame,{format:'json',readScope:'catalog',source:'ideas-canvas'});
 }
}
module.exports={AdvisorCatalogRead,OWNERS};
