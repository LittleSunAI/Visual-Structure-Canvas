'use strict';
// Bounded file observations for the ordinary conversation owner. Paths are
// supplied by that owner's workspace/registry, never by a renderer request.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {readNativeBytes}=require('../multi-project/bounded-file-read');
const MAX_ENTRIES=2048,MAX_FILES=512,MAX_BYTES=256*1024*1024;
const hash=value=>'sha256:'+crypto.createHash('sha256').update(value).digest('hex');
const check=(value,code,message)=>{if(!value)throw Object.assign(Error(message),{code});};
const signature=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs];
const same=(a,b)=>JSON.stringify(signature(a))===JSON.stringify(signature(b));
const key=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
function relative(root,file){const name=path.relative(root,file);check(name&&!name.startsWith('..'+path.sep)&&name!=='..'&&!path.isAbsolute(name),'TARGET_MISMATCH','Материал находится вне папки исходного чата.');return name.split(path.sep).join('/');}
async function plain(file,{missing=false}={}){
 const absolute=path.resolve(file),parsed=path.parse(absolute);let current=parsed.root,last;
 for(const part of path.relative(parsed.root,absolute).split(path.sep)){current=path.join(current,part);try{last=await fs.lstat(current);check(!last.isSymbolicLink(),'CHAT_LIBRARY_LINK','Очистка не использует ссылки на другие папки.');}catch(error){if(missing&&error.code==='ENOENT')return null;throw error;}}
 return last;
}
async function observeFile(root,file,budget,{assertCurrent=()=>{}}={}){
 const name=relative(root,file),before=await plain(file);check(before.isFile(),'CHAT_LIBRARY_FILE','Материал не является обычным файлом.');
 check(budget.files<MAX_FILES&&before.size<=MAX_BYTES&&budget.bytes+before.size<=MAX_BYTES,'READ_LIMIT','Библиотека превышает размер одной безопасной очистки; состав не был обрезан.');
 const handle=await fs.open(file,'r'),digest=crypto.createHash('sha256');let bytes=0;
 try{check(same(before,await handle.stat()),'CHAT_LIBRARY_CHANGED','Материал изменился перед чтением.');while(true){await assertCurrent();const chunk=Buffer.alloc(Math.min(65536,MAX_BYTES-bytes+1)),read=await readNativeBytes(handle,chunk,0,chunk.length,bytes);if(!read.bytesRead)break;bytes+=read.bytesRead;check(bytes<=before.size&&budget.bytes+bytes<=MAX_BYTES,'READ_LIMIT','Материал вырос во время чтения.');digest.update(chunk.subarray(0,read.bytesRead));}check(bytes===before.size&&same(before,await handle.stat())&&same(before,await plain(file)),'CHAT_LIBRARY_CHANGED','Материал изменился во время чтения.');}finally{await handle.close();}
 budget.files++;budget.bytes+=bytes;return {root:path.resolve(root),path:name,size:bytes,hash:'sha256:'+digest.digest('hex'),identity:signature(before)};
}
async function inventory(roots,{individual=[],assertCurrent=()=>{}}={}){
 const budget={entries:0,files:0,bytes:0},files=[],directories=[],seen=new Set();
 const add=async(root,file)=>{if(seen.has(key(file)))return;seen.add(key(file));files.push(await observeFile(root,file,budget,{assertCurrent}));};
 const walk=async(root,directory,depth)=>{await assertCurrent();check(depth<=8,'READ_LIMIT','Слишком глубокая библиотека.');const stat=await plain(directory,{missing:true});if(!stat)return;check(stat.isDirectory(),'CHAT_LIBRARY_FILE','Не подтверждена папка библиотеки.');directories.push({file:directory,identity:signature(stat)});const entries=await fs.opendir(directory);for await(const entry of entries){check(++budget.entries<=MAX_ENTRIES,'READ_LIMIT','Слишком много записей библиотеки; список не был сокращён.');const file=path.join(directory,entry.name),current=await plain(file);if(current.isDirectory())await walk(root,file,depth+1);else await add(root,file);}};
 for(const root of roots)await walk(root,root,0);
 for(const item of individual){await assertCurrent();check(++budget.entries<=MAX_ENTRIES,'READ_LIMIT','Слишком много файлов библиотеки.');if(await plain(item.file,{missing:true}))await add(item.root,item.file);}
 for(const item of directories)check(JSON.stringify(signature(await plain(item.file)))===JSON.stringify(item.identity),'CHAT_LIBRARY_CHANGED','Состав библиотеки изменился во время чтения.');
 for(const item of files)check(JSON.stringify(signature(await plain(path.join(item.root,...item.path.split('/')))))===JSON.stringify(item.identity),'CHAT_LIBRARY_CHANGED','Материал изменился после чтения.');
 await assertCurrent();files.sort((a,b)=>key(path.join(a.root,a.path)).localeCompare(key(path.join(b.root,b.path))));return {files,directories,budget,revision:hash(JSON.stringify([files,directories]))};
}
module.exports={inventory,observeFile,plain,relative,hash,key,signature,check,MAX_ENTRIES,MAX_FILES,MAX_BYTES};
