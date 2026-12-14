"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const lockfile = require("proper-lockfile");
const {AtomicJsonStore} = require("../multi-project/atomic-json-store");
const {invariant} = require("../multi-project/errors");
const {safeId, serialize, clone, fingerprint, revision, RECORDS, RECORD_META, recordData, validatePayload, recordPath, operationIdFor} = require("./contracts");

const pathKey = value => process.platform === "win32" ? value.toLowerCase() : value;
const overlaps = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
const RESERVED = RECORD_META;

class ProjectContentStore {
  constructor({rootForProject, reservedRootsForProject = () => [], beforeInitialize = async () => {}, afterInitialize = async () => {}, validateBinding = async () => {}, readBinding = null, now = () => new Date().toISOString(), maxRecordBytes = 4 * 1024 * 1024} = {}) {
    invariant(typeof rootForProject === "function", "CONTENT_ROOT_REQUIRED", "A trusted content root provider is required.");
    this.rootForProject = rootForProject;
    this.reservedRootsForProject = reservedRootsForProject;
    Object.assign(this, {beforeInitialize, afterInitialize, validateBinding,readBinding});
    this.now = now;
    this.maxRecordBytes = maxRecordBytes;
    this.bindings = new Map();
    this.serial = new Map();
  }

  async initialize(projectId, {create = false,assertCurrent} = {}) {
    assertCurrent?.();
    const id = safeId(projectId, "projectId");
    await this.beforeInitialize(id, {create});
    const root = path.resolve(await this.rootForProject(id));
    if (create) {
      let existing = root;
      while (!await fs.lstat(existing).catch(error => { if (error.code === "ENOENT") return null; throw error; })) {
        const parent = path.dirname(existing);
        invariant(parent !== existing, "CONTENT_ROOT_UNSAFE", "No trusted storage ancestor exists.");
        existing = parent;
      }
      const projected = path.resolve(await fs.realpath(existing), path.relative(existing, root));
      await this.#assertReserved(id, projected);
      await fs.mkdir(root, {recursive: true});
    }
    const canonicalRoot = await this.#canonicalRoot(id, root, {allowUnbound: create});
    return this.#locked(canonicalRoot, async () => {
      const ownerPath = path.join(canonicalRoot, "owner.json");
      await this.#safePath(canonicalRoot, ownerPath);
      const ownerStore = new AtomicJsonStore({filePath: ownerPath});
      let owner = await ownerStore.read(null);
      if (!owner) {
        invariant(create && (await fs.readdir(canonicalRoot)).length === 0,
          "CONTENT_ROOT_UNOWNED", "A missing ownership record cannot adopt an existing directory.");
        owner = {schemaVersion: "ContentRoot.v1", projectId: id, canonicalRoot, createdAt: this.now()};
        await ownerStore.write(owner,{assertCurrent});
      }
      this.#validateOwner(id, canonicalRoot, owner);
      assertCurrent?.();
      await this.afterInitialize(id, owner);
      this.bindings.set(id, canonicalRoot);
      return clone(owner);
    });
  }

  async #canonicalRoot(projectId, root, options = {}) {
    const stat = await fs.lstat(root).catch(error => {
      if (error.code === "ENOENT") error.code = "CONTENT_ROOT_MISSING";
      throw error;
    });
    invariant(stat.isDirectory() && !stat.isSymbolicLink(), "CONTENT_ROOT_UNSAFE", "Content root must be an owned directory, not a link.");
    const real = await fs.realpath(root);
    const known = this.bindings.get(projectId);
    invariant(!known || pathKey(known) === pathKey(real), "CONTENT_ROOT_CHANGED", "Content root changed; reconcile its binding first.");
    await this.#assertReserved(projectId, real);
    await this.validateBinding(projectId, real, options);
    return real;
  }

  async #assertReserved(projectId, real) {
    for (const reserved of await this.reservedRootsForProject(projectId)) {
      const absolute = path.resolve(reserved);
      const physical = await fs.realpath(absolute).catch(error => {
        if (error.code === "ENOENT") return absolute;
        throw error;
      });
      invariant(!overlaps(pathKey(real), pathKey(physical)), "CONTENT_ROOT_CONFLICT", "Content storage overlaps a protected product root.");
    }
  }

  #validateOwner(projectId, root, owner) {
    invariant(owner?.schemaVersion === "ContentRoot.v1" && owner.projectId === projectId && typeof owner.canonicalRoot === "string" && pathKey(owner.canonicalRoot) === pathKey(root),
      "CONTENT_ROOT_OWNER_MISMATCH", "Content root ownership is inconsistent.");
  }

  async #root(projectId, {readonly=false,signal}={}) {
    const id = safeId(projectId, "projectId");
    const root = await this.#canonicalRoot(id, path.resolve(await this.rootForProject(id)),{readonly,signal});
    const ownerPath = path.join(root, "owner.json");
    await this.#safePath(root, ownerPath);
    const ownerStore=new AtomicJsonStore({filePath:ownerPath});
    this.#validateOwner(id, root, readonly?await ownerStore.readBounded(null,{maxBytes:65536,signal}):await ownerStore.read(null));
    if(!readonly)this.bindings.set(id, root);
    return root;
  }

  async #safePath(root, filePath) {
    const relative = path.relative(root, filePath);
    invariant(relative && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative),
      "CONTENT_PATH_ESCAPE", "Content path must stay inside its owned root.");
    let current = root;
    for (const component of relative.split(path.sep)) {
      current = path.join(current, component);
      const stat = await fs.lstat(current).catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      invariant(!stat?.isSymbolicLink(), "CONTENT_PATH_LINK", "Linked content paths require reconciliation.");
    }
  }

  #recordPath(root, kind, id) {
    return recordPath(root, kind, id);
  }

  async #read(root, projectId, kind, id, readOptions = null) {
    const filePath = this.#recordPath(root, kind, id);
    await this.#safePath(root, filePath);
    const recordStore = new AtomicJsonStore({filePath});
    const record = readOptions ? await recordStore.readBounded(null,{...readOptions,maxBytes:Math.min(this.maxRecordBytes,readOptions.maxBytes??this.maxRecordBytes)}) : await recordStore.read(null);
    if(readOptions)await this.#safePath(root,filePath);
    if (record) this.#validateRecord(projectId, kind, id, record);
    return record ? clone(record) : null;
  }

  #validateRecord(projectId, kind, id, record) {
    invariant(record.schemaVersion === RECORDS[kind].schema && record.projectId === projectId && record.id === id && Number.isSafeInteger(record.revision) && record.revision >= 1,
      "CONTENT_RECORD_CORRUPT", "Content record identity/version is inconsistent.");
    if (RECORDS[kind].immutable) invariant(record.contentHash === fingerprint(recordData(record)),
      "CONTENT_RECORD_CORRUPT", "Immutable metadata content changed or is incomplete.");
    validatePayload(kind, recordData(record));
    if (kind === "layouts") invariant(record.taskId === id, "CONTENT_RECORD_CORRUPT", "Layout belongs to another task.");
    if (kind === "commands" && record.receipt.kind !== "metadata") invariant(record.receipt.projectId === projectId && record.receipt.commandId === id,
      "CONTENT_RECORD_CORRUPT", "Native command receipt belongs to another project or command.");
  }

  async #save(root, projectId, kind, id, data, expectedRevision,{assertCurrent}={}) {
    revision(expectedRevision);
    const payload = clone(data);
    invariant(payload && !Array.isArray(payload) && typeof payload === "object" && !Object.keys(payload).some(key => RESERVED.has(key)),
      "CONTENT_RESERVED_FIELD", "Record identity/version belongs to the backend.");
    validatePayload(kind, payload);
    const current = await this.#read(root, projectId, kind, id);
    invariant((current?.revision || 0) === expectedRevision, "CONTENT_STALE_REVISION", "Content record changed; retain and reload the draft.", {expected: expectedRevision, actual: current?.revision || 0});
    if (current && kind === "operations") {
      const identity = value => Object.fromEntries(["taskId", "commandId", "type", "requestHash", "inputRef", "inputHash"].map(key => [key, value[key]]));
      invariant(fingerprint(identity(current)) === fingerprint(identity(payload)), "CONTENT_OPERATION_IDENTITY_CHANGED", "Operation request ownership cannot change during execution.");
      if(current.resultRef)invariant(payload.resultRef && fingerprint(current.resultRef)===fingerprint(payload.resultRef) && current.status===payload.status,"CONTENT_CYCLE_RESULT_CHANGED","A linked final discussion result cannot be removed or replaced.");
      for(const ref of current.findingRefs||[])invariant(payload.findingRefs?.some(next=>next.fileId===ref.fileId&&next.hash===ref.hash),"CONTENT_DISCOVERY_RECEIPT_CHANGED","Confirmed finding references cannot disappear or change during continuation.");
      for(const ref of current.searchChoiceRefs||[])invariant(payload.searchChoiceRefs?.some(next=>fingerprint(next)===fingerprint(ref)),"CONTENT_SEARCH_CHOICES_CHANGED","Confirmed provisional choices cannot disappear or be rewritten during continuation.");
      if(current.searchDecisionRef){
        const same=payload.searchDecisionRef&&fingerprint(payload.searchDecisionRef)===fingerprint(current.searchDecisionRef);
        if(!same){
          invariant(payload.turn?.id!==current.searchDecisionRef.fileId.slice('search-decision-'.length)&&payload.searchDecisionRef?.fileId===`search-decision-${payload.turn?.id}`&&payload.turn?.receiptRef?.nativeStatus==='completed',"CONTENT_SEARCH_DECISION_CHANGED","Search decision ACK may only advance to its exact completed native successor.");
          const input=await this.#read(root,projectId,'inputs',id),ref={projectId,ownerId:id,nativeRef:{taskId:payload.taskId}},decision=await require('./receiving-plan').readDecisionChain(this,ref,{operation:{...payload,id,projectId},input});
          invariant(decision&&fingerprint(decision.previousRef)===fingerprint(current.searchDecisionRef),"CONTENT_SEARCH_DECISION_CHANGED","Search recovery cannot drop its ACKed predecessor.");
        }
      }
      if(current.preparationBoundaryRef)invariant(payload.preparationBoundaryRef&&fingerprint(payload.preparationBoundaryRef)===fingerprint(current.preparationBoundaryRef)&&fingerprint(payload.preparedRefs)===fingerprint(current.preparedRefs)&&fingerprint(payload.preparedReviewRef)===fingerprint(current.preparedReviewRef),'CONTENT_PREPARATION_BOUNDARY_CHANGED','A whole reviewed full-cycle preparation cannot lose or replace its immutable versions.');
      if(current.pairedAcceptanceRef)invariant(payload.pairedAcceptanceRef&&fingerprint(payload.pairedAcceptanceRef)===fingerprint(current.pairedAcceptanceRef),'CONTENT_ACCEPTED_SET_CHANGED','Paired acceptance cannot disappear or change during continuation.');
      if(current.applicationInputRef)invariant(payload.applicationInputRef&&fingerprint(payload.applicationInputRef)===fingerprint(current.applicationInputRef),'CONTENT_APPLICATION_INPUT_CHANGED','Derived accepted application cannot disappear or change during continuation.');
      if(current.controlRequest==="cancel")invariant(payload.controlRequest==="cancel","CONTENT_CONTROL_PENDING","Cancellation intent cannot be cleared by pause/resume or a late worker reply.");
      for(const ref of current.applicationArtifactRefs||[])invariant(payload.applicationArtifactRefs?.some(next=>fingerprint(next)===fingerprint(ref)),"CONTENT_APPLICATION_ARTIFACT_CHANGED","Published immutable application references cannot disappear or change.");
      if(current.applicationTransferRef)invariant(payload.applicationTransferRef&&fingerprint(payload.applicationTransferRef)===fingerprint(current.applicationTransferRef),"CONTENT_APPLICATION_TRANSFER_CHANGED","Application transfer snapshot cannot disappear or change during continuation.");
      for(const ref of current.applicationReviewInputRefs||[])invariant(payload.applicationReviewInputRefs?.some(next=>fingerprint(next)===fingerprint(ref)),"CONTENT_APPLICATION_REVIEW_CHANGED","Published application review inputs cannot disappear or change.");
      for(const ref of current.applicationInspectionRefs||[])invariant(payload.applicationInspectionRefs?.some(next=>fingerprint(next)===fingerprint(ref)),"CONTENT_INSPECTION_CHANGED","Published DOM evidence cannot disappear or change.");
      for(const ref of current.applicationReviewRefs||[])invariant(payload.applicationReviewRefs?.some(next=>fingerprint(next)===fingerprint(ref)),"CONTENT_APPLICATION_REVIEW_CHANGED","Independent application verdicts cannot disappear or change.");
      if(current.turn) {
        const prior=current.turn,next=payload.turn;
        invariant(next,"CONTENT_TURN_SEQUENCE_CHANGED","A saved native invocation cannot be removed.");
        if(prior.id===next.id) {
          const stable=value=>Object.fromEntries(["id","sequence","afterTurnId","role","promptRef","reviewInputRef"].map(key=>[key,value[key]??null]));
          invariant(fingerprint(stable(prior))===fingerprint(stable(next)) && (!prior.threadCreating || next.threadCreating) && (!prior.startRequested || next.startRequested) && (!prior.threadId || prior.threadId===next.threadId) && (!prior.turnId || prior.turnId===next.turnId) && (!prior.receiptRef || fingerprint(prior.receiptRef)===fingerprint(next.receiptRef)),"CONTENT_TURN_IDENTITY_CHANGED","Saved native dispatch identity/checkpoints cannot be replaced.");
          if(prior.admissionRef)invariant(next.admissionRef && (!prior.startRequested || fingerprint(prior.admissionRef)===fingerprint(next.admissionRef)),"CONTENT_TURN_IDENTITY_CHANGED","An attempted dispatch cannot replace its admitted model owner.");
        } else invariant(prior.receiptRef && next.afterTurnId===prior.id && next.sequence===prior.sequence+1,"CONTENT_TURN_SEQUENCE_CHANGED","Continuation must reference the preceding terminal invocation.");
      }
      for (const previous of current.handoffs || []) {
        const next = payload.handoffs?.find(value => value.handoffId === previous.handoffId);
        const identity = ({native, ...value}) => value;
        invariant(next && fingerprint(identity(previous)) === fingerprint(identity(next))
          && (!previous.native || fingerprint(previous.native) === fingerprint(next.native)),
          "CONTENT_HANDOFF_CONFLICT", "Saved native handoff identity and published transfer binding cannot change.");
      }
    }
    if (kind === "commands") {
      if (payload.receipt.kind !== "metadata") invariant(payload.receipt.projectId === projectId && payload.receipt.commandId === id, "CONTENT_OPERATION_IDENTITY_CHANGED", "Command receipt belongs to another project or command.");
      const identity = value => Object.fromEntries(Object.entries(value.receipt).filter(([key]) => !["state", "error", "ack"].includes(key)));
      if (current) invariant(fingerprint(identity(current)) === fingerprint(identity(payload)), "CONTENT_OPERATION_IDENTITY_CHANGED", "Command receipt ownership cannot change.");
      if (current?.receipt.ack) invariant(fingerprint(current.receipt.ack) === fingerprint(payload.receipt.ack), "CONTENT_OPERATION_IDENTITY_CHANGED", "A saved command ACK cannot be replaced.");
    }
    if (current && RECORDS[kind].immutable) {
      const old = recordData(current);
      invariant(serialize(old) === serialize(payload), "CONTENT_IMMUTABLE_CONFLICT", "Accepted/input artifacts cannot be replaced under the same identity.");
      return current;
    }
    const stamp = this.now();
    const record = {...payload, ...(RECORDS[kind].immutable ? {contentHash: fingerprint(payload)} : {}), id, projectId, schemaVersion: RECORDS[kind].schema, revision: expectedRevision + 1, createdAt: current?.createdAt || stamp, updatedAt: stamp};
    invariant(Buffer.byteLength(serialize(record)) <= this.maxRecordBytes, "CONTENT_RECORD_TOO_LARGE", "Use artifact refs or catalog pages for large content.");
    const filePath = this.#recordPath(root, kind, id);
    await this.#safePath(root, filePath);
    await new AtomicJsonStore({filePath}).write(record,{assertCurrent});
    return clone(record);
  }

  async read(projectId, kind, id) {
    const root = await this.#root(projectId);
    return this.#read(root, projectId, kind, safeId(id));
  }

  async readReadonly(projectId,kind,id,options={}){
    const root=await this.#root(projectId,{readonly:true,signal:options.signal}),record=await this.#read(root,projectId,kind,safeId(id),options);
    invariant(pathKey(await this.#root(projectId,{readonly:true,signal:options.signal}))===pathKey(root),'CONTENT_ROOT_CHANGED','Content read binding changed.');return record;
  }

  #executionReference(projectId,ref){
    invariant(ref&&Object.keys(ref).every(key=>['projectId','ownerType','ownerId','commandId','nativeRef','jobId','attempt'].includes(key))&&ref.projectId===projectId&&ref.ownerType==='project-content'&&ref.nativeRef&&Object.keys(ref.nativeRef).length===2&&ref.ownerId===ref.nativeRef.operationId&&ref.ownerId===operationIdFor(projectId,ref.nativeRef.taskId,ref.commandId)&&Number.isSafeInteger(ref.attempt)&&ref.attempt>0,'TARGET_MISMATCH','Exact Content execution reference is required.');safeId(ref.jobId);return clone(ref);
  }
  async recordExecutionContext(projectId,ref){
    const reference=this.#executionReference(projectId,ref),root=await this.#root(projectId);return this.#locked(root,async()=>{const operation=await this.#read(root,projectId,'operations',reference.ownerId,{maxBytes:4*1024*1024});invariant(operation&&operation.type!=='discuss'&&operation.executionStarted===true&&operation.status==='running'&&operation.commandId===reference.commandId&&operation.taskId===reference.nativeRef.taskId,'CONTENT_NATIVE_NOT_STARTED','Content context requires admitted native execution.');const filePath=path.join(root,'runtime','execution-context.json');await this.#safePath(root,filePath);const store=new AtomicJsonStore({filePath}),saved=await store.readBounded(null,{maxBytes:16384});invariant(!saved||saved.schemaVersion===1&&saved.projectId===projectId&&Number.isSafeInteger(saved.revision)&&saved.revision>0&&saved.revision<Number.MAX_SAFE_INTEGER,'CONTENT_EXECUTION_CONTEXT_INVALID','Content execution context is invalid.');if(saved&&fingerprint(saved.reference)===fingerprint(reference))return saved;const next={schemaVersion:1,projectId,revision:(saved?.revision||0)+1,reference};await store.write(next);return next;});
  }
  async readExecutionContextReadonly(projectId,{signal}={}){
    const root=await this.#root(projectId,{readonly:true,signal}),filePath=path.join(root,'runtime','execution-context.json');await this.#safePath(root,filePath);const read=()=>new AtomicJsonStore({filePath}).readBounded(null,{signal,maxBytes:16384}),context=await read();if(!context)return null;invariant(context.schemaVersion===1&&context.projectId===projectId&&Number.isSafeInteger(context.revision)&&context.revision>0,'CONTENT_EXECUTION_CONTEXT_INVALID','Content execution context is invalid.');const reference=this.#executionReference(projectId,context.reference),operation=await this.#read(root,projectId,'operations',reference.ownerId,{signal,maxBytes:4*1024*1024});invariant(operation?.type!=='discuss'&&operation?.executionStarted===true&&operation.commandId===reference.commandId&&operation.taskId===reference.nativeRef.taskId,'TARGET_MISMATCH','Retained Content execution changed.');await this.#safePath(root,filePath);invariant(fingerprint(context)===fingerprint(await read())&&pathKey(await this.#root(projectId,{readonly:true,signal}))===pathKey(root),'CENTER_READ_CHANGED','Content execution changed during read.');return {context,operation};
  }

  async presenceReadonly(projectId,{signal}={}){
    const id=safeId(projectId,'projectId');signal?.throwIfAborted();
    invariant(typeof this.readBinding==='function','CONTENT_BINDING_MISSING','Persistent binding owner is unavailable.');
    const binding=await this.readBinding(id,{readonly:true,signal});
    const present=await fs.lstat(path.resolve(await this.rootForProject(id))).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error));
    if(!present){invariant(!binding,'CONTENT_ROOT_LOST','Previously owned content storage is unavailable.');return {storeAbsent:true};}
    await this.#root(id,{readonly:true,signal});return {storeAbsent:false};
  }

  async listReadonly(projectId,kind,{afterId=null,limit=30,maxEntries=5000,signal}={}){
    invariant(Object.hasOwn(RECORDS,kind),'CONTENT_RECORD_KIND','Unknown content record kind.');
    invariant(Number.isSafeInteger(limit)&&limit>=1&&limit<=100&&Number.isSafeInteger(maxEntries)&&maxEntries>=1&&maxEntries<=10000,'CONTENT_INVALID_CURSOR','Content read page budget is invalid.');if(afterId!==null)safeId(afterId,'afterId');
    const root=await this.#root(projectId,{readonly:true,signal}),directory=path.join(root,RECORDS[kind].directory);await this.#safePath(root,directory);
    let handle,limited=false;const names=[],issues=[];
    try{handle=await fs.opendir(directory);}catch(error){if(error.code==='ENOENT'){await this.#root(projectId,{readonly:true,signal});return {records:[],nextCursor:null,coverage:{complete:true}};}throw error;}
    try{let entry,scanned=0;while((entry=await handle.read())){signal?.throwIfAborted();if(++scanned>maxEntries){limited=true;break;}if(entry.isSymbolicLink()){issues.push({code:'CONTENT_PATH_LINK'});continue;}if(entry.isDirectory()){try{names.push(safeId(entry.name));}catch{issues.push({code:'CONTENT_INVALID_RECORD_ID'});}}}}finally{await handle.close();}
    const available=names.sort().filter(id=>afterId===null||id>afterId),records=[];
    for(const id of available.slice(0,limit)){signal?.throwIfAborted();try{const record=await this.#read(root,projectId,kind,id,{signal});invariant(record,'CONTENT_RECORD_CORRUPT','A listed content record is missing.');records.push(record);}catch(error){if(signal?.aborted)throw error;issues.push({id,code:'CONTENT_RECORD_UNAVAILABLE'});}}
    invariant(pathKey(await this.#root(projectId,{readonly:true,signal}))===pathKey(root),'CONTENT_ROOT_CHANGED','Content read binding changed.');
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1]:null,coverage:{complete:!limited&&!issues.length,directoryLimited:limited,issues}};
  }

  async locations(projectId) {
    const root = await this.#root(projectId);
    return {root, drafts: path.join(root, "drafts"), runtime: path.join(root, "runtime"), artifacts: path.join(root, "artifacts"), catalog: path.join(root, "catalog")};
  }

  async locationsReadonly(projectId,{signal}={}){
    const root=await this.#root(projectId,{readonly:true,signal});
    return {root,drafts:path.join(root,'drafts'),runtime:path.join(root,'runtime'),artifacts:path.join(root,'artifacts'),catalog:path.join(root,'catalog')};
  }

  async readOperationArtifactReadonly(projectId,operationId,fileId,{signal,section='cache',maxBytes=this.maxRecordBytes}={}){
    const root=await this.#root(projectId,{readonly:true,signal});
    invariant(await this.#read(root,projectId,'operations',safeId(operationId),{signal}),'CONTENT_OPERATION_MISSING','An artifact needs its exact native operation.');
    invariant(['cache','receipts'].includes(section),'CONTENT_PATH_ESCAPE','Unknown native artifact section.');
    const file=path.join(root,'artifacts','operations',operationId,section,safeId(fileId)+'.json');await this.#safePath(root,file);
    const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes});await this.#safePath(root,file);
    invariant(pathKey(await this.#root(projectId,{readonly:true,signal}))===pathKey(root),'CONTENT_ROOT_CHANGED','Content binding changed during artifact read.');return value;
  }

  async operationArtifactPath(projectId,operationId,fileId,{section="cache"}={}) {
    const root=await this.#root(projectId);
    invariant(await this.#read(root,projectId,"operations",safeId(operationId)),"CONTENT_OPERATION_MISSING","An artifact needs its native operation.");
    invariant(["cache","receipts"].includes(section),"CONTENT_PATH_ESCAPE","Unknown native operation artifact section.");
    const target=path.join(root,"artifacts","operations",operationId,section,`${safeId(fileId)}.json`);
    await this.#safePath(root,target);return target;
  }

  // Private native state is separate from model-readable artifact workspaces.
  // This path is never accepted from the renderer or exposed by snapshot tools.
  async operationRuntimePath(projectId,operationId,fileId) {
    const root=await this.#root(projectId);
    invariant(await this.#read(root,projectId,"operations",safeId(operationId)),"CONTENT_OPERATION_MISSING","Private state needs its native operation.");
    const target=path.join(root,"runtime","operations",operationId,"state",`${safeId(fileId)}.json`);
    await this.#safePath(root,target);return target;
  }

  async list(projectId, kind, {afterId = null, limit = 100} = {}) {
    invariant(Object.hasOwn(RECORDS, kind), "CONTENT_RECORD_KIND", "Unknown content record kind.");
    invariant(Number.isSafeInteger(limit) && limit >= 1 && limit <= 500, "CONTENT_INVALID_CURSOR", "Record page limit must be between 1 and 500.");
    if (afterId !== null) safeId(afterId, "afterId");
    const root = await this.#root(projectId), directory = path.join(root, RECORDS[kind].directory);
    await this.#safePath(root, directory);
    const names = await fs.readdir(directory, {withFileTypes: true}).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    invariant(!names.some(entry => entry.isSymbolicLink()), "CONTENT_PATH_LINK", "Linked record directories require reconciliation.");
    const available = names.filter(entry => entry.isDirectory()).map(entry => safeId(entry.name)).sort().filter(id => afterId === null || id > afterId);
    const selected = available.slice(0, limit), records = [];
    for (const id of selected) {
      const record = await this.#read(root, projectId, kind, id);
      invariant(record, "CONTENT_RECORD_CORRUPT", "A listed record is missing."); records.push(record);
    }
    return {records, nextCursor: available.length > limit ? selected.at(-1) : null};
  }

  // A short metadata boundary, not a transaction across multiple JSON files.
  async withProject(projectId, callback,{assertCurrent}={}) {
    assertCurrent?.();
    safeId(projectId, "projectId");
    const root = await this.#root(projectId);
    return this.#locked(root, async () => {
      await this.#root(projectId);
      const records = {
        read: (kind, id) => this.#read(root, projectId, kind, safeId(id)),
        save: (kind, id, data, expectedRevision) => this.#save(root, projectId, kind, safeId(id), data, expectedRevision,{assertCurrent}),
        putImmutable: async (kind, id, data) => {
          invariant(RECORDS[kind]?.immutable, "CONTENT_RECORD_KIND", "An immutable record kind is required.");
          const existing = await this.#read(root, projectId, kind, safeId(id));
          return this.#save(root, projectId, kind, id, data, existing?.revision || 0,{assertCurrent});
        }
      };
      return callback(records);
    });
  }

  save(projectId, kind, id, data, expectedRevision,options={}) {
    return this.withProject(projectId, records => records.save(kind, id, data, expectedRevision),options);
  }

  async #locked(root, callback) {
    const previous = this.serial.get(root) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      const release = await lockfile.lock(root, {realpath: true, retries: {retries: 12, minTimeout: 10, maxTimeout: 100}, stale: 30000});
      try { return await callback(); } finally { await release(); }
    }).finally(() => { if (this.serial.get(root) === current) this.serial.delete(root); });
    this.serial.set(root, current);
    return current;
  }
}

module.exports = {ProjectContentStore};
