"use strict";
const fs=require('node:fs/promises'),crypto=require('node:crypto');
const {CanvasRepository}=require('../canvas-addressed/canvas-repository');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {validateSpaceIndex}=require('../implementation-map/spaces');
const fail=(code,message)=>Object.assign(Error(message),{code});
const digest=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function readIdeasCanvas(catalog,request){
 const context=await catalog.resolveReadonly(request.projectId),repo=new CanvasRepository({storeRoot:context.canvasStoreRoot});
 const canonical=await fs.lstat(context.paths.canvasIndex).then(s=>{if(s.isSymbolicLink())throw fail('TARGET_MISMATCH','Источник карты перенаправлен.');return s.isFile();}).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
 const source=canonical?await repo.loadIndex():await repo.readJson(context.paths.projectJson,16*1024*1024);
 if(!source)throw fail('ADVISOR_CANVAS_UNAVAILABLE','Сохранённая карта отсутствует.');
 const revision=digest(source);if(request.expectedRevision&&request.expectedRevision!==revision)throw fail('STALE_REVISION','Карта изменилась; прочитайте её заново.');
 const space=canonical?validateSpaceIndex(source).ideas:null;
 const nodes=canonical?(space.capsuleIds||[]).map(id=>({id,...source.capsules[id]})):(source.nodes||[]);
 const groups=canonical?(space.groupIds||[]).map(id=>({id,...source.groups[id]})):(source.layouts||[]);
 const base={projectId:context.projectId,space:'ideas',readOnly:true,revision,section:request.section,coverage:{complete:true,savedOnly:true}};
 let result;
 if(request.section==='overview')result={...base,capsuleCount:nodes.length,groupCount:groups.length};
 else if(['capsules','groups'].includes(request.section)){
  const all=request.section==='capsules'?nodes:groups,offset=request.offset||0;
  if(!Number.isSafeInteger(offset)||offset<0||offset>all.length)throw fail('ADVISOR_PAGE_INVALID','Недопустимая позиция карты.');
  const rows=all.slice(offset,offset+30).map(v=>({id:v.id,title:String(v.title||v.name||v.id).slice(0,240),type:v.type??null,category:v.category??null,groupIds:v.groupIds||[],memberIds:v.memberIds||[]}));
  result={...base,items:rows,total:all.length,...(offset+rows.length<all.length?{continuation:{offset:offset+rows.length,expectedRevision:revision}}:{})};
 }else if(request.section==='materials'){
  const selected=nodes.find(v=>v.id===request.capsuleId);if(!selected)throw fail('ADVISOR_CAPSULE_UNAVAILABLE','Капсула отсутствует в карте идей.');
  const body=canonical?(await repo.readCapsule(selected.id)).body:selected,content=body.content||body;
  if(request.documentId){if(!canonical)throw fail('ADVISOR_MATERIAL_UNAVAILABLE','Документ не имеет канонического адреса.');result={...base,document:await repo.readCapsuleDocumentOnce(selected.id,request.documentId)};}
  else result={...base,capsuleId:selected.id,title:body.title||selected.title,content:{text:content.text??content.description??null},documents:canonical&&content.documentSet?['technical',...(content.documentSet.additional||[])].map(id=>({documentId:id})):[],attachments:(content.attachments||body.attachments||[]).map(a=>({id:a.id,name:a.name,type:a.type,status:a.available===false?'unavailable':'metadata-only',reason:'Содержимое вложения требует адресного чтения; внешний файл не открывался.'}))};
 }else throw fail('ADVISOR_READ_VIEW','Неизвестный раздел карты.');
 // Repository reads do not repair, initialize, migrate, lock, or save anything.
 const after=await repo.readJson(canonical?context.paths.canvasIndex:context.paths.projectJson,16*1024*1024);
 if(digest(after)!==revision)throw fail('STALE_REVISION','Карта изменилась во время чтения.');
 return result;
}
module.exports={readIdeasCanvas};
