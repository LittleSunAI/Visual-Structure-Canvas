'use strict';
const {createHash}=require('node:crypto');
const definitions={
 inventory:{key:'cc.logging.summary.inventory',text:'Найдено {files} исходных файлов, {excluded} исключено.',parameters:['files','excluded']},
 prepared:{key:'cc.logging.summary.prepared',text:'Подготовлено {points} точек.',parameters:['points']},
 evidenceGap:{key:'cc.logging.summary.evidenceGap',text:'Добавление сохранено выключенным: недостаточно подтверждений. Можно повторить проверку.',parameters:[]},
 verificationIncomplete:{key:'cc.logging.summary.verificationIncomplete',text:'Добавление сохранено выключенным; проверка не завершена.',parameters:[]},
 installed:{key:'cc.logging.summary.installed',text:'Установлено {points} точек; независимая проверка установки пройдена. Работа продукта и получение событий требуют его запуска.',parameters:['points']},
 empty:{key:'cc.logging.summary.empty',text:'Новых поддержанных мест для установки нет. Исходники не изменены.',parameters:[]}
};
const unclearReplies=new Map([
 ['Советчик не вернул ответ.','advisorEmpty'],
 ['Ответ не содержит однозначно выбранных реальных мест.','analyzerNoSelection'],
 ['Нет однозначного итога проверки плана или замечания не привязаны к местам.','reviewUnclear'],
 ['Ответ сохранён, но действие не определено.','actionUnclear']
]);
function errorCaption(error){
 if(error?.code!=='LOGGING_MODEL_UNCLEAR')return null;
 const kind=unclearReplies.get(error.message);
 return kind?{key:'cc.logging.error.'+kind,source:error.message}:null;
}
const hash=value=>'sha256:'+createHash('sha256').update(value,'utf8').digest('hex');
const sameKeys=(value,keys)=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('\0')===[...keys].sort().join('\0'));
function rendered(definition,args){
 if(!sameKeys(args,definition.parameters)||Object.values(args).some(value=>!Number.isSafeInteger(value)||value<0))throw Error('Invalid Logging summary parameters.');
 return definition.text.replace(/\{(\w+)\}/gu,(_,key)=>String(args[key]));
}
function assign(state,code,args={}){
 if(!Object.hasOwn(definitions,code))throw Error('Unknown Logging summary.');
 const summary=rendered(definitions[code],args);
 state.summary=summary;
 state.summaryPresentation={schemaVersion:'LoggingSummaryPresentation.v1',code,args:{...args},sourceHash:hash(summary)};
}
function read(state){
 try{
  const value=state.summaryPresentation;
  if(!sameKeys(value,['schemaVersion','code','args','sourceHash'])||value.schemaVersion!=='LoggingSummaryPresentation.v1'||!Object.hasOwn(definitions,value.code))return null;
  const definition=definitions[value.code],text=rendered(definition,value.args);
  if(state.summary!==text||value.sourceHash!==hash(text))return null;
  return {key:definition.key,source:definition.text,args:{...value.args}};
 }catch{return null;}
}
module.exports={assign,read,errorCaption,definitions};
