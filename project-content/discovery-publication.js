"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store"),{invariant}=require("../multi-project/errors"),{physicalPath}=require("../multi-project/model-source-permissions");
const {fingerprint,recordData,recordPath,serialize}=require("./contracts"),{resolveDiscoveredText}=require("./discovered-text"),{validateDiscoveryPublication}=require("./discovery-tools");

// Publication only, after the native analyst/host IO has settled. The shared
// coordinator still owns the cycle. Neither a provisional file nor this
// catalog receipt is a material acceptance or an application outcome.
class ContentDiscoveryPublication {
  constructor({adapter,receipts,admission,metadataAccess}){
    invariant(adapter&&receipts&&admission&&metadataAccess,"CONTENT_DISCOVERY_BOUNDARY_REQUIRED","Catalog publication needs the native ownership and short metadata boundaries.");
    Object.assign(this,{adapter,receipts,admission,metadataAccess});this.store=adapter.service.store;
  }
  settled(ref){
    invariant(!this.admission.snapshot().requests.some(r=>r.projectId===ref.projectId&&r.requiresModel&&r.resourceParent?.parentOwnerType===ref.ownerType&&r.resourceParent?.parentOwnerId===ref.ownerId&&(["running","pausing","unconfirmed"].includes(r.status)||r.status.startsWith("queued"))),"CONTENT_NATIVE_UNCONFIRMED","Catalog publication waits for the actual native/local IO owner to settle.");
  }
  async validateIntent(ref,intent,findings){
    invariant(intent&&(intent.baseHead?fingerprint(intent.baseHead):null)===intent.baseHash&&(intent.baseHead?.revision||0)===intent.baseRevision,"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Frozen base catalog identity changed.");
    const materials=new Map();
    for(const refPage of intent.baseHead?.pages||[]){const page=await this.store.read(ref.projectId,"catalog-pages",refPage.id);invariant(page&&fingerprint(page)===refPage.hash&&page.materials.length===refPage.count,"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Frozen base page changed.");for(const material of page.materials)materials.set(material.materialId,material);}
    for(const finding of findings){const old=materials.get(finding.material.materialId);materials.set(finding.material.materialId,{...old,...finding.material,...(old?.title?{title:old.title}:{})});}
    const all=[...materials.values()].sort((a,b)=>a.materialId.localeCompare(b.materialId)),pages=[];
    for(let offset=0;offset<all.length;offset+=250){const items=all.slice(offset,offset+250),id=`cp-${fingerprint({operationId:ref.ownerId,base:intent.baseHash,offset,items}).slice(7,47)}`,actual=await this.store.read(ref.projectId,"catalog-pages",id);invariant(actual&&fingerprint(recordData(actual))===fingerprint({materials:items}),"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Frozen merge page no longer contains the addressed findings and preserved materials.");pages.push({id,count:items.length,hash:fingerprint(actual)});}
    const oldCoverage=intent.baseHead?.coverage||{},head=intent.head;
    invariant(head.discoveryPublication?.operationId===ref.ownerId&&head.discoveryPublication.inputHash===intent.inputHash&&head.discoveryPublication.manifestHash===intent.manifestHash&&head.coverage?.lastAnalysis?.operationId===ref.ownerId&&head.coverage.lastAnalysis.semanticComplete===false&&head.coverage.lastAnalysis.registered===findings.length,"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Frozen merge changed its native analysis identity or coverage.");
    const expected={...(intent.baseHead?recordData(intent.baseHead):{}),pages,total:all.length,coverage:{...oldCoverage,lastAnalysis:head.coverage.lastAnalysis},discoveryPublication:head.discoveryPublication};
    invariant(fingerprint(expected)===fingerprint(head),"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Catalog decision no longer preserves its exact frozen merge.");
  }
  async read(ref){
    const saved=await this.adapter.read(ref,{verifyRuntime:false}),file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,"discovery-catalog",{section:"receipts"}),value=await new AtomicJsonStore({filePath:file}).read(null);
    if(!value)return null;
    const {contentHash,...body}=value;
    invariant(contentHash===fingerprint(body)&&value.schemaVersion==="ContentDiscoveryCatalog.v1"&&value.projectId===ref.projectId&&value.taskId===saved.operation.taskId&&value.operationId===ref.ownerId&&value.inputHash===saved.operation.inputHash&&fingerprint(value.nativeReceiptRef)===fingerprint(saved.operation.turn?.receiptRef),"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Catalog proof belongs to another input or native result.");
    const intentFile=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,"discovery-catalog-intent",{section:"receipts"}),intent=await new AtomicJsonStore({filePath:intentFile}).read(null);
    invariant(intent&&fingerprint(intent)===value.intentHash&&fingerprint(recordData(value.catalogHead))===fingerprint(intent.head)&&value.catalogHead.revision===intent.baseRevision+1,"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Catalog proof lost its frozen decision or committed head.");
    const findings=[];
    for(const finding of intent.findings){const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,finding.fileId),actual=await new AtomicJsonStore({filePath:file}).read(null);invariant(actual&&fingerprint(actual)===finding.hash,"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Frozen finding changed after publication.");findings.push({material:actual.material});}
    await this.validateIntent(ref,intent,findings);
    for(const page of value.catalogHead.pages){const actual=await this.store.read(ref.projectId,"catalog-pages",page.id);invariant(actual&&fingerprint(actual)===page.hash&&actual.materials.length===page.count,"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Published catalog page changed.");}
    const receipt=await this.receipts.readReceipt(ref,saved.operation);
    invariant(receipt.role==="analyst"&&receipt.native.status==="completed"&&receipt.result?.structuredOutput?.outcome==="complete","CONTENT_WORKER_RESULT_INVALID","Catalog receipt is not an analyst completion.");
    this.settled(ref);return value;
  }
  async publish(ref,prepared,permit,{signal=null}={}){
    const saved=await this.adapter.read(ref),{operation,binding}=saved;validateDiscoveryPublication(saved,prepared);
    const owner=()=>{invariant(!signal?.aborted,"OPERATION_STOPPED","Discovery publication was stopped.");const lease=permit.validate(binding.claims,{requiresModel:false});invariant(lease?.projectId===ref.projectId&&lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId,"TARGET_MISMATCH","Catalog belongs to another full-cycle owner.");this.settled(ref);};
    const check=async()=>{owner();const live=await this.adapter.read(ref);invariant(live.operation.status==="running"&&!live.operation.controlRequest&&!live.operation.resultRef&&live.operation.inputHash===operation.inputHash&&live.operation.turn?.id===operation.turn?.id&&(await this.store.read(ref.projectId,"tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Catalog publication lost its current native operation.");owner();};
    await check();const prior=await this.read(ref);if(prior)return prior;
    const native=await this.receipts.readReceipt(ref,operation);
    invariant(native.role==="analyst"&&native.native.status==="completed"&&native.result?.structuredOutput?.outcome==="complete","CONTENT_WORKER_RESULT_INVALID","Provisional findings cannot publish before the analyst completes.");
    await prepared.capture.verify();await check();
    const directory=path.dirname(await this.store.operationArtifactPath(ref.projectId,ref.ownerId,"finding-directory")),findings=[],linked=operation.findingRefs||[],files=(await fs.readdir(directory)).filter(name=>/^finding-cm-[a-f0-9]{40}\.json$/u.test(name)).sort();
    invariant(fingerprint(files)===fingerprint(linked.map(ref=>`${ref.fileId}.json`).sort()),"CONTENT_DISCOVERY_RECEIPT_CHANGED","Every provisional file must have its native ACK link; a missing or unacknowledged file is not empty discovery.");
    for(const findingRef of [...linked].sort((a,b)=>a.fileId.localeCompare(b.fileId))){
      const name=`${findingRef.fileId}.json`,file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,findingRef.fileId),value=await new AtomicJsonStore({filePath:file}).read(null);await check();
      const {contentHash,...body}=value||{};
      const media=body.schemaVersion==='ContentDiscoveredMedia.v1';
      invariant(contentHash===fingerprint(body)&&fingerprint(value)===findingRef.hash&&(media?['image','audio','video'].includes(body.material?.type):body.schemaVersion==='ContentDiscoveredText.v1'&&body.material?.type==='text')&&body.projectId===ref.projectId&&body.operationId===ref.ownerId&&body.taskId===operation.taskId&&body.inputHash===operation.inputHash&&name===`finding-${body.material?.materialId}.json`,"CONTENT_DISCOVERY_RECEIPT_CHANGED","Finding receipt is missing, corrupt or foreign.");
      const descriptor={path:body.material.source?.relativePath,title:body.material.title,...(body.material.scope?.kind==="fragment"?{quote:body.material.scope.quote}: {})};
      const actual=media?await require('./discovered-media').resolveDiscoveredMedia({sourceRoot:binding.sourceRoot,capture:prepared.capture,descriptor:{path:descriptor.path,title:descriptor.title,type:body.material.type},validate:owner,signal}):await resolveDiscoveredText({sourceRoot:binding.sourceRoot,capture:prepared.capture,descriptor,expectedLocator:body.material.source?.locator,validate:check,signal});
      invariant(fingerprint(actual)===fingerprint(body.material),"CONTENT_DISCOVERY_RECEIPT_CHANGED","Provisional finding no longer resolves to its captured source.");findings.push({material:actual,ref:{fileId:name.slice(0,-5),hash:fingerprint(value)}});
    }
    const intentFile=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,"discovery-catalog-intent",{section:"receipts"}),intentStore=new AtomicJsonStore({filePath:intentFile}),proofFile=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,"discovery-catalog",{section:"receipts"}),proofStore=new AtomicJsonStore({filePath:proofFile});
    let intent=await intentStore.read(null);
    if(intent){invariant(intent.schemaVersion==="ContentDiscoveryCatalogIntent.v1"&&intent.projectId===ref.projectId&&intent.operationId===ref.ownerId&&intent.inputHash===operation.inputHash&&intent.manifestHash===prepared.publication.manifestHash&&fingerprint(intent.findings)===fingerprint(findings.map(f=>f.ref)),"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Replay must keep the same native finding decision.");await this.validateIntent(ref,intent,findings);}
    for(;;){
      await check();const previous=await this.store.read(ref.projectId,"catalog","project"),materials=new Map();
      if(!intent){
        let cursor=null;do{const page=await this.adapter.service.catalogPage(ref.projectId,{cursor,limit:500});invariant(page.revision===(previous?.revision||0),"CONTENT_STALE_REVISION","Catalog changed while preparing its merge.");for(const material of page.materials)materials.set(material.materialId,material);cursor=page.nextCursor;}while(cursor);
        // Partial analysis must not erase other types, unreviewed areas, user
        // titles/annotations, selected refs or imported materials.
        for(const finding of findings){const old=materials.get(finding.material.materialId);materials.set(finding.material.materialId,{...old,...finding.material,...(old?.title?{title:old.title}:{})});}
      }
      const all=[...materials.values()].sort((a,b)=>a.materialId.localeCompare(b.materialId)),pageValues=[];
      if(!intent)for(let offset=0;offset<all.length;offset+=250){const items=all.slice(offset,offset+250);pageValues.push({id:`cp-${fingerprint({operationId:ref.ownerId,base:previous?fingerprint(previous):null,offset,items}).slice(7,47)}`,materials:items});}
      const pageClaims=new Map((intent?.head.pages||previous?.pages||[]).map(p=>[p.id,"read"]));for(const page of pageValues)pageClaims.set(page.id,"write");
      const claims=[{resourceRoot:physicalPath(recordPath(binding.owned.root,"catalog","project")),domain:"documents",namespace:"project-content-documents",mode:"write",confidence:"exact"},...[...pageClaims].map(([id,mode])=>({resourceRoot:physicalPath(recordPath(binding.owned.root,"catalog-pages",id)),domain:"documents",namespace:"project-content-documents",mode,confidence:"exact"}))];
      const context=await this.metadataAccess.captureContext(ref.projectId);
      const result=await this.metadataAccess.run(context,claims,async validate=>{
        await validate();await check();await prepared.capture.verify();
        const current=await this.store.read(ref.projectId,"catalog","project");
        if(!intent&&fingerprint(current)!==fingerprint(previous))return null; // No decision/effect: reread without a model call.
        if(!intent){
          const pages=[];
          for(const value of pageValues){await validate();await check();const old=await this.store.read(ref.projectId,"catalog-pages",value.id);invariant(!old||fingerprint(recordData(old))===fingerprint({materials:value.materials}),"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Native page identity was reused with other bytes.");const page=old||await this.store.save(ref.projectId,"catalog-pages",value.id,{materials:value.materials},0);pages.push({id:page.id,count:page.materials.length,hash:fingerprint(page)});}
          const token={operationId:ref.ownerId,inputHash:operation.inputHash,manifestHash:prepared.publication.manifestHash},head={...(previous?recordData(previous):{}),pages,total:all.length,coverage:{...(previous?.coverage||{}),lastAnalysis:{operationId:ref.ownerId,analysisTypes:prepared.capture.index.analysisTypes,mechanical:prepared.capture.index.coverage,semanticComplete:false,registered:findings.length}},discoveryPublication:token};
          intent={schemaVersion:"ContentDiscoveryCatalogIntent.v1",projectId:ref.projectId,operationId:ref.ownerId,inputHash:operation.inputHash,manifestHash:prepared.publication.manifestHash,baseRevision:previous?.revision||0,baseHash:previous?fingerprint(previous):null,baseHead:previous,findings:findings.map(f=>f.ref),head};
          invariant(Buffer.byteLength(serialize(intent))<=this.store.maxRecordBytes,"CONTENT_RECORD_TOO_LARGE","Catalog decision contains too many refs for one native record.");await check();await intentStore.write(intent);
        }
        await validate();await check();
        const committed=await this.store.withProject(ref.projectId,async records=>{
          owner();const op=await records.read("operations",operation.id),task=await records.read("tasks",operation.taskId);invariant(op.status==="running"&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash&&op.turn?.id===operation.turn.id&&task.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Publication lost its head before catalog CAS.");
          const head=await records.read("catalog","project");
          if(head?.revision===intent.baseRevision+1&&fingerprint(recordData(head))===fingerprint(intent.head))return head; // Lost commit ACK.
          invariant((head?.revision||0)===intent.baseRevision&&(head?fingerprint(head):null)===intent.baseHash,"CONTENT_DISCOVERY_PUBLICATION_UNCONFIRMED","A later catalog revision cannot prove or overwrite this unacknowledged publication.");owner();return records.save("catalog","project",intent.head,intent.baseRevision);
        });
        await validate();await check();await prepared.capture.verify();
        invariant(fingerprint(await intentStore.read(null))===fingerprint(intent),"CONTENT_DISCOVERY_PUBLICATION_CHANGED","Frozen catalog decision changed before ACK.");
        const data={schemaVersion:"ContentDiscoveryCatalog.v1",projectId:ref.projectId,taskId:operation.taskId,operationId:ref.ownerId,inputHash:operation.inputHash,nativeReceiptRef:operation.turn.receiptRef,intentHash:fingerprint(intent),catalogHead:committed,semanticComplete:false};
        await proofStore.write({...data,contentHash:fingerprint(data)});await validate();await check();return this.read(ref);
      },null,{signal});
      if(result)return result;
    }
  }
}
module.exports={ContentDiscoveryPublication};
