"use strict";
// Visual references share existing materials/previews, themes and assemblies.
// A scene choice never replaces the underlying page/part selection.
function sceneItem(state,sceneId){return [...state.materials,...(state.workingPreviews||[])].find(item=>item.id===sceneId&&item.kind==="scene");}
function sceneKey(state,item){
 const screen=state.screens.find(screen=>screen.id===item?.screenId);
 if(!screen||item.partId&&!screen.parts?.some(part=>part.id===item.partId))throw Error("Назначьте сцену текущему экрану/части.");
 return `${item.screenId}/${item.partId||"whole"}`;
}
function sceneThemeCompatible(state,item){
 if(!item.themeId)return true;
 const seen=new Set();let themeId=state.currentAssembly.theme;
 while(themeId&&!seen.has(themeId)){if(themeId===item.themeId)return true;seen.add(themeId);themeId=state.themes?.find(theme=>theme.id===themeId)?.baseThemeId;}
 return false;
}
function validateSceneSelections(state){
 const selections=state.currentAssembly.sceneSelections;if(selections===undefined)return;
 if(!selections||typeof selections!=="object"||Array.isArray(selections))throw Error("Повреждён выбор сцен.");
 for(const [key,ids]of Object.entries(selections)){
  if(!Array.isArray(ids)||new Set(ids).size!==ids.length)throw Error("Повреждены ссылки сцен.");
  for(const id of ids){const item=sceneItem(state,id);if(!item||sceneKey(state,item)!==key||!sceneThemeCompatible(state,item))throw Error("Сцена не принадлежит выбранной области/теме.");}
 }
}
function moveSceneSelection(state,item,previousKey){
 const selections=state.currentAssembly.sceneSelections;if(!previousKey||!selections?.[previousKey]?.includes(item.id))return;
 selections[previousKey]=selections[previousKey].filter(id=>id!==item.id);if(!selections[previousKey].length)delete selections[previousKey];
 const key=sceneKey(state,item);(selections[key]||=[]).push(item.id);
}
function pruneRemovedSceneAreas(state){
 const selections=state.currentAssembly.sceneSelections;if(!selections)return;
 for(const [key,ids]of Object.entries(selections)){selections[key]=ids.filter(id=>{const item=sceneItem(state,id);try{return item&&sceneKey(state,item)===key;}catch{return false;}});if(!selections[key].length)delete selections[key];}
}
async function selectScene(store,taskId,sceneId,{enabled=true,jobId=null}={}){
 return store.mutate(taskId,state=>{
  const item=sceneItem(state,sceneId),key=sceneKey(state,item),job=jobId&&state.jobs.find(j=>j.id===jobId);
  if(job?.scope){require("./job-scope").assertScopeWrite(state,job);if(item.screenId!==job.scope.screenId||job.scope.partIds.length&&!job.scope.partIds.includes(item.partId))throw Error("Сцена вне порученной области.");}
  if(!sceneThemeCompatible(state,item))throw Error("Сцена принадлежит другой теме; основной вид не переключён.");
  validateSceneSelections(state);const selections=state.currentAssembly.sceneSelections||{},current=selections[key]||[];
  if(enabled){state.currentAssembly.sceneSelections=selections;selections[key]=current.includes(sceneId)?current:[...current,sceneId];}
  else if(selections[key]){selections[key]=current.filter(id=>id!==sceneId);if(!selections[key].length)delete selections[key];}
  if(job?.scope)job.scope.basis=require("./job-scope").pageBasis(state,job.scope.screenId);
  return {sceneId,enabled:Boolean(enabled),screenId:item.screenId,partId:item.partId||null};
 });
}
module.exports={sceneItem,sceneKey,sceneThemeCompatible,validateSceneSelections,moveSceneSelection,pruneRemovedSceneAreas,selectScene};
