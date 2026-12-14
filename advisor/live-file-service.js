"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const os=require("node:os");

const denied=(message,code="LIVE_FILE_ACCESS_DENIED")=>Object.assign(new Error(message),{code});
const inside=(root,candidate)=>{const relative=path.relative(root,candidate);return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));};
const pageOffset=value=>Number.isSafeInteger(value)&&value>=0?value:0;

class LiveFileService{
  constructor({getRoots=async()=>[],settingsStore}={}){this.getRoots=getRoots;this.settingsStore=settingsStore;}
  async roots({offset=0}={}){
    const settings=await this.settingsStore.get(),grants=await this.getRoots();
    const mode=settings.liveFileScope==="full_computer"?"full_computer":"attached_projects",start=pageOffset(offset),page=grants.slice(start,start+10);
    return {accessMode:mode,rootCount:grants.length,offset:start,nextOffset:start+page.length<grants.length?start+page.length:null,roots:page.map(item=>({scopeId:item.grantId,projectId:item.projectId||null,name:item.name||path.basename(item.canonicalRoot),path:item.canonicalRoot})),absolutePathsAllowed:mode==="full_computer",...(mode==="full_computer"?{homePath:os.homedir()}:{})};
  }
  async target({scopeId=null,filePath=""}={}){
    const settings=await this.settingsStore.get(),grants=await this.getRoots(),mode=settings.liveFileScope==="full_computer"?"full_computer":"attached_projects";
    let root,candidate;
    if(scopeId){
      const grant=grants.find(item=>item.status==="available"&&item.grantId===String(scopeId));
      if(!grant)throw denied("Проект не открыт в Canvas.");
      root=await fs.realpath(grant.canonicalRoot);
      if(path.isAbsolute(String(filePath||"")))throw denied("Для прикреплённой папки нужен относительный путь.");
      candidate=path.resolve(root,String(filePath||"."));
      if(!inside(root,candidate))throw denied("Путь выходит за пределы открытого проекта.");
    }else{
      if(mode!=="full_computer")throw denied("Выберите прикреплённую папку.");
      if(!path.isAbsolute(String(filePath||"")))throw denied("Для режима «Весь компьютер» нужен полный путь.");
      candidate=path.resolve(String(filePath));
    }
    const real=await fs.realpath(candidate);
    if(root&&!inside(root,real))throw denied("Ссылка ведёт за пределы открытого проекта.");
    return {real,root};
  }
  async list({scopeId=null,path:filePath="",offset=0}={}){
    const {real,root}=await this.target({scopeId,filePath});
    const stat=await fs.stat(real);if(!stat.isDirectory())throw denied("Это не папка.","LIVE_NOT_DIRECTORY");
    const all=(await fs.readdir(real,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name));
    const start=pageOffset(offset),page=all.slice(start,start+10);
    return {scopeId:scopeId||null,path:root?path.relative(root,real):real,total:all.length,offset:start,nextOffset:start+page.length<all.length?start+page.length:null,entries:page.map(item=>({name:item.name.slice(0,100),type:item.isDirectory()?"directory":item.isFile()?"file":item.isSymbolicLink()?"link":"other"}))};
  }
  async read({scopeId=null,path:filePath="",offset=0}={}){
    const {real,root}=await this.target({scopeId,filePath});
    const stat=await fs.stat(real);if(!stat.isFile())throw denied("Это не обычный файл.","LIVE_NOT_FILE");
    const start=pageOffset(offset);if(start>stat.size)throw denied("Смещение за концом файла.","LIVE_INVALID_OFFSET");
    const handle=await fs.open(real,"r");let bytesRead=0,buffer;
    try{buffer=Buffer.alloc(1024);({bytesRead}=await handle.read(buffer,0,buffer.length,start));}finally{await handle.close();}
    buffer=buffer.subarray(0,bytesRead);
    if(buffer.includes(0))throw denied("Файл выглядит двоичным; текстовое чтение недоступно.","LIVE_BINARY_FILE");
    let text,consumed=bytesRead;
    for(let trim=0;trim<4;trim++)try{text=new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,bytesRead-trim));consumed=bytesRead-trim;break;}catch(_){}
    if(text===undefined||!consumed)throw denied("Не удалось прочитать текст в кодировке UTF-8.","LIVE_UNSUPPORTED_TEXT_ENCODING");
    return {scopeId:scopeId||null,path:root?path.relative(root,real):real,size:stat.size,offset:start,nextOffset:start+consumed<stat.size?start+consumed:null,text};
  }
}

module.exports={LiveFileService};
