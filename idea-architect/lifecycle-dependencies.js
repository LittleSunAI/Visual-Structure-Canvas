"use strict";

const path = require("path");
const {readJson, readText, sha256} = require("./atomic-store");
const {normalizeRelative} = require("./paths");
const {stageAllows} = require("./stage-policy");
const {DELIVERY_POLICY,readDeliveryDocuments,assertReviewedDocuments} = require("./technical-delivery-policy");
const {IDEA_STAGE, PLAN_STATE} = require("./constants");

const REPAIR_VERSION = "idea_technical_decoupling_v1";
const digest = value => `sha256:${sha256(value)}`;

function stalePlan(plan, technical, at = plan.updated_at) {
  return {...plan, stale:true, state:PLAN_STATE.STALE,
    state_before_stale:plan.state_before_stale || (plan.state !== PLAN_STATE.STALE ? plan.state : null),
    stale_reason:{code:"TECHNICAL_SOURCE_CHANGED", technical_workspace_id:plan.technical_workspace_id,
      source_technical_revision:plan.source_technical_revision,
      current_technical_revision:technical?.workspace_revision ?? null, at}};
}

// Does not consult live IDEA. Check identity is historical provenance; a repeat
// successful check of identical TECH documents keeps the same plan current.
async function inspectPlanSource(paths, workspaceId, plan, technical, session) {
  const stale = !technical || technical.status === "INITIALIZING" || technical.stale
    || Number(technical.workspace_revision) !== Number(plan.source_technical_revision);
  if (stale) return {fresh:false, reason:"TECHNICAL_SOURCE_CHANGED"};
  const planPaths = paths.plan(workspaceId, plan.plan_id);
  const manifest = await readJson(planPaths.technicalManifest, null);
  if (!manifest || manifest.package_hash !== plan.source_manifest_hash) return {fresh:false, reason:"TECHNICAL_SNAPSHOT_CHANGED"};
  const {package_hash:packageHash, ...body} = manifest;
  if (digest(JSON.stringify(body)) !== packageHash
      || manifest.technical_workspace_id !== technical.technical_workspace_id
      || Number(manifest.technical_revision) !== Number(technical.workspace_revision)) return {fresh:false, reason:"TECHNICAL_SNAPSHOT_CHANGED"};
  const sourceRoot = paths.technical(workspaceId, technical.technical_workspace_id).root;
  const canonical = await readText(path.join(sourceRoot, "final", "TECHNICAL_DESIGN.md"), null);
  if (canonical === null || digest(canonical) !== manifest.canonical_hash) return {fresh:false, reason:"TECHNICAL_SOURCE_CHANGED"};
  if (!Array.isArray(manifest.documents) || !manifest.documents.some(item => item.relative_path === "technical/final/TECHNICAL_DESIGN.md" && item.content_hash === manifest.canonical_hash)) return {fresh:false, reason:"TECHNICAL_SNAPSHOT_CHANGED"};
  for (const item of manifest.documents) {
    const relative = normalizeRelative(item.relative_path);
    if (!relative.startsWith("technical/") || !stageAllows(IDEA_STAGE.TECHNICAL, relative.slice(10))) return {fresh:false, reason:"TECHNICAL_SNAPSHOT_CHANGED"};
    const frozen = await readText(path.join(planPaths.technicalSource, ...relative.slice(10).split("/")), null);
    const current = await readText(path.join(sourceRoot, ...relative.slice(10).split("/")), null);
    if (frozen === null || digest(frozen) !== item.content_hash) return {fresh:false, reason:"TECHNICAL_SNAPSHOT_CHANGED"};
    if (current === null || digest(current) !== item.content_hash) return {fresh:false, reason:"TECHNICAL_SOURCE_CHANGED"};
  }
  const result = technical.latest_successful_technical_result;
  if (manifest.delivery_policy) {
    if (manifest.delivery_policy !== DELIVERY_POLICY) return {fresh:false,reason:"TECHNICAL_SNAPSHOT_CHANGED"};
    let documents;
    try {
      documents = await readDeliveryDocuments(sourceRoot,{validate:true});
      assertReviewedDocuments(result,documents);
    } catch (_) {
      return {fresh:false,reason:"TECHNICAL_SOURCE_CHANGED"};
    }
    const expected=manifest.documents.map(item=>({relative_path:item.relative_path,content_hash:item.content_hash}))
      .sort((a,b)=>a.relative_path.localeCompare(b.relative_path,"ru"));
    const actual=documents.map(item=>({relative_path:`technical/${item.relative_path}`,content_hash:item.content_hash}))
      .sort((a,b)=>a.relative_path.localeCompare(b.relative_path,"ru"));
    if(JSON.stringify(actual)!==JSON.stringify(expected))return {fresh:false,reason:"TECHNICAL_SOURCE_CHANGED"};
  }
  const reviewed = technical.readiness === "TECHNICAL_READY" && result
    && Number(result.workspace_revision) === Number(technical.workspace_revision)
    && result.artifact_hash === manifest.canonical_hash
    && session?.last_outcome === "READY_TO_TRANSITION"
    && Number(session.last_revision) === Number(technical.workspace_revision);
  return {fresh:true, reviewed:Boolean(reviewed), manifest};
}

async function acceptedPlanIntact(paths, workspaceId, plan) {
  if (Number(plan.schema_version) !== 2 || !plan.accepted_at || !plan.artifact_hashes?.["PLAN.json"]
      || !plan.artifact_hashes?.["VERIFICATION_PLAN.json"] || !plan.groups?.length
      || plan.groups.some(group => group.status !== "accepted" || !plan.artifact_hashes[group.relative_path])) return false;
  for (const [relative, hash] of Object.entries(plan.artifact_hashes)) {
    const content = await readText(path.join(paths.plan(workspaceId, plan.plan_id).root, ...normalizeRelative(relative).split("/")), null);
    if (content === null || digest(content) !== hash) return false;
  }
  return true;
}

module.exports = {REPAIR_VERSION, stalePlan, inspectPlanSource, acceptedPlanIntact};
