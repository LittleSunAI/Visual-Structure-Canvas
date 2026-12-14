"use strict";
const fs=require('node:fs'),path=require('node:path');
const {AtomicJsonStore}=require('../../multi-project/atomic-json-store');
const schemaVersion='CanvasUserRulesView.v1',safeId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,140}$/.test(value);
const error=message=>Object.assign(Error(message),{code:'RULES_VIEW_INVALID'});
function empty(){return {schemaVersion,revision:0,favorites:[],favoritesOnly:false,sidebarWidth:null};}
class UserRulesViewState{
 constructor({dataRoot}){this.file=path.join(dataRoot,'settings','user-rules-view.json');}
 read(){let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(this.file)));}catch(e){if(e.code==='ENOENT')return empty();throw error('Не удалось прочитать избранные проекты и ширину списка. Файл сохранён.');}
  if(value?.schemaVersion!==schemaVersion||!Number.isSafeInteger(value.revision)||value.revision<0||!Array.isArray(value.favorites)||value.favorites.some(id=>!safeId(id))||new Set(value.favorites).size!==value.favorites.length||typeof value.favoritesOnly!=='boolean'||value.sidebarWidth!==null&&(!Number.isFinite(value.sidebarWidth)||value.sidebarWidth<168||value.sidebarWidth>720))throw error('Неизвестная или повреждённая версия настроек окна правил. Файл сохранён.');return value;
 }
 async update(request){if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).some(k=>!['projectId','starred','favoritesOnly','sidebarWidth'].includes(k)))throw error('Некорректная настройка окна правил.');const value=this.read();
  if('projectId'in request||'starred'in request){if(!safeId(request.projectId)||typeof request.starred!=='boolean')throw error('Нужен точный проект для отметки избранного.');const set=new Set(value.favorites);request.starred?set.add(request.projectId):set.delete(request.projectId);value.favorites=[...set];}
  if('favoritesOnly'in request){if(typeof request.favoritesOnly!=='boolean')throw error('Некорректный фильтр избранного.');value.favoritesOnly=request.favoritesOnly;}
  if('sidebarWidth'in request){if(!Number.isFinite(request.sidebarWidth)||request.sidebarWidth<168||request.sidebarWidth>720)throw error('Недопустимая ширина списка проектов.');value.sidebarWidth=Math.round(request.sidebarWidth);}
  value.revision++;await new AtomicJsonStore({filePath:this.file}).write(value);return value;
 }
}
module.exports={UserRulesViewState};
