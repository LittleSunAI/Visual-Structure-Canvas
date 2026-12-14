const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const SCHEMA_VERSION = 1;

function cleanText(value, maximum = 1_000_000) {
  const text = String(value || "");
  return text.length > maximum ? `${text.slice(0, maximum)}\n…[локальная копия сокращена]` : text;
}

function safeAttachment(item = {}) {
  return {
    id: item.id || item.materialId || item.documentId || null,
    name: cleanText(item.name || "Вложение", 512),
    kind: item.kind || null,
    size: Math.max(0, Number(item.size) || 0)
  };
}

function safeMessage(message = {}, fallbackRole = "assistant") {
  const result = {
    id: String(message.id || crypto.randomUUID()),
    role: ["user", "assistant", "system"].includes(message.role) ? message.role : fallbackRole,
    text: cleanText(message.text),
    createdAt: message.createdAt || new Date().toISOString()
  };
  if (Array.isArray(message.attachments) && message.attachments.length) result.attachments = message.attachments.slice(0, 64).map(safeAttachment);
  for (const key of ["commentary", "progressMessage", "activityProgress", "stopped", "steered"]) if (message[key] !== undefined) result[key] = Boolean(message[key]);
  if (message.replyTo && typeof message.replyTo === "object") result.replyTo = {messageId:String(message.replyTo.messageId || ""),quote:cleanText(message.replyTo.quote || "", 2_000)};
  return result;
}

function eventId(threadId, turnId, phase) {
  return `chat-recovery:${crypto.createHash("sha256").update(`${threadId}\0${turnId}\0${phase}`).digest("hex")}`;
}

function mergeMessages(base = [], additions = []) {
  const result = base.map(item => ({...item}));
  const indexes = new Map(result.map((item, index) => [String(item?.id || ""), index]).filter(([id]) => id));
  for (const message of additions) {
    const id = String(message?.id || "");
    if (id && indexes.has(id)) result[indexes.get(id)] = {...result[indexes.get(id)], ...message, streaming:false};
    else {
      if (id) indexes.set(id, result.length);
      result.push({...message, streaming:false});
    }
  }
  return result;
}

function applyEvents(events = [], initial = {}) {
  let title = initial.title || null;
  let messages = Array.isArray(initial.messages) ? initial.messages.map(item => ({...item})) : [];
  const pending = new Map();
  for (const event of events) {
    if (event.type === "turn-started") {
      if (event.title) title = event.title;
      messages = mergeMessages(messages, event.userMessage ? [event.userMessage] : []);
      pending.set(event.turnId, event);
    } else if (event.type === "turn-terminal") {
      messages = mergeMessages(messages, event.assistantMessages || []);
      pending.delete(event.turnId);
    }
  }
  return {title, messages, pendingTurnIds:[...pending.keys()]};
}

class ChatRecoveryJournal {
  constructor({directoryForProject, fileSystem = fs, clock = () => Date.now(), maxEvents = 2_000, maxBytes = 8 * 1024 * 1024} = {}) {
    if (typeof directoryForProject !== "function") throw new Error("ChatRecoveryJournal requires directoryForProject.");
    this.directoryForProject = directoryForProject;
    this.fs = fileSystem;
    this.clock = clock;
    this.maxEvents = Math.max(20, Number(maxEvents) || 2_000);
    this.maxBytes = Math.max(64 * 1024, Number(maxBytes) || 8 * 1024 * 1024);
    this.queues = new Map();
  }
  threadKey(threadId) { return crypto.createHash("sha256").update(String(threadId)).digest("hex").slice(0, 32); }
  paths(projectRoot, threadId) {
    const directory = path.join(this.directoryForProject(projectRoot), "recovery", this.threadKey(threadId));
    return {directory, events:path.join(directory, "events.jsonl"), checkpoint:path.join(directory, "checkpoint.json"), checkpointBackup:path.join(directory,"checkpoint.previous.json")};
  }
  enqueue(projectRoot, threadId, task) {
    const {events} = this.paths(projectRoot, threadId), previous = this.queues.get(events) || Promise.resolve();
    const current = previous.catch(() => {}).then(task).finally(() => { if (this.queues.get(events) === current) this.queues.delete(events); });
    this.queues.set(events, current);
    return current;
  }
  startedEvent({threadId, turnId, accountGeneration = null, title = null, userMessage}) {
    if (!threadId || !turnId || !userMessage) throw new Error("A recovery start event requires threadId, turnId and userMessage.");
    return {schemaVersion:SCHEMA_VERSION,eventId:eventId(threadId,turnId,"started"),type:"turn-started",at:new Date(this.clock()).toISOString(),threadId:String(threadId),turnId:String(turnId),accountGeneration:accountGeneration === null ? null : String(accountGeneration),title:title ? cleanText(title, 512) : null,userMessage:safeMessage(userMessage,"user")};
  }
  terminalEvent({threadId, turnId, status, assistantMessages = [], error = null}) {
    if (!threadId || !turnId || !["completed", "stopped", "failed"].includes(status)) throw new Error("A recovery terminal event requires a terminal status.");
    return {schemaVersion:SCHEMA_VERSION,eventId:eventId(threadId,turnId,"terminal"),type:"turn-terminal",at:new Date(this.clock()).toISOString(),threadId:String(threadId),turnId:String(turnId),status,assistantMessages:assistantMessages.slice(0,128).map(item=>safeMessage(item,"assistant")),error:error?{code:cleanText(error.code || "unknown",128),message:cleanText(error.message || error.userMessage || "",4_000)}:null};
  }
  appendStarted(projectRoot, value) { return this.append(projectRoot, value.threadId, this.startedEvent(value)); }
  appendTerminal(projectRoot, value) { return this.append(projectRoot, value.threadId, this.terminalEvent(value)); }
  async checkpoint(paths) {
    for(const candidate of [paths.checkpoint,paths.checkpointBackup])try{return JSON.parse(await this.fs.readFile(candidate,"utf8"));}catch(_){}
    return null;
  }
  async retryWindows(operation) {
    let lastError;
    for(let attempt=0;attempt<5;attempt+=1)try{return await operation();}catch(error){lastError=error;if(!["EPERM","EACCES","EBUSY"].includes(error?.code))throw error;await new Promise(resolve=>setTimeout(resolve,25*(attempt+1)));}
    throw lastError;
  }
  async readEventsFile(file) {
    let raw;
    try { raw = await this.fs.readFile(file, "utf8"); } catch (error) { if (error?.code === "ENOENT") return {events:[],corrupt:false,tailIncomplete:false,validBytes:0}; throw error; }
    const lines = raw.split("\n"), events = [];
    let corrupt = false,tailIncomplete=false,validBytes=0;
    for (let index=0; index<lines.length; index+=1) {
      const line = lines[index];
      if (!line.trim()) { if(index<lines.length-1||raw.endsWith("\n"))validBytes+=Buffer.byteLength(line)+1; continue; }
      try {
        const event = JSON.parse(line);
        if (!event?.eventId || !["turn-started", "turn-terminal"].includes(event.type)) throw new Error("invalid event");
        events.push(event);
        validBytes+=Buffer.byteLength(line)+1;
      } catch (_) {
        corrupt = true;
        tailIncomplete=index===lines.length-1&&!raw.endsWith("\n");
        break;
      }
    }
    return {events,corrupt,tailIncomplete,validBytes,bytes:Buffer.byteLength(raw)};
  }
  async read(projectRoot, threadId) {
    const paths = this.paths(projectRoot, threadId);
    const [checkpoint,log] = await Promise.all([this.checkpoint(paths),this.readEventsFile(paths.events)]);
    const seen = new Set(Array.isArray(checkpoint?.seenEventIds) ? checkpoint.seenEventIds : []), events=[];
    for (const event of log.events) if (!seen.has(event.eventId)) { seen.add(event.eventId); events.push(event); }
    return {checkpoint,events,corrupt:log.corrupt,tailIncomplete:log.tailIncomplete,validBytes:log.validBytes||0,bytes:log.bytes || 0,seenEventIds:seen};
  }
  // Passive presentation read of this owner's three existing files. Never use
  // recover/append/compact here: those belong to the conversation lifecycle.
  // Title-only metadata from one existing canonical checkpoint or first retained start header.
  // No replay, recovery, append, compaction, body parsing or history scan.
  // A bounded prefix can contain trailing body bytes; those bytes stay charged.
  async readTitleReadonly(projectRoot,threadId,{signal,maxBytes=4096}={}){
    const {invariant}=require('../multi-project/errors'),{readNativeBytes}=require('../multi-project/bounded-file-read');
    invariant(typeof threadId==='string'&&threadId.trim()===threadId&&threadId.length>0&&threadId.length<=250&&!/[\r\n\0]/u.test(threadId),'TARGET_MISMATCH','Exact native title thread required.');
    invariant(Number.isSafeInteger(maxBytes)&&maxBytes>=256&&maxBytes<=4096,'CENTER_READ_LIMIT','Invalid journal title bound.');
    const paths=this.paths(projectRoot,threadId),root=this.directoryForProject(projectRoot),same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(k=>a[k]===b[k]);
    for(const [file,kind]of [[paths.checkpoint,'checkpoint'],[paths.events,'first-retained-start']]){
      signal?.throwIfAborted();let handle;
      try{
        const relative=path.relative(root,file);invariant(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'TARGET_MISMATCH','Journal title escaped native root.');
        const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);invariant(!(await this.fs.lstat(current)).isSymbolicLink(),'CENTER_DETAIL_UNAVAILABLE','Linked native journal title unavailable.');}};
        await check();handle=await this.fs.open(file,'r');const stat=await handle.stat();invariant(stat.isFile(),'CENTER_DETAIL_UNAVAILABLE','Native title is not a file.');
        const buffer=Buffer.alloc(Math.min(maxBytes,Math.max(1,stat.size))),{bytesRead}=await readNativeBytes(handle,buffer,0,buffer.length,0),text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead),{stream:bytesRead<stat.size});
        const string='"(?:[^"\\\\]|\\\\.)*"';
        const expression=kind==='checkpoint'?new RegExp('^(\\s*\\{\\s*"schemaVersion"\\s*:\\s*1\\s*,\\s*"threadId"\\s*:\\s*'+string+'\\s*,\\s*"compactedAt"\\s*:\\s*'+string+'\\s*,\\s*"title"\\s*:\\s*'+string+'\\s*,\\s*)"messages"\\s*:', 'u'):new RegExp('^(\\s*\\{\\s*"schemaVersion"\\s*:\\s*1\\s*,\\s*"eventId"\\s*:\\s*'+string+'\\s*,\\s*"type"\\s*:\\s*"turn-started"\\s*,\\s*"at"\\s*:\\s*'+string+'\\s*,\\s*"threadId"\\s*:\\s*'+string+'\\s*,\\s*"turnId"\\s*:\\s*'+string+'\\s*,\\s*"accountGeneration"\\s*:\\s*(?:null|'+string+')\\s*,\\s*"title"\\s*:\\s*'+string+'\\s*,\\s*)"userMessage"\\s*:', 'u');
        const match=expression.exec(text);invariant(match,'CENTER_DETAIL_UNAVAILABLE','Canonical journal title header unavailable within bound.');const metadata=JSON.parse(match[1]+'"_bodyOmitted":null}');
        invariant(metadata.threadId===threadId&&typeof metadata.title==='string'&&metadata.title.trim()&&(metadata.title.length<=512||metadata.title===cleanText(metadata.title,512)),'TARGET_MISMATCH','Journal title belongs to another thread or is invalid.');
        invariant(typeof (metadata.at??metadata.compactedAt)==='string'&&Number.isFinite(new Date(metadata.at??metadata.compactedAt).getTime()),'TARGET_MISMATCH','Native title timestamp is invalid.');
        if(kind==='first-retained-start')invariant(typeof metadata.turnId==='string'&&metadata.turnId.trim()===metadata.turnId&&metadata.turnId.length>0&&metadata.turnId.length<=250&&!/[\r\n\0]/u.test(metadata.turnId)&&metadata.eventId===eventId(threadId,metadata.turnId,'started'),'TARGET_MISMATCH','Native first title event identity is invalid.');
        const after=await handle.stat(),named=await this.fs.stat(file);await check();invariant(same(stat,after)&&same(after,named),'CENTER_READ_CHANGED','Native title changed during read.');
        return {title:metadata.title,titleRecordedAt:metadata.at??metadata.compactedAt??null,source:'native-chat-journal-'+kind+'-header',headerHash:'sha256:'+crypto.createHash('sha256').update(match[1]).digest('hex'),bytesRead,historyHydrated:false,messageBodyParsed:false};
      }catch(error){if(error.code==='ENOENT')continue;throw error;}finally{if(handle)await handle.close();}
    }
    throw Object.assign(Error('Native journal title is not retained.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
  }

  async readReadonly(projectRoot, threadId, {signal, maxBytes = 8 * 1024 * 1024} = {}) {
    const {invariant} = require('../multi-project/errors');
    const {readBoundedBuffer} = require('../multi-project/bounded-file-read');
    const {savedRevision} = require('../multi-project/control-center-read-utils');
    invariant(typeof threadId === 'string' && threadId.trim() === threadId && threadId.length > 0 && threadId.length <= 250 && !/[\r\n\0]/u.test(threadId), 'TARGET_MISMATCH', 'Exact journal thread is required.');
    invariant(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 8 * 1024 * 1024, 'CENTER_READ_LIMIT', 'Invalid journal read budget.');
    const paths = this.paths(projectRoot, threadId), root = path.resolve(this.directoryForProject(projectRoot));
    const files = [paths.checkpoint, paths.checkpointBackup, paths.events], same = (a, b) => a === null || b === null ? a === b : ['dev','ino','size','mtimeMs','ctimeMs'].every(key => a[key] === b[key]);
    const inspect = async filename => {
      signal?.throwIfAborted();
      const relative = path.relative(root, filename);
      invariant(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'TARGET_MISMATCH', 'Journal file escaped its owner.');
      let current = root, named = null;
      for (const part of ['', ...relative.split(path.sep)]) {
        if (part) current = path.join(current, part);
        try {
          const stat = await this.fs.lstat(current);
          invariant(!stat.isSymbolicLink(), 'CENTER_DETAIL_UNAVAILABLE', 'Linked journal source is unavailable.');
          if (current === filename) { invariant(stat.isFile(), 'CENTER_DETAIL_UNAVAILABLE', 'Journal source is not a file.'); named = stat; }
        } catch (error) { if (error?.code !== 'ENOENT') throw error; }
      }
      return named;
    };
    const before = [];
    for (const file of files) before.push(await inspect(file));
    const contents = []; let bytesRead = 0;
    for (let index = 0; index < files.length; index++) {
      if (before[index] === null) { contents.push(null); continue; }
      invariant(bytesRead < maxBytes, 'CENTER_READ_LIMIT', 'Journal reached its read budget.');
      const handle = await this.fs.open(files[index], 'r');
      try {
        invariant(same(before[index], await handle.stat()), 'CENTER_READ_CHANGED', 'Journal file changed before read.');
        let bytes;
        try { bytes = await readBoundedBuffer(handle, {signal, maxBytes:maxBytes - bytesRead}); }
        catch (error) { if (error?.code === 'READ_LIMIT') error.code = 'CENTER_READ_LIMIT'; throw error; }
        bytesRead += bytes.length; contents.push(bytes);
        invariant(same(before[index], await handle.stat()), 'CENTER_READ_CHANGED', 'Journal file changed during read.');
      } finally { await handle.close(); }
    }
    for (let index = 0; index < files.length; index++) invariant(same(before[index], await inspect(files[index])), 'CENTER_READ_CHANGED', 'Journal set changed during read.');
    const issues = [], decode = bytes => new TextDecoder('utf-8', {fatal:true}).decode(bytes), validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\r\n\0]/u.test(value);
    const validateMessages = messages => {
      invariant(Array.isArray(messages), 'CENTER_PROVIDER_INVALID', 'Journal messages are invalid.');
      const ids = new Set();
      for (const message of messages) { invariant(message && validId(message.id) && !ids.has(message.id) && ['user','assistant','system'].includes(message.role) && typeof message.text === 'string', 'CENTER_PROVIDER_INVALID', 'Journal message identity is invalid.'); ids.add(message.id); }
    };
    let checkpoint = null;
    const checkpointIndex = contents[0] !== null ? 0 : contents[1] !== null ? 1 : -1;
    if (checkpointIndex >= 0) {
      checkpoint = JSON.parse(decode(contents[checkpointIndex]));
      invariant(checkpoint?.schemaVersion === SCHEMA_VERSION && checkpoint.threadId === threadId && Array.isArray(checkpoint.seenEventIds) && checkpoint.seenEventIds.every(validId) && Array.isArray(checkpoint.pendingTurnIds) && checkpoint.pendingTurnIds.every(validId), 'CENTER_PROVIDER_INVALID', 'Journal checkpoint belongs to another thread or schema.');
      validateMessages(checkpoint.messages);
      if (checkpointIndex === 1) issues.push({code:'ORDINARY_JOURNAL_BACKUP_CHECKPOINT'});
    }
    const events = [], seen = new Set(checkpoint?.seenEventIds || []), eventBodies = new Map(), bytes = contents[2];
    if (bytes !== null) {
      const end = bytes.lastIndexOf(10) + 1;
      if (end !== bytes.length) issues.push({code:'ORDINARY_JOURNAL_INCOMPLETE_TAIL'});
      for (const line of decode(bytes.subarray(0, end)).split('\n')) {
        if (!line.trim()) continue;
        let event; try { event = JSON.parse(line); } catch (_) { invariant(false, 'CENTER_PROVIDER_INVALID', 'Journal contains an invalid complete record.'); }
        invariant(event?.schemaVersion === SCHEMA_VERSION && event.threadId === threadId && validId(event.turnId) && ['turn-started','turn-terminal'].includes(event.type) && event.eventId === eventId(threadId, event.turnId, event.type === 'turn-started' ? 'started' : 'terminal'), 'CENTER_PROVIDER_INVALID', 'Journal event identity differs from its thread.');
        if (event.type === 'turn-started') validateMessages([event.userMessage]);
        else { invariant(['completed','stopped','failed'].includes(event.status), 'CENTER_PROVIDER_INVALID', 'Journal terminal status is invalid.'); validateMessages(event.assistantMessages); }
        if (eventBodies.has(event.eventId)) invariant(eventBodies.get(event.eventId) === line, 'CENTER_PROVIDER_INVALID', 'Journal has conflicting duplicate events.');
        eventBodies.set(event.eventId, line);
        if (!seen.has(event.eventId)) { seen.add(event.eventId); events.push(event); }
      }
    }
    const projected = applyEvents(events, checkpoint || {}), pending = new Set(checkpoint?.pendingTurnIds || []);
    for (const event of events) { if (event.type === 'turn-started') pending.add(event.turnId); else pending.delete(event.turnId); }
    const bindings = new Map();
    for (const event of events) for (const message of event.type === 'turn-started' ? [event.userMessage] : event.assistantMessages) bindings.set(message.id, event.turnId);
    const messages = projected.messages.map(message => ({...message, threadId, ...(bindings.has(message.id) ? {turnId:bindings.get(message.id)} : {})}));
    return {threadId, title:projected.title, messages, events, pendingTurnIds:[...pending], hasJournal:contents.some(value => value !== null), sourceRevision:savedRevision(contents.map(value => value === null ? null : crypto.createHash('sha256').update(value).digest('hex'))), coverage:{complete:false, source:'saved-native-chat-recovery-journal', bytesRead, compacted:checkpoint !== null, fullThreadHistoryKnown:false, issues:[...issues, {code:'ORDINARY_JOURNAL_NOT_FULL_SERVER_HISTORY'}, ...(checkpoint ? [{code:'ORDINARY_JOURNAL_COMPACTED_TURN_METADATA_NOT_RETAINED'}] : [])]}};
  }
  async append(projectRoot, threadId, event) {
    return this.enqueue(projectRoot, threadId, async () => {
      const paths = this.paths(projectRoot, threadId);
      await this.fs.mkdir(paths.directory, {recursive:true});
      const existing = await this.read(projectRoot, threadId);
      if (existing.seenEventIds.has(event.eventId)) return {written:false,eventId:event.eventId};
      if(existing.corrupt&&!existing.tailIncomplete)throw new Error("Recovery journal has corruption before its tail.");
      if(existing.tailIncomplete){const repair=await this.fs.open(paths.events,"r+");try{await repair.truncate(existing.validBytes);await repair.sync();}finally{await repair.close();}}
      const handle = await this.fs.open(paths.events, "a");
      try { await handle.writeFile(`${JSON.stringify(event)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
      const count = existing.events.length + 1, bytes = (existing.tailIncomplete?existing.validBytes:existing.bytes) + Buffer.byteLength(JSON.stringify(event)) + 1;
      if (count >= this.maxEvents || bytes >= this.maxBytes) await this.compact(projectRoot, threadId);
      return {written:true,eventId:event.eventId,repairedTail:Boolean(existing.tailIncomplete)};
    });
  }
  async compact(projectRoot, threadId) {
    const paths=this.paths(projectRoot,threadId),current=await this.read(projectRoot,threadId);
    const initial={title:current.checkpoint?.title || null,messages:current.checkpoint?.messages || []};
    const projection=applyEvents(current.events,initial);
    const seen=[...current.seenEventIds].slice(-4_096);
    const checkpoint={schemaVersion:SCHEMA_VERSION,threadId:String(threadId),compactedAt:new Date(this.clock()).toISOString(),title:projection.title,messages:projection.messages,pendingTurnIds:projection.pendingTurnIds,seenEventIds:seen};
    const temporary=`${paths.checkpoint}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await this.fs.writeFile(temporary,JSON.stringify(checkpoint),"utf8");
    const handle=await this.fs.open(temporary,"r+");try{await handle.sync();}finally{await handle.close();}
    await this.fs.rm(paths.checkpointBackup,{force:true}).catch(()=>{});
    let previousMoved=false;
    try{await this.retryWindows(()=>this.fs.rename(paths.checkpoint,paths.checkpointBackup));previousMoved=true;}catch(error){if(error?.code!=="ENOENT")throw error;}
    try{await this.retryWindows(()=>this.fs.rename(temporary,paths.checkpoint));}
    catch(error){if(previousMoved)await this.retryWindows(()=>this.fs.rename(paths.checkpointBackup,paths.checkpoint)).catch(()=>{});throw error;}
    const log=await this.fs.open(paths.events,"w");try{await log.sync();}finally{await log.close();}
    await this.fs.rm(paths.checkpointBackup,{force:true}).catch(()=>{});
    return checkpoint;
  }
  async recover(projectRoot, threadId, baseSnapshot = null) {
    const current=await this.read(projectRoot,threadId);
    const journalBase={title:current.checkpoint?.title || null,messages:current.checkpoint?.messages || []};
    const projected=applyEvents(current.events,journalBase);
    return {
      threadId:String(threadId),
      title:projected.title || baseSnapshot?.title || "Сохранённый чат",
      messages:mergeMessages(baseSnapshot?.messages || [],projected.messages),
      pendingTurnIds:projected.pendingTurnIds,
      corrupt:current.corrupt,
      hasJournal:Boolean(current.checkpoint || current.events.length)
    };
  }
  async removeThread(projectRoot, threadId) {
    const paths=this.paths(projectRoot,threadId);
    await this.queues.get(paths.events)?.catch(()=>{});
    await this.fs.rm(paths.directory,{recursive:true,force:true,maxRetries:3,retryDelay:50});
  }
}

module.exports = {ChatRecoveryJournal, applyEvents, eventId, safeAttachment, safeMessage};
