"use strict";

const fs = require("fs/promises");
const path = require("path");
const {TextDecoder} = require("util");
const {inspectArchive} = require("./zip-adapter");
const {classifyPackagePath} = require("./archive-path-policy");
const {
  FORMAT, FORMAT_VERSION, PATHS, LIMITS, canonicalJsonBytes, parseBoundedJson,
  resultFingerprint, sha256Bytes, validateManifest, validateSnapshotManifest, NEUTRAL_OVERVIEW
} = require("./package-format");
const {assessImportedContent} = require("./content-assessment");
const {validateAttachment} = require("./attachment-validator");

function importError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  return error;
}

function relativeToRoot(packagePath) {
  return packagePath.startsWith("idea-package/") ? packagePath.slice("idea-package/".length) : packagePath;
}

async function readAccepted(root, packagePath, maxBytes) {
  const file = path.join(root, ...packagePath.split("/"));
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw importError("parser_limit_exceeded", "Imported file exceeds its parser-class limit.", {path:packagePath,maxBytes});
  return fs.readFile(file);
}

function decodeUtf8(buffer, packagePath) {
  try { return new TextDecoder("utf-8",{fatal:true}).decode(buffer); }
  catch (_) { throw importError("text_encoding_invalid", "Imported text is not valid UTF-8.", {path:packagePath}); }
}

function verifyReadOnlyIntegrity(manifest, inspection) {
  const actual = new Map(inspection.entries.filter(entry => !entry.directory).map(entry => [relativeToRoot(entry.path),entry]));
  const missing = [];
  const modified = [];
  for (const expected of manifest.read_only_integrity.entries) {
    const entry = actual.get(expected.path);
    if (!entry) missing.push(expected.path);
    else if (entry.uncompressed_bytes !== expected.byte_length || entry.sha256 !== expected.digest) modified.push(expected.path);
  }
  return {status:missing.length || modified.length ? "modified" : "exact",missing,modified};
}

function verifyProgramEvidence(snapshot,inspection,overviewEntry){
  const actual=new Map(inspection.entries.filter(entry=>!entry.directory&&entry.path.startsWith(PATHS.programFiles+"/")).map(entry=>[entry.path.slice(PATHS.programFiles.length+1),entry]));
  if(snapshot.status==="not_included")return {status:actual.size?"unexpected":"exact",missing:[],modified:[],unexpected:[...actual.keys()]};
  const expected=new Map(snapshot.files.map(file=>[file.path,file])),missing=[],modified=[];
  for(const [filePath,file] of expected){const entry=actual.get(filePath);if(!entry)missing.push(filePath);else if(entry.uncompressed_bytes!==file.byte_length||entry.sha256!==file.sha256)modified.push(filePath);}
  const unexpected=[...actual.keys()].filter(filePath=>!expected.has(filePath));
  if(!overviewEntry||overviewEntry.sha256!==snapshot.overview_sha256)modified.push("PROJECT_OVERVIEW.md");
  return {status:missing.length||modified.length||unexpected.length?"modified":"exact",missing,modified,unexpected};
}

class ImportValidator {
  constructor({findExportReceipt = async () => null, findDuplicate = async () => null, findSnapshotStatus = async () => "unverified",limits=LIMITS} = {}) {
    this.findExportReceipt = findExportReceipt;
    this.findDuplicate = findDuplicate;
    this.findSnapshotStatus = findSnapshotStatus;
    this.limits=limits;
  }

  async validate({archivePath,quarantineRoot,selectedCapsuleId,signal = null} = {}) {
    const limits=this.limits;
    const inspection = await inspectArchive({
      archivePath,
      materializeRoot:quarantineRoot,
      shouldMaterialize:(packagePath,entry) => {
        const classification=classifyPackagePath(packagePath);
        if(classification==="phase_attachment"&&entry?.uncompressed_bytes>limits.attachments.entryBytes)return false;
        return ["service_read_only", "phase_core_text", "phase_extra_text", "phase_attachment"].includes(classification)
          || (packagePath.startsWith(PATHS.materials+"/")&&entry?.uncompressed_bytes<=limits.attachments.entryBytes);
      },
      signal,limits
    });
    const byPath = new Map(inspection.entries.map(entry => [entry.path,entry]));
    const accepted = [];
    const rejected = [];
    const missing = [];
    let coreAggregate = 0;
    let attachmentCount=0,attachmentBytes=0;
    for (const entry of inspection.entries) {
      if (entry.directory) continue;
      const classification = classifyPackagePath(entry.path);
      if(classification==="service_read_only"&&[PATHS.readme,PATHS.foundation,PATHS.programOverview,PATHS.programSelectionReport].includes(entry.path)){
        const max=[PATHS.programOverview,PATHS.programSelectionReport].includes(entry.path)?limits.parser.overviewBytes:limits.parser.readmeBytes;
        decodeUtf8(await readAccepted(quarantineRoot,entry.path,max),entry.path);
      } else if (classification === "phase_core_text") {
        if (entry.uncompressed_bytes > limits.parser.coreMarkdownBytes) throw importError("parser_limit_exceeded","Core Markdown exceeds its parser-class limit.",{path:entry.path});
        coreAggregate += entry.uncompressed_bytes;
        if (coreAggregate > limits.parser.coreMarkdownAggregateBytes) throw importError("parser_limit_exceeded","Core Markdown aggregate exceeds its parser-class limit.");
        decodeUtf8(await readAccepted(quarantineRoot,entry.path,limits.parser.coreMarkdownBytes),entry.path);
        accepted.push({...entry,classification,media_class:"text"});
      } else if (classification === "phase_extra_text") {
        decodeUtf8(await readAccepted(quarantineRoot,entry.path,limits.parser.extraTextBytes),entry.path);
        accepted.push({...entry,classification,media_class:"text"});
      } else if (classification === "phase_attachment") {
        if(attachmentCount>=limits.attachments.count||entry.uncompressed_bytes>limits.attachments.entryBytes||attachmentBytes+entry.uncompressed_bytes>limits.attachments.cumulativeBytes){
          rejected.push({...entry,classification,reason:"attachment_contract_limit"});
        } else {
          const validation=await validateAttachment(path.join(quarantineRoot,...entry.path.split("/")),entry.path);
          if(validation.ok){attachmentCount+=1;attachmentBytes+=entry.uncompressed_bytes;accepted.push({...entry,classification,media_class:validation.media_class});}
          else rejected.push({...entry,classification,reason:validation.reason});
        }
      } else if (["forbidden","unsupported_safe","outside_writable_phase","unexpected_read_only_entry"].includes(classification)) {
        rejected.push({...entry,classification,reason:classification});
      }
    }
    const canonicalRequired = new Set([
      PATHS.readme, PATHS.foundation, PATHS.understanding, PATHS.ideas,
      PATHS.notes, PATHS.finalIdea, PATHS.programOverview, PATHS.programSnapshot
    ]);
    for (const required of canonicalRequired) if (!byPath.has(required)) missing.push(required);
    const manifestEntry = byPath.get(PATHS.manifest);
    let manifest = null;
    let manifestStatus = "missing";
    if (manifestEntry) {
      const manifestBytes = await readAccepted(quarantineRoot,PATHS.manifest,limits.parser.manifestBytes);
      let parsed = null;
      try { parsed = parseBoundedJson(manifestBytes,{maxBytes:limits.parser.manifestBytes,label:"Package manifest"}); }
      catch (error) {
        if (error.code === "parser_limit_exceeded") throw error;
        manifestStatus = "broken";
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.capsule_id === "string" && parsed.capsule_id && String(parsed.capsule_id) !== String(selectedCapsuleId)) {
          throw importError("capsule_mismatch","Этот пакет относится к другой капсуле.",{capsule_id:parsed.capsule_id});
        }
        if (("format" in parsed && parsed.format !== FORMAT) || ("format_version" in parsed && parsed.format_version !== FORMAT_VERSION)) {
          throw importError("unsupported_format","Версия или формат пакета не поддерживается.");
        }
        try {
          manifest = validateManifest(parsed);
          manifestStatus = "valid";
        } catch (error) {
          if (error.code === "unsupported_format") throw error;
          manifestStatus = "broken";
        }
      }
    }
    const recognizedCore=[PATHS.understanding,PATHS.ideas,PATHS.notes,PATHS.finalIdea,PATHS.humanBrief].filter(value=>byPath.has(value));
    if(!manifest&&recognizedCore.length===0)throw importError("unsupported_format","Archive does not contain a recognizable canonical idea tree.");
    const recoveryRequired=missing.length>0;
    const snapshotEntry = byPath.get(PATHS.programSnapshot);
    let snapshot = null;
    let snapshotStatus = "unverified";
    let programEvidence={status:"unverified",missing:[],modified:[],unexpected:[]};
    if (snapshotEntry) {
      try {
        const snapshotBytes=await readAccepted(quarantineRoot,PATHS.programSnapshot,limits.parser.snapshotManifestBytes);
        snapshot = validateSnapshotManifest(parseBoundedJson(
          snapshotBytes,
          {maxBytes:limits.parser.snapshotManifestBytes,label:"Project snapshot manifest"}
        ));
        programEvidence=verifyProgramEvidence(snapshot,inspection,byPath.get(PATHS.programOverview));
        if(snapshot.status==="not_included"){
          const overviewBytes=await readAccepted(quarantineRoot,PATHS.programOverview,limits.parser.overviewBytes);
          const neutralExact=snapshotBytes.equals(canonicalJsonBytes({status:"not_included"}))&&overviewBytes.equals(Buffer.from(NEUTRAL_OVERVIEW,"utf8"))&&programEvidence.status==="exact";
          programEvidence={...programEvidence,status:neutralExact?"exact":"modified"};snapshotStatus=neutralExact?"not_included":"unverified";
        } else snapshotStatus=programEvidence.status==="exact"?await this.findSnapshotStatus(snapshot):"unverified";
      } catch (_) { snapshotStatus = "unverified"; }
    }
    const integrity = manifest ? verifyReadOnlyIntegrity(manifest,inspection) : {status:"unverified",missing:[],modified:[]};
    if(manifest){
      const exportedMaterials=new Map(manifest.read_only_integrity.entries.filter(item=>item.path.startsWith(relativeToRoot(PATHS.materials)+"/")).map(item=>[`${require("./package-format").ROOT}/${item.path}`,item]));
      for(let index=rejected.length-1;index>=0;index-=1){const entry=rejected[index],expected=exportedMaterials.get(entry.path);if(entry.reason!=="unexpected_read_only_entry"||!expected)continue;if(entry.uncompressed_bytes!==expected.byte_length||entry.sha256!==expected.digest){rejected[index]={...entry,reason:"read_only_modified"};continue;}rejected.splice(index,1);if(attachmentCount>=limits.attachments.count||entry.uncompressed_bytes>limits.attachments.entryBytes||attachmentBytes+entry.uncompressed_bytes>limits.attachments.cumulativeBytes){rejected.push({...entry,reason:"attachment_contract_limit"});continue;}const validation=await validateAttachment(path.join(quarantineRoot,...entry.path.split("/")),entry.path);if(!validation.ok){rejected.push({...entry,reason:validation.reason});continue;}attachmentCount+=1;attachmentBytes+=entry.uncompressed_bytes;accepted.push({...entry,classification:"foundation_material",media_class:validation.media_class});}
    }
    let origin = "unverified";
    let exportReceipt = null;
    if (manifest) {
      exportReceipt = await this.findExportReceipt({lineId:manifest.package_line_id,generation:manifest.generation});
      const manifestHash = sha256Bytes(canonicalJsonBytes(manifest));
      if (exportReceipt
        && exportReceipt.capsule_id === manifest.capsule_id
        && exportReceipt.package_line_id === manifest.package_line_id
        && Number(exportReceipt.generation) === Number(manifest.generation)
        && exportReceipt.origin_token === manifest.origin_token
        && exportReceipt.manifest_sha256 === manifestHash
        && integrity.status === "exact") origin = "verified";
    }
    if(snapshot?.status==="included"&&origin!=="verified")snapshotStatus="unverified";
    const writableAccepted = accepted.filter(entry => ["phase_core_text","phase_extra_text","phase_attachment"].includes(entry.classification));
    const fingerprint = resultFingerprint(writableAccepted.map(entry => ({path:relativeToRoot(entry.path),media_class:entry.media_class,byte_length:entry.uncompressed_bytes,sha256:entry.sha256})));
    const duplicate = manifest ? await this.findDuplicate({lineId:manifest.package_line_id,generation:manifest.generation,fingerprint}) : null;
    const readText = async packagePath => byPath.has(packagePath) ? decodeUtf8(await readAccepted(quarantineRoot,packagePath,limits.parser.coreMarkdownBytes),packagePath) : "";
    const content = assessImportedContent({
      understanding:await readText(PATHS.understanding),
      ideas:await readText(PATHS.ideas),
      finalIdea:await readText(PATHS.finalIdea),
      foundation:byPath.has(PATHS.foundation)?decodeUtf8(await readAccepted(quarantineRoot,PATHS.foundation,limits.parser.coreMarkdownBytes),PATHS.foundation):""
    });
    return {
      schema_version:1,
      archive:{bytes:inspection.archive_bytes,entries:inspection.entry_count,total_uncompressed_bytes:inspection.total_uncompressed_bytes,warnings:inspection.warnings,largest_entries:inspection.largest_entries},
      manifest_status:manifestStatus,
      manifest,
      origin,
      integrity,
      snapshot_status:snapshotStatus,
      snapshot,
      program_evidence:programEvidence,
      fingerprint,
      duplicate,
      accepted:accepted.map(entry => ({path:entry.path,classification:entry.classification,media_class:entry.media_class,byte_length:entry.uncompressed_bytes,sha256:entry.sha256})),
      rejected:rejected.map(entry => ({path:entry.path,reason:entry.reason,byte_length:entry.uncompressed_bytes})),
      accepted_preview:accepted.slice(0,limits.previewRows).map(entry => ({path:entry.path,classification:entry.classification,media_class:entry.media_class,byte_length:entry.uncompressed_bytes,sha256:entry.sha256})),
      rejected_preview:rejected.slice(0,Math.max(0,limits.previewRows-Math.min(limits.previewRows,accepted.length))).map(entry => ({path:entry.path,reason:entry.reason,byte_length:entry.uncompressed_bytes})),
      missing,
      content,
      requires_content_review:content.requires_content_review,
      recovery_required:recoveryRequired,
      totals:{accepted:accepted.length,rejected:rejected.length,missing:missing.length,preview_rows:Math.min(limits.previewRows,accepted.length+rejected.length)},
      quarantine_root:quarantineRoot
    };
  }
}

module.exports = {ImportValidator, verifyReadOnlyIntegrity, verifyProgramEvidence, decodeUtf8, importError};
