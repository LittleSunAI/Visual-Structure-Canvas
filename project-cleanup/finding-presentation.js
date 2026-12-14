'use strict';
const {createHash}=require('node:crypto'),definitions=require('./finding-reasons.json');
const digest=record=>'sha256:'+createHash('sha256').update(JSON.stringify([record.candidateId,record.path,record.kind,record.reason]),'utf8').digest('hex');
function capture(record){const definition=Object.hasOwn(definitions,record.kind)?definitions[record.kind]:null;return definition&&record.reason===definition.source?{schemaVersion:'CleanupFindingPresentation.v1',sourceHash:digest(record)}:null;}
function read(record){const descriptor=record.reasonPresentation,definition=Object.hasOwn(definitions,record.kind)?definitions[record.kind]:null;
 if(!descriptor||Object.keys(descriptor).sort().join('\0')!==['schemaVersion','sourceHash'].join('\0')||descriptor.schemaVersion!=='CleanupFindingPresentation.v1'||!definition||record.reason!==definition.source||descriptor.sourceHash!==digest(record))return null;
 return {...definition,args:{}};
}
function presentPage(page){return {...page,items:page.items.map(row=>{const record=row.type==='CANDIDATE_REVISION'&&row.candidate&&typeof row.candidate==='object'?row.candidate:row,presentation=read(record);return presentation?record===row?{...row,reasonDisplay:presentation}:{...row,candidate:{...record,reasonDisplay:presentation}}:row;})};}
function forModel(record){if(!record||typeof record!=='object'||!Object.hasOwn(record,'reasonPresentation'))return record;const {reasonPresentation,...original}=record;return original;}
function modelCandidates(rows){return Array.isArray(rows)&&rows.some(row=>row&&typeof row==='object'&&Object.hasOwn(row,'reasonPresentation'))?rows.map(forModel):rows;}
module.exports={capture,read,presentPage,forModel,modelCandidates};
