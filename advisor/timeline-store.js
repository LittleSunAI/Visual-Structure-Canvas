"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {AtomicRevisionStore} = require("./atomic-revision-store");

function checksum(text) { return crypto.createHash("sha256").update(text).digest("hex"); }

class AdvisorTimelineStore {
  constructor({root, clock = Date.now, segmentMaxEvents = 500} = {}) {
    this.root = path.resolve(root); this.clock = clock; this.segmentMaxEvents = segmentMaxEvents; this.queue = Promise.resolve(); this.ids = new Set();
    this.indexStore = new AtomicRevisionStore({filePath:path.join(this.root,"index.json"), clock, initialValue:()=>({schemaVersion:1,revision:0,updatedAt:new Date(0).toISOString(),generation:1,nextSequence:1,segments:[],eventCount:0})});
  }
  segmentPath(name) { return path.join(this.root,"segments",name); }
  async initialize() {
    await fs.mkdir(path.join(this.root,"segments"),{recursive:true});
    const index = await this.indexStore.load();
    for (const segment of index.segments || []) for (const event of await this.readSegment(segment.file)) this.ids.add(event.eventId);
  }
  async readSegment(file) {
    let text=""; try{text=await fs.readFile(this.segmentPath(file),"utf8");}catch(error){if(error?.code==="ENOENT")return [];throw error;}
    const events=[];
    for(const line of text.split(/\r?\n/).filter(Boolean)){
      try{const envelope=JSON.parse(line),body=JSON.stringify(envelope.event);if(envelope.length!==Buffer.byteLength(body,"utf8")||envelope.checksum!==checksum(body))break;events.push(envelope.event);}catch(_){break;}
    }
    return events;
  }
  async append(input, {assertCurrent=null}={}) {
    const operation=this.queue.catch(()=>{}).then(async()=>{
      assertCurrent?.();
      const eventId=String(input?.eventId||crypto.randomUUID());
      if(this.ids.has(eventId))return {duplicate:true,eventId};
      const index=await this.indexStore.get(),sequence=index.nextSequence,event={schemaVersion:1,eventId,sequence,threadId:input.threadId||null,turnId:input.turnId||null,realtimeSessionId:input.realtimeSessionId||null,upstreamItemId:input.upstreamItemId||null,kind:String(input.kind||"system"),inputMode:String(input.inputMode||"system"),text:input.text==null?null:String(input.text),status:String(input.status||"final"),projectRefs:Array.isArray(input.projectRefs)?input.projectRefs:[],taskRefs:Array.isArray(input.taskRefs)?input.taskRefs:[],sourceRefs:Array.isArray(input.sourceRefs)?input.sourceRefs:[],createdAt:input.createdAt||new Date(this.clock()).toISOString(),finalizedAt:input.finalizedAt||new Date(this.clock()).toISOString()};
      if(input.queuedAt)event.queuedAt=input.queuedAt;
      if(input.replyTo)event.replyTo=input.replyTo;
      if(input.updatesEventId)event.updatesEventId=input.updatesEventId;
      let descriptor=index.segments[index.segments.length-1];
      if(!descriptor||descriptor.count>=this.segmentMaxEvents){descriptor={file:`g${index.generation}-${String(index.segments.length+1).padStart(6,"0")}.jsonl`,firstSequence:sequence,lastSequence:sequence,count:0};index.segments.push(descriptor);}
      const body=JSON.stringify(event),line=JSON.stringify({length:Buffer.byteLength(body,"utf8"),checksum:checksum(body),event});
      const handle=await fs.open(this.segmentPath(descriptor.file),"a");try{assertCurrent?.();await handle.writeFile(`${line}\n`,"utf8");await handle.sync();}finally{await handle.close();}
      descriptor.lastSequence=sequence;descriptor.count+=1;index.nextSequence+=1;index.eventCount+=1;
      const updated=await this.indexStore.update(index.revision,()=>index);this.ids.add(eventId);return {...event,timelineGeneration:updated.generation,timelineRevision:updated.revision};
    });this.queue=operation;return operation;
  }
  list(options={}) {
    const operation=this.queue.catch(()=>{}).then(()=>this._list(options));this.queue=operation;return operation;
  }
  async _list({beforeSequence=null,limit=100,search="",kind=null}={}) {
    const index=await this.indexStore.get(),events=[],version={generation:index.generation,revision:index.revision};
    for(const descriptor of [...index.segments].reverse()){
      const segment=await this.readSegment(descriptor.file);
      for(const event of segment.reverse()){
        if(beforeSequence!==null&&event.sequence>=Number(beforeSequence))continue;
        if(kind&&event.kind!==kind)continue;
        if(search&&!String(event.text||"").toLowerCase().includes(String(search).toLowerCase()))continue;
        events.push(event);if(events.length>=Math.min(500,Math.max(1,Number(limit)||100)))return {...version,events:events.reverse(),nextCursor:event.sequence};
      }
    }
    return {...version,events:events.reverse(),nextCursor:null};
  }
  async find(eventId){
    if(!this.ids.has(String(eventId)))return null;
    const index=await this.indexStore.get();
    for(const descriptor of [...index.segments].reverse()){
      const found=(await this.readSegment(descriptor.file)).find(event=>event.eventId===String(eventId));
      if(found)return found;
    }
    return null;
  }
  async all(){const index=await this.indexStore.get(),events=[];for(const descriptor of index.segments)events.push(...await this.readSegment(descriptor.file));return events.sort((a,b)=>a.sequence-b.sequence);}
  archiveAndReset(filePath){const operation=this.queue.catch(()=>{}).then(async()=>{
    const current=await this.indexStore.get(),events=await this.all();await fs.mkdir(path.dirname(filePath),{recursive:true});await fs.writeFile(filePath,JSON.stringify({createdAt:new Date(this.clock()).toISOString(),events}),{flag:"wx"});
    const next=await this.indexStore.update(current.revision,value=>({...value,generation:Number(value.generation||0)+1,nextSequence:1,segments:[],eventCount:0}));this.ids.clear();await Promise.all(current.segments.map(file=>fs.rm(this.segmentPath(file.file),{force:true}).catch(()=>{})));return next;
  });this.queue=operation;return operation;}
  async replaceAll(sourceEvents){
    const operation=this.queue.catch(()=>{}).then(async()=>{
      const current=await this.indexStore.get(),generation=Number(current.generation||0)+1,events=Array.isArray(sourceEvents)?sourceEvents:[],segments=[];let sequence=1,descriptor=null,lines=[];
      const flush=async()=>{if(!descriptor)return;const target=this.segmentPath(descriptor.file),handle=await fs.open(target,"w");try{await handle.writeFile(`${lines.join("\n")}${lines.length?"\n":""}`,"utf8");await handle.sync();}finally{await handle.close();}segments.push(descriptor);descriptor=null;lines=[];};
      for(const original of events){
        if(!descriptor||descriptor.count>=this.segmentMaxEvents){await flush();descriptor={file:`g${generation}-${String(segments.length+1).padStart(6,"0")}.jsonl`,firstSequence:sequence,lastSequence:sequence,count:0};}
        const event={...original,sequence},body=JSON.stringify(event);lines.push(JSON.stringify({length:Buffer.byteLength(body,"utf8"),checksum:checksum(body),event}));descriptor.lastSequence=sequence;descriptor.count+=1;sequence+=1;
      }
      await flush();const oldFiles=current.segments.map(item=>item.file),next=await this.indexStore.update(current.revision,value=>({...value,generation,nextSequence:sequence,segments,eventCount:events.length}));this.ids=new Set(events.map(item=>item.eventId));await Promise.all(oldFiles.filter(file=>!segments.some(item=>item.file===file)).map(file=>fs.rm(this.segmentPath(file),{force:true}).catch(()=>{})));return next;
    });this.queue=operation;return operation;
  }
  async reset(){
    const operation=this.queue.catch(()=>{}).then(async()=>{const current=await this.indexStore.get(),files=current.segments.map(item=>item.file),next=await this.indexStore.update(current.revision,value=>({...value,generation:Number(value.generation||0)+1,nextSequence:1,segments:[],eventCount:0}));this.ids.clear();await Promise.all(files.map(file=>fs.rm(this.segmentPath(file),{force:true}).catch(()=>{})));return next;});this.queue=operation;return operation;
  }
}

module.exports = {AdvisorTimelineStore, checksum};
