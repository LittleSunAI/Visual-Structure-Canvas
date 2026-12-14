'use strict';
((global)=>{
 const states=new WeakMap();
 function state(input,entry){let value=states.get(input);if(!value||value.promptId!==entry.promptId||value.sourceHash!==entry.hash){value={promptId:entry.promptId,sourceHash:entry.hash,nativeBody:entry.body,displayBody:entry.body,locale:null,generation:0,pending:false,dirty:false};states.set(input,value);input.addEventListener('input',()=>{const current=states.get(input);if(current){current.dirty=input.value!==current.displayBody;current.generation++;current.pending=false;}});}return value;}
 async function show(input,entry,{current=()=>true,onError=()=>{}}={}){
  if(!input||!entry||entry.isDefault!==true||typeof entry.body!=='string'||!global.CanvasI18n?.getState().applied||!global.desktopAPI?.localization?.previewInstruction)return false;
  const saved=state(input,entry),locale=global.CanvasI18n.getState().applied.locale;
  if(input.value!==saved.displayBody){saved.dirty=true;return false;}
  if(saved.dirty||saved.locale===locale||saved.pending===locale)return false;
  const generation=++saved.generation;saved.pending=locale;
  try{
   const result=await global.desktopAPI.localization.previewInstruction({locale,promptId:entry.promptId,sourceVersion:entry.version,sourceHash:entry.hash});
   if(states.get(input)!==saved||saved.generation!==generation||saved.dirty||!input.isConnected||!current()||global.CanvasI18n.getState().applied.locale!==locale||input.value!==saved.displayBody)return false;
   if(result?.schemaVersion!=='LocalizedInstruction.v1'||result.locale!==locale||result.promptId!==entry.promptId||result.sourceVersion!==entry.version||result.sourceHash!==entry.hash||typeof result.body!=='string')throw new Error('Instruction preview source identity changed.');
   const focus=document.activeElement===input,start=input.selectionStart,end=input.selectionEnd,scroll=input.scrollTop;
   input.value=result.body;saved.displayBody=result.body;saved.locale=locale;
   if(focus&&input.setSelectionRange)input.setSelectionRange(Math.min(start,input.value.length),Math.min(end,input.value.length));input.scrollTop=scroll;return true;
  }catch(error){if(saved.generation===generation&&current())onError(error);return false;}
  finally{if(saved.generation===generation)saved.pending=false;}
 }
 function unchanged(input){const value=states.get(input);return Boolean(value&&!value.dirty&&input.value===value.displayBody);}
 function saveBody(input){const value=states.get(input);return value&&unchanged(input)?value.nativeBody:input.value;}
 global.CanvasInstructionEditor={show,unchanged,saveBody};
})(window);
