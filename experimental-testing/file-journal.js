"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {safeRelative,assertNoLinks,hashFile,expectFile,verifyObject,replaceFile}=require('./file-operations');
function stopped(signal){if(signal?.aborted)throw Object.assign(new Error('Операция остановлена.'),{code:'OPERATION_STOPPED'});}
function journalStore(paths,id){if(!/^(application|revert|restore)-[a-z0-9-]+$/i.test(String(id)))throw Object.assign(new Error('Некорректный адрес журнала.'),{code:'INVALID_TESTING_JOURNAL'});return new AtomicJsonStore({filePath:path.join(paths.journal,id,'journal.json')});}
async function save(paths,journal){journal.updatedAt=new Date().toISOString();await journalStore(paths,journal.applicationId).write(journal);}
async function create(paths,data){const applicationId=data.applicationId||`${data.kind==='restore'?'restore':data.kind==='promotion-revert'?'revert':'application'}-${crypto.randomUUID()}`,journal={schemaVersion:1,...data,applicationId,status:'PREPARED',createdAt:new Date().toISOString()};await save(paths,journal);return journal;}
function subject(journal){
 const invalid=()=>{throw Object.assign(new Error('Не подтверждён точный предмет файлового журнала.'),{code:'INVALID_TESTING_JOURNAL'});};
 if(journal?.schemaVersion!==1||!['restore','promotion-confirm','promotion-revert'].includes(journal.kind)||!Array.isArray(journal.entries)||journal.entries.length>10000||typeof journal.createdAt!=='string'||journal.createdAt.length>64)invalid();
 const keys=['applicationId','kind','operationId','taskId','sourceRoot','candidateId','candidateRevision','runId','candidateVariantId','sourceAnchorId','revertsApplicationId','variantId','baselineId','createdAt'],identity=Object.fromEntries(keys.map(key=>[key,journal[key]??null]));
 if(Object.values(identity).some(value=>value!==null&&typeof value!=='string'&&!Number.isSafeInteger(value))||Object.values(identity).some(value=>typeof value==='string'&&value.length>8192))invalid();
 identity.entries=journal.entries.map(row=>{if(!row||typeof row.path!=='string'||!row.path||row.path.length>4096||[row.beforeHash,row.afterHash].some(hash=>hash!==null&&!/^sha256:[a-f0-9]{64}$/i.test(hash)))invalid();return{path:row.path,beforeHash:row.beforeHash,afterHash:row.afterHash};});
 const serialized=JSON.stringify(identity);if(Buffer.byteLength(serialized,'utf8')>4*1024*1024)throw Object.assign(new Error('Предмет журнала превышает допустимый объём.'),{code:'READ_LIMIT'});return 'sha256:'+crypto.createHash('sha256').update(serialized).digest('hex');
}
async function readReadonly(paths,journalId,{signal=null}={}){
 const store=journalStore(paths,journalId);await assertNoLinks(paths.root,store.filePath);const value=await store.readBounded(null,{signal,maxBytes:4*1024*1024});await assertNoLinks(paths.root,store.filePath);
 if(!value||value.applicationId!==journalId)throw Object.assign(new Error('Точный файловый журнал отсутствует.'),{code:'TESTING_JOURNAL_NOT_OWNED'});subject(value);return value;
}
async function resume({paths,root,journalId,expectedSubject,signal=null,suffix='promotion'}){
 if(!/^sha256:[a-f0-9]{64}$/.test(expectedSubject||''))throw Object.assign(new Error('Продолжение требует сохранённого предмета журнала.'),{code:'TESTING_JOURNAL_NOT_OWNED'});
 const journal=await readReadonly(paths,journalId,{signal}),physical=require('../multi-project/model-source-permissions').physicalPath;
 if(typeof journal.operationId!=='string'||!journal.operationId||typeof journal.taskId!=='string'||!journal.taskId||subject(journal)!==expectedSubject||physical(root)!==physical(journal.kind==='restore'?paths.worktree:journal.sourceRoot||''))throw Object.assign(new Error('Предмет или исходный каталог файловой операции изменился.'),{code:'TESTING_JOURNAL_NOT_OWNED'});
 // A committed transaction is a saved result, never a request to apply again.
 // Any external bytes, including edits after a rollback, remain untouched.
 const facts=await bytes(root,journal.entries);
 if(journal.status==='COMMITTED'){
  if(!facts.allAfter)throw Object.assign(new Error('После применения появились другие байты; повторная запись заблокирована.'),{code:'TESTING_FILE_CONFLICT'});return journal;
 }
 if(!['PREPARED','ROLLED_BACK'].includes(journal.status))throw Object.assign(new Error('Незавершённый журнал требует штатного адресного восстановления.'),{code:'TESTING_RECOVERY_REQUIRED'});
 if(!facts.allBefore)throw Object.assign(new Error('Перед продолжением появились другие байты; они сохранены.'),{code:'TESTING_FILE_CONFLICT'});
 await apply({paths,root,journal,signal,suffix});return journal;
}
async function preflight(paths,root,entries,signal){const seen=new Set();for(const change of entries){stopped(signal);safeRelative(root,change.path);if(seen.has(change.path))throw Object.assign(new Error('Повторный путь в файловой операции.'),{code:'INVALID_TESTING_JOURNAL'});seen.add(change.path);await expectFile(root,change.path,change.beforeHash);if(change.beforeHash)await verifyObject(paths,change.beforeHash);if(change.afterHash)await verifyObject(paths,change.afterHash);}}
async function bytes(root,entries){if(!Array.isArray(entries)||entries.some(row=>!row||typeof row.path!=='string'||!Object.hasOwn(row,'beforeHash')||!Object.hasOwn(row,'afterHash')||[row.beforeHash,row.afterHash].some(hash=>hash!==null&&!/^sha256:[a-f0-9]{64}$/i.test(hash))))throw Object.assign(new Error('Повреждена запись файловой операции. Исходные файлы сохранены.'),{code:'INVALID_TESTING_JOURNAL'});const rows=[];for(const change of entries){const file=safeRelative(root,change.path);await assertNoLinks(root,file);const actual=await hashFile(file);rows.push({path:change.path,actual,before:actual===(change.beforeHash||null),after:actual===(change.afterHash||null)});}return {rows,allBefore:rows.every(row=>row.before),allAfter:rows.every(row=>row.after),conflicts:rows.filter(row=>!row.before&&!row.after)};}
async function apply({paths,root,journal,signal=null,suffix='promotion'}){
 // No original file is touched until every required object/path is validated.
 try{await preflight(paths,root,journal.entries,signal);}catch(error){journal.status='ROLLED_BACK';journal.error={code:error.code||'TESTING_PREFLIGHT_FAILED',message:error.message};await save(paths,journal).catch(()=>{});error.restoreState='ROLLED_BACK';error.journalId=journal.applicationId;throw error;}
 const written=[];
 try{journal.status='APPLYING';await save(paths,journal);for(const change of journal.entries){stopped(signal);await replaceFile({paths,root,relative:change.path,expected:change.beforeHash,next:change.afterHash,signal,suffix});written.push(change);}stopped(signal);journal.status='COMMITTED';journal.committedAt=new Date().toISOString();await save(paths,journal);return journal;}
 catch(error){
  // A persisted COMMITTED receipt is the boundary. A failed commit receipt still
  // belongs to the reversible operation; rollback touches only our own bytes.
  journal.status='ROLLING_BACK';journal.error={code:error.code||'TESTING_FILE_OPERATION_FAILED',message:error.message};await save(paths,journal).catch(()=>{});let recoveryRequired=false;
  for(const change of written.reverse())try{await replaceFile({paths,root,relative:change.path,expected:change.afterHash,next:change.beforeHash,suffix:suffix==='revert'?'revert-rollback':suffix==='restore'?'restore-rollback':'rollback'});}catch(_){recoveryRequired=true;}
  journal.status=recoveryRequired?'RECOVERY_REQUIRED':'ROLLED_BACK';await save(paths,journal).catch(()=>{});error.restoreState=journal.status;error.journalId=journal.applicationId;throw error;
 }
}
async function inspect(paths,root,journal){const facts=await bytes(root,journal.entries);if(journal.status==='COMMITTED'||journal.status==='ROLLED_BACK'||journal.status==='RECOVERY_REQUIRED')return {...facts,status:journal.status};if(facts.allBefore){journal.status='ROLLED_BACK';await save(paths,journal);}else if(facts.allAfter&&journal.status!=='ROLLING_BACK'){journal.status='COMMITTED';journal.committedAt=new Date().toISOString();await save(paths,journal);}else{journal.status='RECOVERY_REQUIRED';journal.recovery={message:'Часть операции прервана. Сохранены фактические байты; требуется адресное восстановление.',conflicts:facts.conflicts.map(row=>row.path)};await save(paths,journal);}return {...facts,status:journal.status};}
async function list(paths){let entries;try{entries=await fs.readdir(paths.journal,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return [];throw error;}const values=[];for(const entry of entries)if(entry.isDirectory()&&/^(application|revert|restore)-[a-z0-9-]+$/i.test(entry.name))try{const record=await journalStore(paths,entry.name).read();if(record)values.push(record);}catch(error){values.push({applicationId:entry.name,invalid:true,status:'RECOVERY_REQUIRED',error:{code:error.code||'INVALID_TESTING_JOURNAL',message:error.message}});}return values;}
async function rollback({paths,root,journal,signal=null}){
 if(journal.status!=='RECOVERY_REQUIRED')throw Object.assign(new Error('Этот журнал не требует восстановления.'),{code:'TESTING_RECOVERY_NOT_REQUIRED'});
 const facts=await bytes(root,journal.entries);if(facts.conflicts.length)throw Object.assign(new Error('Сохранена новая внешняя правка: '+facts.conflicts.map(row=>row.path).join(', ')),{code:'TESTING_RECOVERY_CONFLICT'});
 // Preflight all reversals before touching the first file. An unchanged file
 // is already at its old value and doesn't need another write.
 const reverse=(journal.entries||[]).filter((change,index)=>facts.rows[index].after&&!facts.rows[index].before).reverse().map(change=>({...change,beforeHash:change.afterHash,afterHash:change.beforeHash}));await preflight(paths,root,reverse,signal);journal.status='ROLLING_BACK';await save(paths,journal);
 try{for(const change of reverse){stopped(signal);await replaceFile({paths,root,relative:change.path,expected:change.beforeHash,next:change.afterHash,signal,suffix:'recovery'});}journal.status='ROLLED_BACK';await save(paths,journal);return journal;}catch(error){journal.status='RECOVERY_REQUIRED';journal.error={code:error.code||'TESTING_RECOVERY_FAILED',message:error.message};await save(paths,journal).catch(()=>{});throw error;}
}
module.exports={create,save,preflight,bytes,apply,inspect,list,rollback,journalStore,subject,readReadonly,resume};
