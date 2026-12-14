"use strict";

function cutoffForMonths(now,months){const value=new Date(now);value.setUTCMonth(value.getUTCMonth()-Number(months));return value.getTime();}
function timestamp(event){const value=Date.parse(event.finalizedAt||event.createdAt||"");return Number.isFinite(value)?value:Infinity;}
function parse(event){try{return JSON.parse(String(event.text||""));}catch(_){return null;}}
function chainKey(event){const body=parse(event);return body?.actionRunId?`action:${body.actionRunId}`:body?.itemId?`tool:${body.itemId}`:null;}
function terminal(event){return ["completed","failed","stopped","cancelled","obsolete","resolved"].includes(String(event.status||parse(event)?.status||""));}
function tombstone(event){const body=parse(event)||{};return {...event,text:JSON.stringify({schemaVersion:1,tombstone:true,eventId:event.eventId,kind:event.kind,status:event.status,actionRunId:body.actionRunId||null,itemId:body.itemId||null,projectId:body.projectId||null,finalizedAt:event.finalizedAt}),sourceRefs:[],projectRefs:event.projectRefs||[],taskRefs:[]};}

class AdvisorRetentionService{
  constructor({timeline,audit,clock=Date.now}={}){this.timeline=timeline;this.audit=audit;this.clock=clock;}
  async apply(settings){
    const retention=settings?.historyRetention;if(retention?.mode!=="autoDelete")return {applied:false,reason:"keepUntilDeleted"};
    const cutoff=cutoffForMonths(this.clock(),retention.periodMonths),timelineEvents=await this.timeline.all(),keptTimeline=timelineEvents.filter(event=>timestamp(event)>=cutoff);
    const auditEvents=await this.audit.all(),unresolved=new Set();for(const event of auditEvents){const key=chainKey(event);if(key&&!terminal(event))unresolved.add(key);if(key&&terminal(event))unresolved.delete(key);}
    const keptAudit=auditEvents.flatMap(event=>{if(timestamp(event)>=cutoff)return [event];const key=chainKey(event);if(key&&unresolved.has(key))return [event];return terminal(event)?[tombstone(event)]:[];});
    if(keptTimeline.length!==timelineEvents.length)await this.timeline.replaceAll(keptTimeline);
    if(JSON.stringify(keptAudit)!==JSON.stringify(auditEvents))await this.audit.replaceAll(keptAudit);
    return {applied:true,cutoff:new Date(cutoff).toISOString(),timelineRemoved:timelineEvents.length-keptTimeline.length,auditCompacted:auditEvents.length-keptAudit.length+tombstoneCount(keptAudit)};
  }
}
function tombstoneCount(events){return events.filter(event=>parse(event)?.tombstone).length;}

module.exports={AdvisorRetentionService,cutoffForMonths,timestamp,tombstone,terminal,chainKey};
