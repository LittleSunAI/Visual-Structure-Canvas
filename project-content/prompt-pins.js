"use strict";
const {invariant} = require("../multi-project/errors");
const {safeId,revision,hash,fingerprint,recordPath} = require("./contracts");
const {physicalPath} = require("../multi-project/model-source-permissions");
const {promptIdFor} = require("./instructions");
const {InstructionCatalog} = require("../localization/instruction-catalog");
const {assertLocale} = require("../localization/locale-contract");
const {capture:capturePreparationLanguage}=require('./preparation-language');
// Selection stays in the existing ProjectPromptStore. This is only the frozen
// text actually assigned to an invocation; defaults never repair a damaged pin.
class ContentPromptPins {
  constructor({store,promptStore,metadataAccess=null,catalog=new InstructionCatalog()}) {
    invariant(store && typeof promptStore?.get === "function","CONTENT_PROMPT_STORE_REQUIRED","Select content instructions through the native prompt store.");
    Object.assign(this,{store,promptStore,metadataAccess,catalog});
  }
  async capture(projectId,{role,promptRevision=1,locale="ru",operationType=null}) {
    safeId(projectId);revision(promptRevision);
    assertLocale(locale);
    invariant(promptRevision>0,"CONTENT_INVALID_REVISION","Prompt revision must be positive.");
    invariant(this.metadataAccess && typeof this.promptStore.snapshotPath === "function","CONTENT_PROMPT_ADMISSION_REQUIRED","Pin capture requires precise native prompt and content-record admission.");
    const context=await this.metadataAccess.captureContext(projectId),promptId = promptIdFor(role);
    // Native get can initialize revision 1. Admit its exact file BEFORE get;
    // retaining only the returned text afterwards does not retain a root hold.
    const selected=await this.metadataAccess.run(context,[{resourceRoot:physicalPath(this.promptStore.snapshotPath(projectId,promptRevision)),domain:"documents",namespace:"project-content-documents",mode:"write",confidence:"exact"}],()=>this.promptStore.get(projectId,promptId,promptRevision));
    invariant(selected?.promptId === promptId && selected.enabled !== false && typeof selected.body === "string" && selected.body.trim(),"CONTENT_PROMPT_UNAVAILABLE","Selected content role instruction is missing or disabled.");
    const translated=locale!=="ru" && selected.isDefault===true
      ? this.catalog.resolve(selected,{locale})
      : null;
    const body=translated?.body ?? selected.body;
    const value={role,promptId,selectedRevision:promptRevision,body,bodyHash:hash(body)};
    if(translated) {
      const {sourceVersion,sourceHash,translationRevision,catalogVersion}=translated;
      value.localization={locale,sourceVersion,sourceHash,translationRevision,catalogVersion};
      if(['prepare','prepare-and-apply'].includes(operationType)&&['editor','material-reviewer'].includes(role)){
        value.preparationInstructions=capturePreparationLanguage(locale,this.catalog,role);
      }
      if(operationType==="discover"&&role==="analyst"){
        value.discoveryInstructions=require("./discovery-message").discoveryInstructions.capture(locale,this.catalog);
      }
      if(operationType==="evaluate"&&role==="analyst"){
        value.evaluationInstructions=require("./evaluation-request").evaluationInstructions.capture(locale,this.catalog);
      }
      if(operationType==="receive"&&role==="analyst"){
        value.searchInstructions=require("./search-context").searchInstructions.capture(locale,this.catalog);
      }
      if(["apply","prepare-and-apply"].includes(operationType)&&role==="implementation-reviewer"){
        value.applicationReviewInstructions=require("./application-review-message").applicationReviewInstructions.capture(locale,this.catalog);
      }
      if(operationType==="discuss"&&role!=="executor"){
        value.discussionInstructions=require("./discussion-message").discussionInstructions.capture(locale,this.catalog);
      }
    }
    const id=`cp-${fingerprint(value).slice(7)}`;
    const locations=await this.store.locations(projectId);
    const pin=await this.metadataAccess.run(context,[{resourceRoot:physicalPath(recordPath(locations.root,"prompt-pins",id)),domain:"documents",namespace:"project-content-documents",mode:"write",confidence:"exact"}],validate=>this.store.withProject(projectId,async records=>{await validate();return records.putImmutable("prompt-pins",id,value);}));
    return {kind:"prompt-pins",id:pin.id,hash:fingerprint(pin),bodyHash:value.bodyHash,role};
  }
  async resolve(projectId,ref,role) {
    promptIdFor(role);
    invariant(ref?.kind === "prompt-pins" && ref.role === role,"CONTENT_PROMPT_TARGET_MISMATCH","Pinned instruction belongs to another role.");
    const pin = await this.store.read(projectId,"prompt-pins",safeId(ref.id));
    invariant(pin && pin.role === role && pin.promptId === promptIdFor(role) && fingerprint(pin) === ref.hash && hash(pin.body) === ref.bodyHash && pin.bodyHash === ref.bodyHash,"CONTENT_PROMPT_PIN_CHANGED","Assigned role instruction is missing or changed; current defaults cannot replace it.");
    return pin;
  }
}
// Existing immutable owner pin only. Presentation must never call capture/get,
// initialize a native prompt selection, or replace a missing pin with defaults.
async function readContentPromptPinReadonly({store,projectId,ref,role,signal}) {
  safeId(projectId);promptIdFor(role);
  invariant(ref?.kind==='prompt-pins'&&ref.role===role,'CONTENT_PROMPT_TARGET_MISMATCH','Pinned instruction belongs to another role.');
  const pin=await store.readReadonly(projectId,'prompt-pins',safeId(ref.id),{signal,maxBytes:2*1024*1024});
  invariant(pin&&pin.role===role&&pin.promptId===promptIdFor(role)&&fingerprint(pin)===ref.hash&&hash(pin.body)===ref.bodyHash&&pin.bodyHash===ref.bodyHash,'CONTENT_PROMPT_PIN_CHANGED','Assigned role instruction is missing or changed; current defaults cannot replace it.');
  return pin;
}
module.exports = {ContentPromptPins,readContentPromptPinReadonly};
