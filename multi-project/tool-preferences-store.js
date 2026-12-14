"use strict";

const path=require("node:path"),fs=require("node:fs/promises");
const {AtomicJsonStore}=require("./atomic-json-store");

class ToolPreferencesStore {
  constructor({rootForProject,normalize,allowedKeys}) {
    if(typeof rootForProject!=="function"||typeof normalize!=="function"||!Array.isArray(allowedKeys))throw new TypeError("Tool preferences require a project root, normalizer and allowed keys.");
    this.rootForProject=rootForProject;this.normalize=normalize;this.allowed=new Set(allowedKeys);this.serial=new Map();
  }
  file(projectId){return path.join(path.resolve(this.rootForProject(String(projectId))),"preferences.json");}
  async read(projectId){const value=await new AtomicJsonStore({filePath:this.file(projectId)}).read(null);return value?{schemaVersion:1,revision:value.revision,settings:this.normalize(value.settings)}:{schemaVersion:1,revision:0,settings:this.normalize({})};}
  async readReadonly(projectId,{signal,maxBytes=256*1024}={}){
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>256*1024)throw new TypeError("Native preferences byte budget is invalid.");
    const root=path.resolve(this.rootForProject(String(projectId))),file=this.file(projectId);
    const check=async()=>{for(const target of [root,file]){signal?.throwIfAborted();const stat=await fs.lstat(target).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(stat?.isSymbolicLink())throw Object.assign(Error('Linked native preferences are unavailable.'),{code:'TOOL_PREFERENCES_READ_LINK'});}};
    await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{maxBytes,signal});await check();
    if(value!==null&&(!value||value.schemaVersion!==1||!Number.isSafeInteger(value.revision)||value.revision<0||!value.settings||typeof value.settings!=='object'||Array.isArray(value.settings)))throw Object.assign(Error('Native preferences schema is invalid.'),{code:'TOOL_PREFERENCES_READ_INVALID'});
    // This is the existing owner's current default policy, never a historical
    // snapshot. Missing preferences do not initialize/create a file.
    return {schemaVersion:1,revision:value?.revision??0,source:value?'saved-native-preferences':'current-native-defaults',recorded:Boolean(value),settings:this.normalize(value?.settings||{})};
  }
  patch(projectId,changes={},options={}){
    const id=String(projectId),previous=this.serial.get(id)||Promise.resolve();
    const operation=previous.catch(()=>{}).then(async()=>{
      if(!changes||typeof changes!=="object"||Array.isArray(changes)||Object.keys(changes).some(key=>!this.allowed.has(key)))throw new TypeError("Invalid tool preferences changes.");
      const expected=options.expectedRevision;if(expected!==undefined&&(!Number.isSafeInteger(expected)||expected<0))throw Object.assign(Error('Версия настроек некорректна. Откройте форму заново.'),{code:'TOOL_PREFERENCES_REVISION_INVALID'});
      const current=await this.read(id);if(expected!==undefined&&current.revision!==expected)throw Object.assign(Error('Настройки уже изменились. Черновик сохранён; откройте форму заново для актуальной версии.'),{code:'TOOL_PREFERENCES_REVISION_MISMATCH'});const merged={...current.settings,...changes};
      if(changes.roleProfiles){
        if(typeof changes.roleProfiles!=="object"||Array.isArray(changes.roleProfiles))throw new TypeError("Invalid role preferences.");
        merged.roleProfiles={...current.settings.roleProfiles};
        for(const [role,fields] of Object.entries(changes.roleProfiles)){
          if(!Object.hasOwn(merged.roleProfiles,role)||!fields||typeof fields!=="object"||Array.isArray(fields)||Object.keys(fields).some(key=>!["model","reasoningEffort","instructions"].includes(key)))throw new TypeError("Invalid role preferences.");
          merged.roleProfiles[role]={...merged.roleProfiles[role],...fields};
        }
      }
      const settings=this.normalize(merged);
      if(JSON.stringify(settings)===JSON.stringify(current.settings))return current;
      const next={schemaVersion:1,revision:current.revision+1,settings};
      await new AtomicJsonStore({filePath:this.file(id)}).write(next);return next;
    }).finally(()=>{if(this.serial.get(id)===operation)this.serial.delete(id);});
    this.serial.set(id,operation);return operation;
  }
}

module.exports={ToolPreferencesStore};
