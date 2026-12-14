"use strict";

const fs=require("fs/promises");
const path=require("path");
const {randomUUID}=require("crypto");

const PROVIDERS=Object.freeze(["openai","openrouter"]);
const PROVIDER_SET=new Set(PROVIDERS);

function providerId(value){
  const provider=String(value||"").trim().toLowerCase();
  if(!PROVIDER_SET.has(provider))throw new Error("Неизвестный API-провайдер.");
  return provider;
}

function providerTitle(provider){return provider==="openai"?"OpenAI":"OpenRouter";}

function normalizeApiKey(value){
  const key=String(value??"").trim();
  if(!key)throw new Error("Вставьте API-ключ.");
  if(key.length>8192)throw new Error("API-ключ слишком длинный.");
  if(/[\u0000-\u0020\u007f]/u.test(key))throw new Error("API-ключ содержит пробел или служебный символ.");
  return key;
}

function emptyDocument(){return {schemaVersion:1,secrets:{}};}

class SecureCredentialsService{
  constructor({userDataPath,safeStorage,fsModule=fs}={}){
    if(!userDataPath)throw new Error("Secure credentials require the Canvas user-data path.");
    this.fs=fsModule;
    this.safeStorage=safeStorage;
    this.directory=path.join(path.resolve(userDataPath),"secure-connections");
    this.filePath=path.join(this.directory,"credentials.json");
    this.backupPath=path.join(this.directory,"credentials.json.bak");
    this.writeQueue=Promise.resolve();
  }

  async recoverInterruptedWrite(){
    try{await this.fs.access(this.filePath);return;}
    catch(error){if(error?.code!=="ENOENT")throw error;}
    try{await this.fs.rename(this.backupPath,this.filePath);}
    catch(error){if(error?.code!=="ENOENT")throw error;}
  }

  async readDocument(){
    await this.recoverInterruptedWrite();
    let parsed;
    try{parsed=JSON.parse(await this.fs.readFile(this.filePath,"utf8"));}
    catch(error){
      if(error?.code==="ENOENT")return emptyDocument();
      if(error instanceof SyntaxError)throw new Error("Защищённое хранилище API-ключей повреждено.");
      throw error;
    }
    const secrets=parsed?.secrets&&typeof parsed.secrets==="object"&&!Array.isArray(parsed.secrets)?parsed.secrets:{};
    return {schemaVersion:1,secrets};
  }

  async writeDocument(document){
    await this.fs.mkdir(this.directory,{recursive:true});
    const temporary=path.join(this.directory,`credentials-${randomUUID()}.tmp`);
    const body=`${JSON.stringify({schemaVersion:1,secrets:document.secrets||{}},null,2)}\n`;
    await this.fs.writeFile(temporary,body,{encoding:"utf8",flag:"wx",flush:true});
    try{
      try{await this.fs.rename(temporary,this.filePath);}
      catch(error){
        if(process.platform!=="win32"||(error?.code!=="EEXIST"&&error?.code!=="EPERM"))throw error;
        await this.fs.rm(this.backupPath,{force:true});
        let previousMoved=false;
        try{await this.fs.rename(this.filePath,this.backupPath);previousMoved=true;}
        catch(moveError){if(moveError?.code!=="ENOENT")throw moveError;}
        try{await this.fs.rename(temporary,this.filePath);}
        catch(writeError){
          if(previousMoved)await this.fs.rename(this.backupPath,this.filePath).catch(()=>{});
          throw writeError;
        }
        if(previousMoved)await this.fs.rm(this.backupPath,{force:true});
      }
    }finally{await this.fs.rm(temporary,{force:true}).catch(()=>{});}
  }

  async asyncEncryptionAvailable(){
    if(typeof this.safeStorage?.isAsyncEncryptionAvailable!=="function")return false;
    try{return Boolean(await this.safeStorage.isAsyncEncryptionAvailable());}catch(_){return false;}
  }

  async encrypt(plain){
    if(!this.safeStorage)throw new Error("Защищённое хранилище Windows недоступно.");
    if(await this.asyncEncryptionAvailable()&&typeof this.safeStorage.encryptStringAsync==="function"){
      return `async:${(await this.safeStorage.encryptStringAsync(plain)).toString("base64")}`;
    }
    if(!this.safeStorage.isEncryptionAvailable?.()||typeof this.safeStorage.encryptString!=="function")throw new Error("Windows не предоставила защищённое хранилище ключей.");
    return `sync:${this.safeStorage.encryptString(plain).toString("base64")}`;
  }

  async decrypt(encrypted){
    const stored=String(encrypted||""),separator=stored.indexOf(":"),mode=separator>0?stored.slice(0,separator):"legacy",payload=separator>0?stored.slice(separator+1):stored;
    if(!payload)throw new Error("Encrypted credential is empty.");
    const buffer=Buffer.from(payload,"base64");
    const decryptAsync=async()=>{
      if(typeof this.safeStorage?.decryptStringAsync!=="function")throw new Error("Async protected storage is unavailable.");
      const decoded=await this.safeStorage.decryptStringAsync(buffer),plain=String(decoded?.result||"");
      if(!plain)throw new Error("Async protected storage returned no plaintext.");
      return {plain,shouldReEncrypt:Boolean(decoded?.shouldReEncrypt)};
    };
    const decryptSync=()=>{
      if(!this.safeStorage?.isEncryptionAvailable?.()||typeof this.safeStorage.decryptString!=="function")throw new Error("Protected storage is unavailable.");
      const plain=String(this.safeStorage.decryptString(buffer)||"");
      if(!plain)throw new Error("Protected storage returned no plaintext.");
      return {plain,shouldReEncrypt:false};
    };
    if(mode==="async")return decryptAsync();
    if(mode==="sync")return decryptSync();
    if(mode!=="legacy")throw new Error("Unknown protected storage format.");
    const failures=[];
    for(const attempt of [decryptSync,decryptAsync]){
      try{return await attempt();}catch(error){failures.push(error);}
    }
    throw failures[0]||new Error("Protected storage decryption failed.");
  }

  stateFromDocument(document){
    const result={};
    for(const provider of PROVIDERS){
      const record=document.secrets?.[provider];
      result[provider]={configured:Boolean(record?.encrypted),updatedAt:record?.updatedAt||null};
    }
    return result;
  }

  async publicState(){return {providers:this.stateFromDocument(await this.readDocument())};}

  queue(operation){
    this.writeQueue=this.writeQueue.catch(()=>{}).then(operation);
    return this.writeQueue;
  }

  async save(providerValue,value){
    const provider=providerId(providerValue),key=normalizeApiKey(value);
    return this.queue(async()=>{
      const document=await this.readDocument(),encrypted=await this.encrypt(key),verified=await this.decrypt(encrypted);
      if(verified.plain!==key)throw new Error("Windows не смогла надёжно сохранить API-ключ.");
      document.secrets[provider]={encrypted,updatedAt:new Date().toISOString()};
      await this.writeDocument(document);
      return {providers:this.stateFromDocument(document)};
    });
  }

  async remove(providerValue){
    const provider=providerId(providerValue);
    return this.queue(async()=>{
      const document=await this.readDocument();
      delete document.secrets[provider];
      await this.writeDocument(document);
      return {providers:this.stateFromDocument(document)};
    });
  }

  async key(providerValue,candidate=""){
    const provider=providerId(providerValue);
    if(String(candidate??"").trim())return normalizeApiKey(candidate);
    const document=await this.readDocument(),record=document.secrets?.[provider];
    if(!record?.encrypted)throw new Error(`Укажите API-ключ ${providerTitle(provider)} во вкладке «Подключения».`);
    try{
      const decoded=await this.decrypt(record.encrypted),key=normalizeApiKey(decoded.plain);
      if(decoded.shouldReEncrypt)await this.save(provider,key);
      return key;
    }catch(error){
      if(error?.message?.startsWith("Укажите API-ключ"))throw error;
      throw new Error(`Сохранённый API-ключ ${providerTitle(provider)} не удалось расшифровать. Удалите его и сохраните заново.`);
    }
  }

  async importLegacy(legacySecrets={}){
    return this.queue(async()=>{
      const document=await this.readDocument();
      let changed=false;
      for(const provider of PROVIDERS){
        if(document.secrets?.[provider]?.encrypted||!legacySecrets?.[provider])continue;
        const decoded=await this.decrypt(legacySecrets[provider]),key=normalizeApiKey(decoded.plain),encrypted=await this.encrypt(key),verified=await this.decrypt(encrypted);
        if(verified.plain!==key)throw new Error(`Не удалось перенести API-ключ ${providerTitle(provider)}.`);
        document.secrets[provider]={encrypted,updatedAt:new Date().toISOString()};
        changed=true;
      }
      if(changed)await this.writeDocument(document);
      return {providers:this.stateFromDocument(document)};
    });
  }
}

module.exports={SecureCredentialsService,PROVIDERS,normalizeApiKey,providerId};
