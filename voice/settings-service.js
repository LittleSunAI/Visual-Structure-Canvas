"use strict";

const fs=require("fs/promises");
const path=require("path");
const {randomUUID}=require("crypto");
const {LOCAL_MODELS,OPENAI_MODELS,OPENROUTER_FALLBACK_MODELS,findLocalModel,isOpenAIModel}=require("./catalog");

const DEFAULT_SETTINGS=Object.freeze({
  provider:"codex",
  language:"ru",
  deviceId:"default",
  localModelId:"small-q5_1",
  openaiModelId:"gpt-transcribe",
  openrouterModelId:"openai/gpt-transcribe",
  glossary:"",
  maxDurationSeconds:590,
  ttsEnabled:false,
  ttsProvider:"silero",
  ttsSpeaker:"xenia",
  ttsPiperModelId:"ru_RU-denis-medium",
  speakResponses:false
});

function cleanText(value,max=512){return String(value??"").replace(/[\u0000-\u001f\u007f]/gu," ").trim().slice(0,max);}
function normalizeSettings(value={}){
  const provider=value.provider==="local"?"local":"codex";
  const language=value.language==="auto"?"auto":"ru";
  const deviceId=cleanText(value.deviceId||"default",512)||"default";
  const localModelId=findLocalModel(value.localModelId)?.id||DEFAULT_SETTINGS.localModelId;
  const openaiModelId=isOpenAIModel(value.openaiModelId)?value.openaiModelId:DEFAULT_SETTINGS.openaiModelId;
  const openrouterCandidate=cleanText(value.openrouterModelId,200);
  const openrouterModelId=/^[a-z0-9][a-z0-9._/-]{1,199}$/iu.test(openrouterCandidate)?openrouterCandidate:DEFAULT_SETTINGS.openrouterModelId;
  const glossary=String(value.glossary??"").replace(/\r\n?/gu,"\n").slice(0,2000);
  const ttsProvider=["piper","silero"].includes(value.ttsProvider)?value.ttsProvider:"silero";
  const {SILERO_SPEAKERS,PIPER_MODELS}=require('./tts-voices');
  const ttsSpeaker=SILERO_SPEAKERS.some(row=>row.id===value.ttsSpeaker)?value.ttsSpeaker:'xenia';
  const ttsPiperModelId=PIPER_MODELS.some(row=>row.id===value.ttsPiperModelId)?value.ttsPiperModelId:'ru_RU-denis-medium';
  return {provider,language,deviceId,localModelId,openaiModelId,openrouterModelId,glossary,maxDurationSeconds:590,ttsEnabled:value.ttsEnabled===true,ttsProvider,ttsSpeaker,ttsPiperModelId,speakResponses:value.speakResponses===true};
}

class VoiceSettingsService{
  constructor({dataRoot,credentialsService,fsModule=fs}={}){
    if(!dataRoot)throw new Error("Voice settings require the Canvas data root.");
    if(!credentialsService)throw new Error("Voice settings require the shared credentials service.");
    this.fs=fsModule;this.credentialsService=credentialsService;this.directory=path.join(path.resolve(dataRoot),"voice");this.filePath=path.join(this.directory,"settings.json");this.writeQueue=Promise.resolve();
  }
  async readDocument(){
    try{
      const parsed=JSON.parse(await this.fs.readFile(this.filePath,"utf8"));
      return {schemaVersion:1,revision:Number.isSafeInteger(parsed?.revision)?parsed.revision:0,settings:normalizeSettings(parsed?.settings),secrets:parsed?.secrets&&typeof parsed.secrets==="object"?parsed.secrets:{}};
    }catch(error){
      if(error?.code==="ENOENT")return {schemaVersion:1,revision:0,settings:{...DEFAULT_SETTINGS},secrets:{}};
      throw error;
    }
  }
  async writeDocument(document){
    await new (require('../multi-project/atomic-json-store').AtomicJsonStore)({filePath:this.filePath,fs:this.fs}).write(document);
  }
  async migrateLegacySecrets(){
    const document=await this.readDocument(),legacy=document.secrets||{};
    if(!legacy.openai&&!legacy.openrouter)return {migrated:false};
    await this.credentialsService.importLegacy(legacy);
    delete document.secrets;
    await this.writeDocument(document);
    return {migrated:true};
  }
  async publicState({modelManager,openrouterModels}={}){
    const document=await this.readDocument(),credentials=await this.credentialsService.publicState();
    const localModels=await Promise.all(LOCAL_MODELS.map(async model=>({...model,url:undefined,sha256:undefined,status:modelManager?await modelManager.status(model.id):{state:"unknown"}})));
    return {revision:document.revision,settings:document.settings,secrets:{openaiConfigured:Boolean(credentials.providers.openai.configured),openrouterConfigured:Boolean(credentials.providers.openrouter.configured)},catalog:{localModels,openaiModels:OPENAI_MODELS,openrouterModels:Array.isArray(openrouterModels)&&openrouterModels.length?openrouterModels:OPENROUTER_FALLBACK_MODELS}};
  }
  async save(payload={}){
    this.writeQueue=this.writeQueue.catch(()=>{}).then(async()=>{
      const document=await this.readDocument();
      if(payload.expectedRevision!==undefined&&payload.expectedRevision!==document.revision)throw Object.assign(Error('Настройки озвучки изменились. Обновите форму.'),{code:'STALE_REVISION'});
      document.revision++;
      document.settings=normalizeSettings({...document.settings,...(payload.settings||{})});
      if(payload.removeOpenaiKey)await this.credentialsService.remove("openai");
      else if(String(payload.openaiApiKey||"").trim())await this.credentialsService.save("openai",payload.openaiApiKey);
      if(payload.removeOpenrouterKey)await this.credentialsService.remove("openrouter");
      else if(String(payload.openrouterApiKey||"").trim())await this.credentialsService.save("openrouter",payload.openrouterApiKey);
      delete document.secrets;
      await this.writeDocument(document);
      return document;
    });
    return this.writeQueue;
  }
  async key(provider,candidate=""){
    return this.credentialsService.key(provider,candidate);
  }
}

module.exports={VoiceSettingsService,DEFAULT_SETTINGS,normalizeSettings,cleanText};
