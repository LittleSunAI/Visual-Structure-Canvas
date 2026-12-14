"use strict";
const catalog=require("./catalog");
const excluded=new Set(["project-snapshot","auxiliary","advisor-direct"]);
function recipient(options={}){
 if(options.userRulesTarget)return catalog.address(options.userRulesTarget);
 let instrument=catalog.instrument(options.userRulesInstrument||options.ownerKind||"project-workflow");
 if(excluded.has(instrument))return null;
 if(!catalog.find(instrument))throw Object.assign(Error("Не определён инструмент получателя правил: "+instrument),{code:"RULES_DISPATCH_TARGET"});
 let role=options.userRulesRole||options.role||options.channel||null;
 if(instrument==="idea-architect"){
  const kind=String(options.kind||options.stage||"");
  role=kind==="PLAN_AUTHOR"?"plan-author":kind==="PLAN_REVIEWER"?"plan-reviewer":/CHECK|REVIEW|AUDIT/.test(kind)?"reviewer":options.stage==="IDEA"?"advisor":options.stage==="TECH"?"thinker":options.role||"author";
 }
 if(instrument==="project-workflow")role=role||"executor";
 return {instrument,role};
}
async function dispatchSnapshot(service,options){
 if(!service)return null;
 const who=recipient(options);if(!who)return null;
 const root=options.conversationProjectRoot||options.projectPath||options.projectRoot||null;
 const target=who.projectId!==undefined?who:service.targetForRoot(root,who.instrument,who.role);
 if(options.userRulesSnapshot){const pinned=options.userRulesSnapshot;if(catalog.key(pinned.target)!==catalog.key(target)||!Array.isArray(pinned.entries)||typeof pinned.text!=='string'||require('./service').digest(pinned.text)!==pinned.hash)throw Object.assign(Error('Сохранённый снимок правил не соответствует исходному запросу.'),{code:'RULES_SNAPSHOT_INVALID'});await options.onUserRulesSnapshot?.(pinned);return pinned;}
 await service.enqueue(()=>service.ensureProject(target.projectId));
 let snapshot=service.resolve(target,{legacyEnabled:options.userRulesLegacyEnabled===true||options.applyProjectRulesToSmartMemory===true});
 if(options.userRulesLinkedTarget){
  const linked=catalog.address({...options.userRulesLinkedTarget,projectId:target.projectId});
  if(!['project-content','ui-design'].includes(linked.instrument)||target.instrument!=='project-workflow')throw Object.assign(Error('Недопустимый связанный получатель правил.'),{code:'RULES_LINKED_TARGET'});
  const parent=service.resolve(linked),entries=[...snapshot.entries],ids=new Set(entries.map(e=>e.id));
  // Program/project common sources already belong to the actual workflow role.
  // Add only the linked parent's own rules, once by source ID, never by text.
  for(const e of parent.entries)if(e.target.instrument===linked.instrument&&!ids.has(e.id)){entries.push(e);ids.add(e.id);}
  snapshot={...snapshot,entries,linkedTargets:[linked]};
 }
 const locale=options.userRulesLocale??options.instructionSet?.locale??'ru';
 if(locale!=='ru'||options.userRulesLinkedTarget)snapshot=require('./service').formatSnapshot(snapshot,{locale});
 await options.onUserRulesSnapshot?.(snapshot);
 return snapshot;
}
function append(base,snapshot){return [base,snapshot?.text].filter(Boolean).join("\n\n");}
function receipt(snapshot){return snapshot?{target:snapshot.target,...(snapshot.linkedTargets?{linkedTargets:snapshot.linkedTargets}:{}),hash:snapshot.hash,entries:snapshot.entries.map(({id,revision})=>({id,revision})),revisions:snapshot.revisions||[],excluded:snapshot.excluded||[],delivery:snapshot.delivery||null}:null;}
module.exports={recipient,dispatchSnapshot,append,receipt};
