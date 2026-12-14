"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const {deliveryError, resolveContainedFile, sha256, extractMarkdownHeading} = require("./path-policy");

function contextBlock(label, reference, body, text=null) {
  const start=text?text("contextStart").replace("{{label}}",()=>label):`--- НАЧАЛО ${label} ---`;
  const end=text?text("contextEnd").replace("{{label}}",()=>label):`--- КОНЕЦ ${label} ---`;
  const source=reference?(text?text("contextSource").replace("{{reference}}",()=>reference):`Источник: ${reference}`):"";
  return [start,source,String(body||"").trimEnd(),end].filter(Boolean).join("\n");
}

class ContextPackageBuilder {
  constructor({maxInlineBytes = 2 * 1024 * 1024} = {}) { this.maxInlineBytes = maxInlineBytes; }

  async build({root, assignmentId, role, mode = "whole", materials = [], introduction = "",includeWarnings=false,captureMaterials=false,contextText=null} = {}) {
    if (!root || !String(assignmentId || "").trim() || !String(role || "").trim()) throw deliveryError("Context package requires root, assignmentId and role.", "CONTEXT_DELIVERY_CONFIGURATION_INVALID");
    if(contextText&&!captureMaterials)throw deliveryError("Localized context requires exact captured materials.", "CONTEXT_DELIVERY_CONFIGURATION_INVALID");
    const capturedMaterials=[],documents = [], warnings = [], attachments = [], readablePaths = [], parts = [String(introduction || "").trim()].filter(Boolean), seen = new Set();
    for (const source of materials) {
      const id = String(source?.id || source?.label || "material").trim(), label = String(source?.label || id).trim(), required = source?.required !== false;
      try {
        let body, sourceBytes=null,absolutePath = null, relativePath = null;
        if (Object.prototype.hasOwnProperty.call(source || {}, "content")) body = String(source.content ?? "");
        else {
          const resolved = await resolveContainedFile(source.root || root, source.relativePath);
          absolutePath = resolved.absolutePath; relativePath = resolved.relativePath;
          sourceBytes=await fs.readFile(absolutePath);body=sourceBytes.toString("utf8");
        }
        if (source.heading) body = extractMarkdownHeading(body, source.heading);
        if (!absolutePath) body = body.trimEnd();
        const contentHash = sha256(body), key = `${absolutePath || "inline"}\0${relativePath || id}\0${source.heading || ""}\0${contentHash}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const bytes = Buffer.byteLength(body, "utf8");
        const document = {id, label, required, relativePath, sourcePath:absolutePath, heading:source.heading || null, contentHash, bytes};
        documents.push(document);if(captureMaterials)capturedMaterials.push({body,sourceBytes});
        if (!source.attachOnly && (bytes <= this.maxInlineBytes || source.inline !== false)) parts.push(contextBlock(label, relativePath || source.reference || id, body,contextText));
        if (absolutePath) { attachments.push({name:source.name || path.basename(absolutePath), sourcePath:absolutePath, size:bytes}); readablePaths.push(absolutePath); }
      } catch (error) {
        if (required) throw error;
        warnings.push({code:error?.code || "CONTEXT_OPTIONAL_UNAVAILABLE", materialId:id, message:String(error?.message || error)});
      }
    }
    if(includeWarnings&&warnings.length){
      const label=contextText?contextText("warningsLabel"):"НЕДОСТУПНЫЕ МАТЕРИАЛЫ";
      const warning=contextText?contextText("warning"):"Эти материалы не доставлены. Не утверждай, что проверил их; выполняй доступную часть поручения.";
      parts.push(contextBlock(label,null,[warning,...warnings.map(item=>`${item.materialId}: ${item.code} · ${item.message}`)].join("\n"),contextText));
    }
    const bootstrapText = `${parts.join("\n\n").trim()}\n`, contextHash = sha256(JSON.stringify({bootstrapHash:sha256(bootstrapText),documents:documents.map(item=>({id:item.id,label:item.label,contentHash:item.contentHash,required:item.required}))}));
    return {...(captureMaterials?{_capturedMaterials:capturedMaterials}:{}),schemaVersion:"ContextDeliveryPackage.v1", assignmentId:String(assignmentId), role:String(role), mode:String(mode), contextHash, bootstrapText, documents, warnings, attachments, readablePaths:[...new Set(readablePaths)]};
  }
}

module.exports = {ContextPackageBuilder, contextBlock};
