"use strict";
const {invariant}=require("./errors");
const {reference}=require("./tool-queue-store");
class ToolAdapterRegistry{
 constructor(){this.adapters=new Map();}
 register(ownerType,adapter){invariant(ownerType&&["describe","start","control","reconcile"].every(method=>typeof adapter?.[method]==="function"),"INVALID_TOOL_ADAPTER","A native adapter requires describe, start, control and reconcile.");invariant(!this.adapters.has(String(ownerType)),"DUPLICATE_TOOL_ADAPTER","Native owner adapter is already registered.");this.adapters.set(String(ownerType),adapter);return adapter;}
 get(ownerType){const adapter=this.adapters.get(String(ownerType));invariant(adapter,"TOOL_ADAPTER_MISSING","Native owner is not registered.");return adapter;}
 async describe(job){const ref=reference(job),value=await this.get(ref.ownerType).describe(ref);invariant(value&&value.projectId===ref.projectId&&value.ownerType===ref.ownerType&&value.ownerId===ref.ownerId&&JSON.stringify(reference({...ref,nativeRef:value.nativeRef}).nativeRef)===JSON.stringify(ref.nativeRef),"TARGET_MISMATCH","Native descriptor belongs to another task.");return value;}
 async reconcile(job){const ref=reference(job),value=await this.get(ref.ownerType).reconcile(ref);invariant(value&&value.projectId===ref.projectId&&value.ownerType===ref.ownerType&&value.ownerId===ref.ownerId&&JSON.stringify(reference({...ref,nativeRef:value.nativeRef}).nativeRef)===JSON.stringify(ref.nativeRef),"TARGET_MISMATCH","Native receipt belongs to another task or cycle.");return value;}
}
module.exports={ToolAdapterRegistry};
