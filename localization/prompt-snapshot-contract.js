'use strict';
const crypto=require('node:crypto'),{assertLocale}=require('./locale-contract');
const {canonical,digest}=require('./snapshot-digest');
const same=(left,right)=>JSON.stringify(canonical(left))===JSON.stringify(canonical(right));
const revisionFor=hash=>2**51+parseInt(hash.slice(7,19),16);
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('\0')===[...keys].sort().join('\0');
function invalid(){throw Object.assign(new Error('Localized instruction snapshot identity or checksum is invalid.'),{code:'RECONCILE_REQUIRED'});}
const {BODIES,LEGACY_BODIES,EXTENDED_BODIES,CONTEXT_BODIES,partId}=require('../project-workflow/project-instruction-parts');
const partIds=bodies=>Object.freeze(Object.keys(bodies).map(partId).sort());
const PART_IDS=partIds(LEGACY_BODIES);
const frozenVersions=Object.freeze({
 'ProjectPromptSnapshot.v2':{selection:'LocalizedPromptSelection.v1',dependencies:null},
 'ProjectPromptSnapshot.v3':{selection:'LocalizedPromptSelection.v2',dependencies:PART_IDS},
 'ProjectPromptSnapshot.v4':{selection:'LocalizedPromptSelection.v3',dependencies:partIds(EXTENDED_BODIES)},
 'ProjectPromptSnapshot.v5':{selection:'LocalizedPromptSelection.v4',dependencies:partIds(CONTEXT_BODIES)},
 'ProjectPromptSnapshot.v6':{selection:'LocalizedPromptSelection.v5',dependencies:partIds(BODIES)}
});
const isFrozenPromptSnapshot=value=>Object.hasOwn(frozenVersions,value?.schemaVersion);
function validateDependencies(dependencies,locale,expected){
 if(!exact(dependencies,expected))invalid();
 for(const [id,entry]of Object.entries(dependencies)){
  if(!exact(entry,['schemaVersion','promptId','locale','sourceVersion','sourceHash','translationRevision','body','bodyHash','catalogVersion'])||entry.schemaVersion!=='LocalizedInstruction.v1'||entry.promptId!==id||entry.locale!==locale||typeof entry.sourceVersion!=='string'||!entry.sourceVersion||!/^sha256:[a-f0-9]{64}$/.test(entry.sourceHash)||typeof entry.body!=='string'||!entry.body.trim()||Buffer.byteLength(entry.body,'utf8')>65536||entry.bodyHash!=='sha256:'+crypto.createHash('sha256').update(entry.body,'utf8').digest('hex'))invalid();
  if(locale==='ru'?(entry.translationRevision!==null||entry.catalogVersion!==null||entry.bodyHash!==entry.sourceHash):(!Number.isSafeInteger(entry.translationRevision)||entry.translationRevision<1||!/^instructions-project-[a-f0-9]{20}$/.test(entry.catalogVersion)))invalid();
 }
}
function validateLocalizedPromptSnapshot(value){
 if(!isFrozenPromptSnapshot(value))invalid();
 const definition=frozenVersions[value.schemaVersion],composed=definition.dependencies!==null;
 if(!exact(value,['schemaVersion','projectId','revision','entries','createdAt','selection',...(composed?['dependencies']:[])])||!Number.isFinite(Date.parse(value.createdAt)))invalid();
 const ref=value.selection;
 if(!exact(ref,['schemaVersion','projectId','sourceRevision','sourcePolicy','revision','locale','selectionHash','promptCount','builtinCount',...(composed?['dependencyCount']:[])])||ref.schemaVersion!==definition.selection||typeof ref.projectId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(ref.projectId)||!Number.isSafeInteger(ref.sourceRevision)||ref.sourceRevision<1||!['recorded','current-defaults'].includes(ref.sourcePolicy)||!/^sha256:[a-f0-9]{64}$/.test(ref.selectionHash)||ref.projectId!==value.projectId||ref.revision!==value.revision||ref.revision!==revisionFor(ref.selectionHash)||!Number.isSafeInteger(ref.builtinCount)||ref.builtinCount<(composed?0:1)||!Number.isSafeInteger(ref.promptCount)||ref.promptCount<ref.builtinCount||!value.entries||typeof value.entries!=='object'||Array.isArray(value.entries))invalid();
 try{assertLocale(ref.locale);}catch{invalid();}
 if(composed){const expected=definition.dependencies;if(ref.dependencyCount!==expected.length)invalid();validateDependencies(value.dependencies,ref.locale,expected);}
 const entries=Object.entries(value.entries);
 if(entries.length!==ref.promptCount||digest({projectId:ref.projectId,sourceRevision:ref.sourceRevision,sourcePolicy:ref.sourcePolicy,locale:ref.locale,entries:value.entries,promptCount:ref.promptCount,builtinCount:ref.builtinCount,...(composed?{dependencies:value.dependencies,dependencyCount:ref.dependencyCount}:{})})!==ref.selectionHash)invalid();
 for(const [id,entry]of entries)if(['__proto__','constructor','prototype'].includes(id)||!entry||entry.promptId!==id||entry.isDefault===true||typeof entry.body!=='string'||entry.hash!=='sha256:'+crypto.createHash('sha256').update(entry.body,'utf8').digest('hex')||typeof entry.version!=='string'||typeof entry.role!=='string'||typeof entry.enabled!=='boolean')invalid();
 return value;
}
function editableSnapshot(value){if(!isFrozenPromptSnapshot(value))return value;validateLocalizedPromptSnapshot(value);const {selection,dependencies,...snapshot}=value;return {...snapshot,schemaVersion:'ProjectPromptSnapshot.v1'};}
module.exports={PART_IDS,frozenVersions,isFrozenPromptSnapshot,canonical,digest,same,revisionFor,validateLocalizedPromptSnapshot,editableSnapshot};
