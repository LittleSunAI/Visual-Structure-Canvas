"use strict";

const fs=require("fs");
const fsp=require("fs/promises");
const path=require("path");
const {createHash,randomUUID}=require("crypto");
const {Readable,Transform}=require("stream");
const {pipeline}=require("stream/promises");
const {findLocalModel}=require("./catalog");

class VoiceModelManager{
  constructor({dataRoot,fetchImpl=global.fetch,onProgress=()=>{}}={}){
    this.directory=path.join(path.resolve(dataRoot),"voice","models");this.fetch=fetchImpl;this.onProgress=onProgress;this.downloads=new Map();this.verified=new Map();
  }
  model(id){const model=findLocalModel(id);if(!model)throw new Error("Неизвестная локальная модель Whisper.");return model;}
  filePath(id){return path.join(this.directory,this.model(id).fileName);}
  async initialize(){
    await fsp.mkdir(this.directory,{recursive:true});
    for(const entry of await fsp.readdir(this.directory,{withFileTypes:true}).catch(()=>[]))if(entry.isFile()&&entry.name.includes(".part-"))await fsp.rm(path.join(this.directory,entry.name),{force:true}).catch(()=>{});
  }
  async status(id){
    const model=this.model(id),filePath=this.filePath(id),download=this.downloads.get(model.id);
    if(download)return {state:"downloading",received:download.received,total:model.bytes,progress:model.bytes?download.received/model.bytes:0};
    try{
      const stat=await fsp.stat(filePath);
      if(!stat.isFile()||stat.size!==model.bytes)return {state:"corrupt",bytes:stat.size,expectedBytes:model.bytes};
      return {state:"ready",bytes:stat.size,verified:this.verified.get(model.id)?.mtimeMs===stat.mtimeMs};
    }catch(error){if(error?.code==="ENOENT")return {state:"missing",bytes:0,expectedBytes:model.bytes};throw error;}
  }
  async verify(id){
    const model=this.model(id),filePath=this.filePath(id),stat=await fsp.stat(filePath).catch(error=>{if(error?.code==="ENOENT")throw new Error("Локальная модель Whisper не загружена.");throw error;});
    if(stat.size!==model.bytes)throw new Error("Размер локальной модели Whisper не совпадает с ожидаемым.");
    const cached=this.verified.get(model.id);if(cached?.mtimeMs===stat.mtimeMs&&cached?.size===stat.size)return filePath;
    const hash=createHash("sha256");await pipeline(fs.createReadStream(filePath),new Transform({transform(chunk,_encoding,callback){hash.update(chunk);callback(null,chunk);}}),new Transform({transform(chunk,_encoding,callback){callback();}}));
    if(hash.digest("hex")!==model.sha256)throw new Error("Контрольная сумма локальной модели Whisper не совпала.");
    this.verified.set(model.id,{mtimeMs:stat.mtimeMs,size:stat.size});return filePath;
  }
  async download(id){
    const model=this.model(id);if(this.downloads.has(model.id))throw new Error("Эта модель уже загружается.");
    await this.initialize();
    const controller=new AbortController(),temporary=`${this.filePath(model.id)}.part-${randomUUID()}`,record={controller,received:0};this.downloads.set(model.id,record);
    const emit=force=>{const now=Date.now();if(!force&&now-(record.lastEmit||0)<120)return;record.lastEmit=now;this.onProgress({modelId:model.id,state:"downloading",received:record.received,total:model.bytes,progress:model.bytes?record.received/model.bytes:0});};
    try{
      const response=await this.fetch(model.url,{signal:controller.signal,redirect:"follow",headers:{"User-Agent":"Visual-Structure-Canvas/0.5"}});
      if(!response.ok||!response.body)throw new Error(`Сервер модели вернул HTTP ${response.status}.`);
      const hash=createHash("sha256"),meter=new Transform({transform(chunk,_encoding,callback){record.received+=chunk.length;hash.update(chunk);emit(false);callback(null,chunk);}});
      await pipeline(Readable.fromWeb(response.body),meter,fs.createWriteStream(temporary,{flags:"wx"}));
      emit(true);
      if(record.received!==model.bytes)throw new Error("Загруженная модель имеет неправильный размер.");
      if(hash.digest("hex")!==model.sha256)throw new Error("Контрольная сумма загруженной модели не совпала.");
      await fsp.rm(this.filePath(model.id),{force:true});await fsp.rename(temporary,this.filePath(model.id));
      const stat=await fsp.stat(this.filePath(model.id));this.verified.set(model.id,{mtimeMs:stat.mtimeMs,size:stat.size});
      this.onProgress({modelId:model.id,state:"ready",received:model.bytes,total:model.bytes,progress:1});return {state:"ready",bytes:model.bytes,verified:true};
    }catch(error){
      if(error?.name==="AbortError")throw new Error("Загрузка модели отменена.");throw error;
    }finally{this.downloads.delete(model.id);await fsp.rm(temporary,{force:true}).catch(()=>{});}
  }
  cancel(id){const model=this.model(id),download=this.downloads.get(model.id);if(download)download.controller.abort();return Boolean(download);}
  async remove(id){
    const model=this.model(id);this.cancel(model.id);await fsp.rm(this.filePath(model.id),{force:true});this.verified.delete(model.id);this.onProgress({modelId:model.id,state:"missing",received:0,total:model.bytes,progress:0});return this.status(model.id);
  }
}

module.exports={VoiceModelManager};
