"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const ROOT=path.join(require("./manual-root"),"instructions");
const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,"manifest.json"),"utf8"));
const modules=new Map(manifest.modules.map(item=>{
 const file=path.resolve(ROOT,item.path);if(path.dirname(file)!==ROOT)throw Error("Invalid instruction module path");
 const matches=[...fs.readFileSync(file,"utf8").replace(/\r\n/g,"\n").matchAll(/```text\r?\n([\s\S]*?)\r?\n```/g)];
 if(matches.length!==1||Array.from(matches[0][1]).length>item.maxCharacters)throw Error("Invalid instruction module: "+item.id);
 return [item.id,matches[0][1]];
}));
const eventProfiles=JSON.parse(fs.readFileSync(path.join(ROOT,manifest.eventProfiles),"utf8"));
const {createAdvisorInstructions,eventPartKey}=require("./instruction-parts");
const conversationInstructions=createAdvisorInstructions(modules,manifest.version,eventProfiles);
const localizedModules={principal:"principal","assistant-voice":"voice",researcher:"researcher","intent-author":"intentAuthor","intent-review":"intentReview",direct:"direct",live:"live",event:"event",records:"records",launch:"launch","conditional-requests":"conditionalRequests",control:"control"};
const hash=text=>crypto.createHash("sha256").update(text).digest("hex");
function moduleText(id,{instructionSet=null}={}){if(!modules.has(id))throw Object.assign(Error("Unknown instruction module"),{code:"ADVISOR_INSTRUCTION_MODULE_UNKNOWN"});return Object.hasOwn(localizedModules,id)?conversationInstructions.resolve(instructionSet)(localizedModules[id]):modules.get(id);}
function roleText(role,{ordinaryBase="",instructionSet=null}={}){
 const definition=manifest.roles[role];if(!definition)throw Object.assign(Error("Unknown Canvas role"),{code:"ADVISOR_ROLE_UNKNOWN"});
 if(definition.requiredBase&&!ordinaryBase)throw Error("Direct requires the ordinary project instruction");
 const read=conversationInstructions.resolve(instructionSet);
 const resolveModule=id=>Object.hasOwn(localizedModules,id)?read(localizedModules[id]):moduleText(id);
 return [definition.requiredBase?ordinaryBase:null,resolveModule(definition.module),...(definition.sharedModules||[]).map(resolveModule)].filter(Boolean).join("\n\n");
}
function eventText(owner,kind,{instructionSet=null}={}){
 const profile=eventProfiles.profiles.find(value=>value.owner===owner),category=kind==="analysis-result"?"result":kind==="completed"?"result":kind;
  const read=conversationInstructions.resolve(instructionSet),common=eventProfiles.commonCases?.[category]?read(eventPartKey(null,category)):null,specific=profile?.cases?.[category]?read(eventPartKey(owner,category)):null;
  return [moduleText("event",{instructionSet}),common,specific,...(!common&&!specific?[conversationInstructions.resolve(instructionSet)("eventUnknown")]:[])].filter(Boolean).join("\n\n");
}
function contextData(context,{maxBytes=12000}={}){
 const packed=context.packed||context,text=JSON.stringify(packed);
 if(Buffer.byteLength(text,"utf8")<=maxBytes)return {data:packed,coverage:"complete"};
 return {data:{role:packed.role,projectId:packed.projectId,workItemId:packed.workItemId,memoryEnabled:packed.memoryEnabled,assistantVoice:packed.assistantVoice||null,rules:packed.rules||[]},coverage:"summary-only",readRequired:"read_advisor_context",reason:"Scoped data exceeds the startup budget; read before any substantive action."};
}
module.exports={version:manifest.version,manifest,moduleText,roleText,eventText,contextData,hash,conversationInstructions};
