'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {fingerprint,recordData,clone,serialize}=require('./contracts');
const {validateApplicationInput}=require('./application-input');
const {stageApplicationArtifact,readStagedApplicationArtifact}=require('./application-artifact-staging');
const {verifyApplicationSourceFreshness}=require('./application-source-freshness');
const kinds={'ContentPreparedText.v1':'text','ContentPreparedLink.v1':'link','ContentPreparedImage.v1':'binary','ContentPreparedFile.v1':'binary'};
async function context(args){
 const saved=await args.adapter.read(args.ref),{operation,input,binding}=saved;
 validateApplicationInput(input.application,{projectId:args.ref.projectId,taskId:operation.taskId});
 const check=()=>{invariant(!args.signal?.aborted,'OPERATION_STOPPED','Content transfer staging stopped.');const owner=args.permit.validate(binding.claims,{requiresModel:false});if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Transfer staging requires synchronous native guards.');}invariant(owner?.projectId===args.ref.projectId&&owner.ownerType===args.ref.ownerType&&owner.ownerId===args.ref.ownerId,'TARGET_MISMATCH','Content transfer staging needs its full-cycle owner.');};
 const current=op=>invariant(isApplicationOperation(op)&&op.status==='running'&&op.executionStarted===true&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash,'CONTENT_APPLICATION_NOT_READY','Only the active application can publish transfer references.');
 current(operation);check();const identity={projectId:args.ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,applicationHash:fingerprint(input.application),acceptedSetRef:clone(input.application.acceptedSetRef),acceptedSetHash:input.application.acceptedSetHash};
 const live=async()=>{check();const next=await args.adapter.read(args.ref);current(next.operation);invariant(fingerprint(next.input.application)===identity.applicationHash,'CONTENT_APPLICATION_INPUT_CHANGED','Content transfer input changed.');check();return next;};
 return {saved,check,current,identity,live,store:args.adapter.service.store};
}

// Native IO assembly of a wholly accepted subset, not a worker/scheduler/phase.
// All content is staged before transfer; it cannot start a child or complete
// the parent. Durable references are independent of any selected UI task/run.
async function stageApplicationTransfer(args){
 const c=await context(args);await verifyApplicationSourceFreshness(args);
 const materials=[],pages=[],items=c.saved.input.application.acceptedSetSnapshot.items;
 for(const item of items){const kind=kinds[item.prepared.schemaVersion];invariant(kind,'CONTENT_APPLICATION_INPUT_CHANGED','Unsupported accepted artifact.');const {link}=await stageApplicationArtifact({...args,kind,jobId:item.job.id});materials.push({jobId:item.job.id,kind,ref:link});}
 for(let offset=0;offset<items.length;offset+=32){const {link}=await stageApplicationArtifact({...args,kind:'manifest',offset,limit:32});pages.push({offset,limit:32,ref:link});}
 await verifyApplicationSourceFreshness(args);await c.live();
 const body={schemaVersion:'ContentApplicationTransfer.v1',...c.identity,materials,pages,sourceApplied:false,childStarted:false},ref={fileId:`application-transfer-${fingerprint(body).slice(7,47)}`,hash:fingerprint(body)};
 invariant(Buffer.byteLength(serialize(body))<=c.store.maxRecordBytes,'CONTENT_RECORD_TOO_LARGE','Transfer snapshot must contain bounded references, not catalog data.');
 await c.store.withProject(args.ref.projectId,async records=>{
  c.check();const op=await records.read('operations',c.saved.operation.id);c.current(op);
  invariant(!op.applicationTransferRef||fingerprint(op.applicationTransferRef)===fingerprint(ref),'CONTENT_APPLICATION_TRANSFER_CHANGED','Native application already published another transfer snapshot.');
  const file=await c.store.operationArtifactPath(args.ref.projectId,op.id,ref.fileId,{section:'receipts'}),json=new AtomicJsonStore({filePath:file}),old=await json.read(null);c.check();invariant(!old||fingerprint(old)===ref.hash,'CONTENT_APPLICATION_TRANSFER_CHANGED','Existing immutable transfer snapshot is corrupt.');
  if(!old){await c.store.operationArtifactPath(args.ref.projectId,op.id,ref.fileId,{section:'receipts'});c.check();await json.write(body);}
  if(!op.applicationTransferRef){c.check();await records.save('operations',op.id,{...recordData(op),applicationTransferRef:ref},op.revision);}
 });
 return readApplicationTransfer(args);
}

async function readApplicationTransfer(args){return readTransfer(args,true);}
// Read-only delivery after an admitted native child may have changed targets.
// This verifies immutable input/assets, NOT the original source baseline. The
// separate freshness gate is mandatory before initial source application.
async function readApplicationTransferArtifacts(args){return readTransfer(args,false);}
async function readTransfer(args,checkSource){
 const c=await context(args),ref=c.saved.operation.applicationTransferRef;invariant(ref,'CONTENT_APPLICATION_TRANSFER_REQUIRED','A child requires the published whole selected transfer snapshot.');
 const file=await c.store.operationArtifactPath(args.ref.projectId,c.saved.operation.id,ref.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);c.check();
 invariant(value&&fingerprint(value)===ref.hash&&ref.fileId===`application-transfer-${ref.hash.slice(7,47)}`&&value.schemaVersion==='ContentApplicationTransfer.v1'&&fingerprint(Object.fromEntries(Object.keys(c.identity).map(key=>[key,value[key]])))===fingerprint(c.identity)&&value.sourceApplied===false&&value.childStarted===false,'CONTENT_APPLICATION_TRANSFER_CHANGED','Native whole transfer snapshot is missing or changed.');
 const items=c.saved.input.application.acceptedSetSnapshot.items;
 invariant(value.materials?.length===items.length&&value.pages?.length===Math.ceil(items.length/32),'CONTENT_APPLICATION_TRANSFER_CHANGED','Transfer snapshot must cover exactly the whole selected subset.');
 for(const [index,item]of items.entries()){const material=value.materials[index];invariant(material.jobId===item.job.id&&material.kind===kinds[item.prepared.schemaVersion],'CONTENT_APPLICATION_TRANSFER_CHANGED','Transfer order or selected type changed.');await readStagedApplicationArtifact({...args,kind:material.kind,jobId:material.jobId,link:material.ref});}
 for(const [index,page]of value.pages.entries()){invariant(page.offset===index*32&&page.limit===32,'CONTENT_APPLICATION_TRANSFER_CHANGED','Manifest page order changed.');await readStagedApplicationArtifact({...args,kind:'manifest',offset:page.offset,limit:page.limit,link:page.ref});}
 const sourceCheck=checkSource?await verifyApplicationSourceFreshness(args):null;await c.live();return {ref:clone(ref),value,path:file,sourceCheck};
}
module.exports={stageApplicationTransfer,readApplicationTransfer,readApplicationTransferArtifacts};
