"use strict";

function normalizedSuggestions(params) {
  const seen = new Set();
  const suggestions = [];
  for (const value of params?.dictionarySuggestions || []) {
    const suggestion = String(value || "").trim();
    const key = suggestion.toLocaleLowerCase("ru-RU");
    if (!suggestion || seen.has(key)) continue;
    seen.add(key);
    suggestions.push(suggestion);
    if (suggestions.length >= 8) break;
  }
  return suggestions;
}

function createSpellcheckMenuTemplate(webContents, params) {
  const misspelledWord = String(params?.misspelledWord || "").trim();
  if (!params?.isEditable || !misspelledWord) return null;

  const suggestions = normalizedSuggestions(params);
  const template = suggestions.length
    ? suggestions.map(suggestion => ({
      label: suggestion,
      click: () => {
        if (!webContents.isDestroyed?.()) webContents.replaceMisspelling(suggestion);
      }
    }))
    : [{label: "Вариантов исправления нет", enabled: false}];

  template.push(
    {type: "separator"},
    {
      label: `Добавить «${misspelledWord}» в словарь`,
      click: () => {
        if (!webContents.isDestroyed?.()) {
          webContents.session.addWordToSpellCheckerDictionary(misspelledWord);
        }
      }
    },
    {type: "separator"},
    {label: "Отменить", role: "undo", enabled: Boolean(params.editFlags?.canUndo)},
    {label: "Повторить", role: "redo", enabled: Boolean(params.editFlags?.canRedo)},
    {type: "separator"},
    {label: "Вырезать", role: "cut", enabled: Boolean(params.editFlags?.canCut)},
    {label: "Копировать", role: "copy", enabled: Boolean(params.editFlags?.canCopy)},
    {label: "Вставить", role: "paste", enabled: Boolean(params.editFlags?.canPaste)},
    {label: "Выделить всё", role: "selectAll", enabled: Boolean(params.editFlags?.canSelectAll)}
  );
  return template;
}

const contextWindows = new Map();
const registeredIpc = new WeakSet();
function editorActions(params) {
  const items=[];
  if(params.misspelledWord){
    normalizedSuggestions(params).forEach((text,index)=>items.push({id:"spell:"+index,label:text,enabled:true}));
    items.push({id:"dictionary",label:`Добавить «${params.misspelledWord}» в словарь`,enabled:true},{separator:true});
  }
  for(const [id,label,flag]of [["undo","Отменить","canUndo"],["redo","Повторить","canRedo"],["cut","Вырезать","canCut"],["copy","Копировать","canCopy"],["paste","Вставить","canPaste"],["selectAll","Выделить всё","canSelectAll"]])items.push({id,label,enabled:Boolean(params.editFlags?.[flag])});
  return items;
}
function installEditBridge(ipcMain){
  if(!ipcMain||registeredIpc.has(ipcMain))return;
  registeredIpc.add(ipcMain);
  const owner=event=>{const state=contextWindows.get(event.sender.id);return state&&event.senderFrame===event.sender.mainFrame?state:null;};
  ipcMain.on("context-menu:ready",event=>{const state=owner(event);if(state)state.ready=true;});
  ipcMain.handle("context-menu:reply",(event,payload={})=>{
    const state=owner(event),request=state?.request;
    if(!request||request.id!==payload.requestId)return {accepted:false};
    clearTimeout(request.timer);request.timer=null;
    if(JSON.stringify(state.context())!==request.context){state.request=null;return {accepted:false};}
    if(payload.handled===true){request.handled=true;return {accepted:true};}
    state.request=null;request.fallback();return {accepted:false};
  });
  ipcMain.on("context-menu:dismiss",(event,id)=>{const state=owner(event);if(state?.request?.id===id){clearTimeout(state.request.timer);state.request=null;}});
  ipcMain.handle("context-menu:execute",(event,payload={})=>{
    const state=owner(event),request=state?.request;
    if(!request||!request.handled||request.id!==payload.requestId||Date.now()>request.expires||JSON.stringify(state.context())!==request.context)throw Error("Контекст редактирования изменился. Откройте меню заново.");
    const action=request.actions.find(item=>item.id===payload.action&&item.enabled);
    if(!action)throw Error("Действие редактирования недоступно.");
    state.request=null;clearTimeout(request.timer);
    if(event.sender.isDestroyed()||request.frame!==event.sender.mainFrame)throw Error("Редактор уже закрыт.");
    if(action.id.startsWith("spell:")){const text=request.suggestions[Number(action.id.slice(6))];if(!text)throw Error("Исправление недоступно.");event.sender.replaceMisspelling(text);}
    else if(action.id==="dictionary")event.sender.session.addWordToSpellCheckerDictionary(request.word);
    else if(["undo","redo","cut","copy","paste","selectAll"].includes(action.id))event.sender[action.id]();
    return {ok:true};
  });
}
function installSpellcheckContextMenu(window, Menu, bridge = null) {
  const state={window,ready:false,request:null,context:bridge?.context||(()=>null)};
  if(bridge?.ipcMain){
    const webContents=window.webContents,ownerId=webContents.id;
    contextWindows.set(ownerId,state);
    installEditBridge(bridge.ipcMain);
    webContents.once("destroyed",()=>{
      clearTimeout(state.request?.timer);
      contextWindows.delete(ownerId);
    });
  }
  window.webContents.on("context-menu", (event, params) => {
    const template = createSpellcheckMenuTemplate(window.webContents, params);
    const fallback=()=>{if(template&&!window.webContents.isDestroyed?.())Menu.buildFromTemplate(template).popup({window,frame:params.frame||undefined});};
    if(!bridge||!state.ready||!params.isEditable||params.frame!==window.webContents.mainFrame){if(!template)return;event.preventDefault();fallback();return;}
    event.preventDefault();clearTimeout(state.request?.timer);
    const id=require("node:crypto").randomUUID(),actions=editorActions(params);
    const request={id,actions,context:JSON.stringify(state.context()),frame:params.frame,suggestions:normalizedSuggestions(params),word:String(params.misspelledWord||""),handled:false,expires:Date.now()+120000,fallback,timer:null};
    state.request=request;
    request.timer=setTimeout(()=>{if(state.request===request){state.request=null;fallback();}},500);
    window.webContents.send("context-menu:request",{requestId:id,frameIsMain:true,actions,menuSourceType:params.menuSourceType,x:params.x,y:params.y});
  });
}

module.exports = {createSpellcheckMenuTemplate, installSpellcheckContextMenu, normalizedSuggestions, editorActions};
