const {buildAttachmentManifest} = require("./attachment-manifest-builder");
const {userError} = require("./errors");

function buildTurnRequest({threadId, text, model, effort, policy, attachments, canvasContextText = ""}) {
  const images = attachments.filter(item => item.kind === "image");
  if (images.length && !model?.inputModalities?.includes("image")) {
    throw userError("image_not_supported", "Выбранная модель не поддерживает изображения.", `Model ${model?.id || "server default"} lacks image input.`);
  }
  const manifest = buildAttachmentManifest(attachments);
  const input = [{type: "text", text: [text, canvasContextText, manifest].filter(Boolean).join("\n\n"), text_elements: []}];
  for (const item of images) input.push({type: "localImage", path: item.stagedPath});
  const params = {threadId, input, approvalPolicy: policy.approvalPolicy, sandboxPolicy: policy.sandboxPolicy};
  if (policy.cwd) params.cwd = policy.cwd;
  if (model?.id) params.model = model.id;
  if (effort) params.effort = effort;
  return params;
}

module.exports = {buildTurnRequest};
