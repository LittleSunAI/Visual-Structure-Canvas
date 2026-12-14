"use strict";
const crypto=require("crypto"),{unitBasis}=require("./page-plan");
const fault=(message,code="UI_DESIGN_SCOPE_INVALID")=>Object.assign(new Error(message),{code});
function pageBasis(state,screenId){
 const unit=state.plan?.units.find(item=>item.screenId===screenId),screen=state.screens.find(item=>item.id===screenId);
 const selections=Object.fromEntries(Object.entries(state.currentAssembly.selections).filter(([key])=>key.startsWith(screenId+"/")));
 const previewSelections=Object.fromEntries(Object.entries(state.currentAssembly.previewSelections||{}).filter(([key])=>key===screenId||key==="whole"));
 const sceneSelections=Object.fromEntries(Object.entries(state.currentAssembly.sceneSelections||{}).filter(([key])=>key.startsWith(screenId+"/")));
 const selected=new Set([...Object.values(selections),...Object.values(previewSelections),...Object.values(sceneSelections).flat()]);
 const documents={};for(const role of ["analyst","layout","designer"]){const job=[...state.jobs].reverse().find(j=>j.role===role&&j.scope?.screenId===screenId&&j.documents?.[role]);if(job)documents[role]=job.documents[role].sha256;}
 return crypto.createHash("sha256").update(JSON.stringify({unit:unit?unitBasis(unit):null,screen:screen||null,documents,theme:state.currentAssembly.theme,preferences:state.settings.preferences,criteria:state.settings.criteria,review:state.settings.review,generation:state.settings.generation,variation:state.settings.variation,selections,previewSelections,materials:state.materials.filter(item=>selected.has(item.id)),previews:(state.workingPreviews||[]).filter(item=>selected.has(item.id)),...(Object.keys(sceneSelections).length?{sceneSelections}:{})})).digest("hex");
}
function captureScope(state,scope){
 if(!scope)return null;
 const {screenId}=scope,unit=state.plan?.units.find(item=>item.screenId===screenId),screen=state.screens.find(item=>item.id===screenId);
 if(typeof screenId!=="string"||(!unit&&!screen))throw fault("Назначенный экран не найден.");
 const partIds=[...new Set(scope.partIds||[])];
 if(!Array.isArray(scope.partIds||[])||partIds.some(id=>typeof id!=="string"||!screen?.parts?.some(part=>part.id===id)))throw fault("Назначенная часть экрана не найдена.");
 return {screenId,partIds,basis:pageBasis(state,screenId)};
}
function isCurrent(state,scope){return !scope||scope.basis===pageBasis(state,scope.screenId);}
function acceptedPage(state,screenId){
 const basis=pageBasis(state,screenId);
 const review=[...state.jobs].reverse().find(job=>job.role==="reviewer"&&job.scope?.screenId===screenId&&isCurrent(state,job.scope));
 return review?.status==="complete"&&review.result?.verdict==="pass"&&state.demonstrations.some(demo=>demo.acceptedPage?.screenId===screenId&&demo.acceptedPage.basis===basis&&demo.acceptedPage.reviewJobId===review.id);
}
function dependenciesReady(state,scope){
 if(!scope||!state.plan)return true;
 if(!state.plan.acceptedBy)return false;
 const unit=state.plan.units.find(item=>item.screenId===scope.screenId);
 return Boolean(unit&&unit.dependsOn.every(screenId=>acceptedPage(state,screenId)));
}
function assertScopeWrite(state,job){
 if(state.hold||!["dispatching","running"].includes(job?.status))throw fault("Поручение приостановлено или завершено.","UI_DESIGN_PAUSED");
 if(!isCurrent(state,job.scope))throw fault("Основа назначенного экрана изменилась; прежний результат не изменяет текущий выбор.","UI_DESIGN_SCOPE_STALE");
}
function scopedState(state,scope){
 if(!scope)return state;
 const {screenId,partIds}=scope,scoped=structuredClone(state);
 scoped.scope=scope;
 scoped.screens=state.screens.filter(s=>s.id===screenId).map(s=>({...s,...(partIds.length?{parts:s.parts.filter(p=>partIds.includes(p.id))}:{})}));
 scoped.materials=state.materials.filter(m=>!m.screenId||m.screenId===screenId&&(!partIds.length||!m.partId||partIds.includes(m.partId)));
 scoped.workingPreviews=(state.workingPreviews||[]).filter(p=>!p.screenId||p.screenId===screenId);
 scoped.currentAssembly.selections=Object.fromEntries(Object.entries(state.currentAssembly.selections).filter(([key])=>{const [s,p]=key.split("/");return s===screenId&&(!partIds.length||p==="whole"||partIds.includes(p));}));
 scoped.currentAssembly.previewSelections=Object.fromEntries(Object.entries(state.currentAssembly.previewSelections||{}).filter(([key])=>key===screenId||key==="whole"));
 if(state.currentAssembly.sceneSelections)scoped.currentAssembly.sceneSelections=Object.fromEntries(Object.entries(state.currentAssembly.sceneSelections).filter(([key])=>{const [s,p]=key.split("/");return s===screenId&&(!partIds.length||p==="whole"||partIds.includes(p));}));
 scoped.jobs=state.jobs.filter(job=>!job.scope||job.scope.screenId===screenId);
 return scoped;
}
module.exports={pageBasis,captureScope,isCurrent,acceptedPage,dependenciesReady,assertScopeWrite,scopedState};
