const {buildAttachmentManifest} = require("./attachment-manifest-builder");
const {userError} = require("./errors");
// Local dispatch evidence only; never send Canvas resource metadata to RPC.
const dispatchPolicies = new WeakMap();

function buildTurnRequest({threadId, text, model, effort, summary, policy, attachments, canvasContextText = "", outputSchema = null, developerInstructions = null,maxRequestBytes=null}) {
  const images = attachments.filter(item => item.kind === "image");
  if (images.length && !model?.inputModalities?.includes("image")) {
    throw userError("image_not_supported", "Выбранная модель не поддерживает изображения.", `Model ${model?.id || "server default"} lacks image input.`);
  }
  const manifest = buildAttachmentManifest(attachments);
  const input = [{type: "text", text: [text, canvasContextText, manifest].filter(Boolean).join("\n\n"), text_elements: []}];
  for (const item of images) input.push({type: "localImage", path: item.stagedPath});
  const params = {threadId, input, approvalPolicy: policy.approvalPolicy};
  if (!policy.permissionProfileId) params.sandboxPolicy = policy.sandboxPolicy;
  else params.permissions = policy.permissionProfileId;
  if (policy.cwd) params.cwd = policy.cwd;
  if (Array.isArray(policy.permissionRuntimeWorkspaceRoots) && policy.permissionRuntimeWorkspaceRoots.length) params.runtimeWorkspaceRoots = [...policy.permissionRuntimeWorkspaceRoots];
  if (model?.id) params.model = model.id;
  if (effort) params.effort = effort;
  if (["none", "concise", "detailed"].includes(summary)) params.summary = summary;
  if (developerInstructions && model?.id) params.collaborationMode = {
    mode: "default",
    settings: {
      model: model.id,
      reasoning_effort: effort || null,
      developer_instructions: String(developerInstructions)
    }
  };
  if (outputSchema && typeof outputSchema === "object") params.outputSchema = outputSchema;
  if(Number.isFinite(maxRequestBytes)&&maxRequestBytes>0){
    const size=Buffer.byteLength(JSON.stringify(params),"utf8");
    if(size>maxRequestBytes)throw userError("ui_context_too_large","Поручение UI-дизайна осталось слишком большим для одного хода. Нужны адресные материалы текущего экрана.",`Prepared UI turn request is ${size} bytes; expected at most ${maxRequestBytes}. No turn/start was sent.`);
  }
  dispatchPolicies.set(params, structuredClone(policy));
  return params;
}

function turnRequestPolicy(request) {
  const policy = dispatchPolicies.get(request);
  return policy ? structuredClone(policy) : null;
}

// Compact observation of the already-built native request. No prompt copy,
// filesystem lookup, authority or provider-model assertion is introduced.
function verifiedOrdinaryIssuedSettings(value,{threadId,modelId,reasoningEffort}={}){
 try{
  const text=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&!/[\r\n\0]/u.test(v),digest=v=>typeof v==='string'&&/^sha256:[a-f0-9]{64}$/u.test(v);
  if(!value||value.schemaVersion!=='OrdinaryIssuedSettings.v1'||value.source!=='native-turn-start-request'||value.threadId!==threadId||value.modelId!==modelId||value.reasoningEffort!==(reasoningEffort??null)||!text(threadId,250)||!text(modelId,250)||value.reasoningEffort!==null&&!text(value.reasoningEffort,100)||!['none','readOnly','workspaceWrite','fullAccess','workflowArtifactWrite'].includes(value.accessMode)||!digest(value.requestHash)||!digest(value.developerInstructionHash)||!Number.isSafeInteger(value.requestByteLength)||value.requestByteLength<1||value.requestByteLength>64*1024*1024||value.permissionProfileId!==null&&!text(value.permissionProfileId,250)||value.approvalPolicy!==null&&!text(value.approvalPolicy,100))return null;
  return {schemaVersion:value.schemaVersion,source:value.source,threadId,modelId,reasoningEffort:value.reasoningEffort,accessMode:value.accessMode,permissionProfileId:value.permissionProfileId,approvalPolicy:value.approvalPolicy,requestHash:value.requestHash,developerInstructionHash:value.developerInstructionHash,requestByteLength:value.requestByteLength};
 }catch(_){return null;}
}
function captureOrdinaryIssuedSettings(request,{accessMode}={}){
 try{
  const serialized=JSON.stringify(request),hash=text=>'sha256:'+require('node:crypto').createHash('sha256').update(text,'utf8').digest('hex');
  const value={schemaVersion:'OrdinaryIssuedSettings.v1',source:'native-turn-start-request',threadId:request.threadId,modelId:request.model,reasoningEffort:request.effort??null,accessMode,permissionProfileId:request.permissions??null,approvalPolicy:request.approvalPolicy??null,requestHash:hash(serialized),developerInstructionHash:hash(String(request.collaborationMode?.settings?.developer_instructions||'')),requestByteLength:Buffer.byteLength(serialized)};
  return verifiedOrdinaryIssuedSettings(value,{threadId:request.threadId,modelId:request.model,reasoningEffort:request.effort??null});
 }catch(_){return null;}
}

module.exports = {buildTurnRequest, turnRequestPolicy,captureOrdinaryIssuedSettings,verifiedOrdinaryIssuedSettings};
