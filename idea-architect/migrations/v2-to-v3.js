"use strict";

const fs = require("fs/promises");
const path = require("path");
const {readJson, readText, writeAtomic, writeJsonAtomic, sha256, now} = require("../atomic-store");

const LEGACY_FINALIZATION_STAGE = "IDEA_FINALIZATION";

async function exists(file) {
  try { await fs.access(file); return true; }
  catch (error) { if (error?.code === "ENOENT") return false; throw error; }
}

function substantive(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  const body = text.replace(/^#.+$/m, "").trim();
  return body.length >= 40 && !/^(?:пока не заполнено|not analyzed yet)\.?$/iu.test(body);
}

function normalizeIdea({finalIdea, understanding, ideas, subjectTitle}) {
  if (substantive(finalIdea)) return `${String(finalIdea).trim()}\n`;
  if (substantive(ideas) || substantive(understanding)) {
    return [
      "# Идея",
      substantive(understanding) ? `## Понимание и границы\n\n${String(understanding).trim()}` : "",
      substantive(ideas) ? `## Выбранное направление\n\n${String(ideas).trim()}` : ""
    ].filter(Boolean).join("\n\n") + "\n";
  }
  return `# Идея\n\n## Исходный объект\n\n${subjectTitle || "Без названия"}\n\n## Текущее состояние\n\nТребуется уточнение продуктового контракта.\n`;
}

async function archiveLegacyFile(ideaRoot, archiveRoot, relativePath) {
  const source = path.join(ideaRoot, ...relativePath.split("/"));
  if (!await exists(source)) return false;
  const target = path.join(archiveRoot, "idea", ...relativePath.split("/"));
  await fs.mkdir(path.dirname(target), {recursive:true});
  await fs.copyFile(source, target);
  return true;
}

async function migrateWorkspaceV2ToV3({paths, workspaceId, metadata}) {
  const workspace = paths.workspace(workspaceId);
  if (Number(metadata?.schema_version) >= 3) return {metadata, migrated:false};

  const archiveRoot = path.join(workspace.archive, "migrations", "v2-to-v3");
  await fs.mkdir(archiveRoot, {recursive:true});
  const legacyFiles = [
    "UNDERSTANDING.md",
    "IDEAS.md",
    "finalization/PHASE_1_FINALIZATION.md",
    "final/IDEA_FINAL.md",
    "final/IDEA_FOR_HUMAN.md"
  ];
  const archived = [];
  for (const relative of legacyFiles) if (await archiveLegacyFile(workspace.idea, archiveRoot, relative)) archived.push(relative);

  const [finalIdea, understanding, ideas, existingDecisions] = await Promise.all([
    readText(path.join(workspace.idea, "final", "IDEA_FINAL.md"), ""),
    readText(path.join(workspace.idea, "UNDERSTANDING.md"), ""),
    readText(path.join(workspace.idea, "IDEAS.md"), ""),
    readText(path.join(workspace.idea, "DECISIONS.md"), "")
  ]);
  const idea = normalizeIdea({finalIdea, understanding, ideas, subjectTitle:metadata.subject?.title});
  const decisions = substantive(existingDecisions)
    ? `${existingDecisions.trim()}\n`
    : "# Решения идеи\n\nМатериальные решения фиксируются здесь со статусом `accepted`, `replaced`, `rejected` или `deferred`. История прежней схемы сохранена в архиве миграции.\n";
  await writeAtomic(path.join(workspace.idea, "IDEA.md"), idea);
  await writeAtomic(path.join(workspace.idea, "DECISIONS.md"), decisions);

  const legacyReady = Boolean(metadata.latest_successful_idea_finalization)
    && metadata.finalization_readiness === "READY";
  const ideaRevision = Math.max(1, Number(metadata.idea_revision || 0), Number(metadata.finalization_revision || 0));
  const previousResult = legacyReady ? metadata.latest_successful_idea_finalization : metadata.latest_successful_idea_result;
  const checked = legacyReady || metadata.idea_readiness === "IDEA_READY";
  const {
    finalization_generation: _finalizationGeneration,
    pending_finalization_generation: _pendingFinalizationGeneration,
    finalization_revision: _finalizationRevision,
    finalization_source_idea_revision: _finalizationSourceIdeaRevision,
    finalization_readiness: _finalizationReadiness,
    latest_successful_idea_finalization: _latestFinalization,
    ...retained
  } = metadata;
  const nextMetadata = {
    ...retained,
    schema_version:3,
    current_stage:metadata.current_stage === LEGACY_FINALIZATION_STAGE ? "IDEA" : metadata.current_stage,
    idea_revision:ideaRevision,
    idea_readiness:checked ? "IDEA_READY" : (metadata.idea_readiness === "NOT_STARTED" ? "NOT_STARTED" : "IDEA_IN_PROGRESS"),
    latest_successful_idea_result:checked ? {
      check_id:previousResult?.check_id || previousResult?.finalization_id || `idea-check-migrated-${ideaRevision}`,
      idea_revision:ideaRevision,
      artifact_path:"IDEA.md",
      artifact_hash:`sha256:${sha256(idea)}`,
      completed_at:previousResult?.completed_at || now(),
      migrated_from:legacyReady ? LEGACY_FINALIZATION_STAGE : "IDEA"
    } : null,
    contract_generation:Math.max(1, Number(metadata.contract_generation || metadata.idea_generation || 0)),
    idea_generation:Math.max(1, Number(metadata.idea_generation || metadata.contract_generation || 0)),
    plan_workspace_ids:Array.isArray(metadata.plan_workspace_ids) ? metadata.plan_workspace_ids : [],
    migration:{...(metadata.migration || {}),v2_to_v3:{completed_at:now(),archive:"archive/migrations/v2-to-v3/MIGRATION.json"}},
    updated_at:now()
  };

  const sessions = await readJson(workspace.sessions, {schema_version:1,stages:{}});
  const legacySession = sessions.stages?.[`${LEGACY_FINALIZATION_STAGE}:idea`] || null;
  const ideaSession = sessions.stages?.["IDEA:idea"] || {};
  const nextStages = {...(sessions.stages || {})};
  delete nextStages[`${LEGACY_FINALIZATION_STAGE}:idea`];
  if (checked) nextStages["IDEA:idea"] = {
    ...ideaSession,
    stage:"IDEA",
    last_outcome:"READY_TO_TRANSITION",
    last_revision:ideaRevision,
    last_message:legacySession?.last_message || ideaSession.last_message || "Перенесено из проверенной идеи прежней схемы.",
    updated_at:now()
  };

  const viewState = await readJson(workspace.viewState, {});
  const nextViewState = {
    ...viewState,
    expanded_stage:viewState.expanded_stage === LEGACY_FINALIZATION_STAGE ? "IDEA" : viewState.expanded_stage,
    updated_at:now()
  };

  for (const technicalId of nextMetadata.technical_workspace_ids || []) {
    const technicalPath = paths.technical(workspaceId, technicalId).metadata;
    const technical = await readJson(technicalPath, null);
    if (!technical) continue;
    const legacySource = technical.source_idea || {};
    await writeJsonAtomic(technicalPath, {
      ...technical,
      schema_version:3,
      source_idea:{
        idea_check_id:legacySource.idea_check_id || legacySource.finalization_id || nextMetadata.latest_successful_idea_result?.check_id || null,
        idea_revision:Number(legacySource.idea_revision || ideaRevision),
        artifact_hash:legacySource.artifact_hash || nextMetadata.latest_successful_idea_result?.artifact_hash || null,
        subject_snapshot_hash:legacySource.subject_snapshot_hash || nextMetadata.subject_snapshot_hash || null,
        generation:Number(legacySource.generation || nextMetadata.idea_generation || 1)
      },
      plan_workspace_ids:Array.isArray(technical.plan_workspace_ids) ? technical.plan_workspace_ids : [],
      updated_at:now()
    });
  }

  const migrationRecord = {
    schema_version:1,
    migration:"v2-to-v3",
    completed_at:now(),
    archived_files:archived,
    source_metadata:metadata,
    canonical_idea_hash:`sha256:${sha256(idea)}`
  };
  await writeJsonAtomic(path.join(archiveRoot, "MIGRATION.json"), migrationRecord);
  await Promise.all([
    writeJsonAtomic(workspace.metadata, nextMetadata),
    writeJsonAtomic(workspace.sessions, {...sessions,stages:nextStages,updated_at:now()}),
    writeJsonAtomic(workspace.viewState, nextViewState)
  ]);

  for (const relative of ["UNDERSTANDING.md", "IDEAS.md"]) await fs.rm(path.join(workspace.idea, relative), {force:true});
  for (const directory of ["finalization", "final"]) await fs.rm(path.join(workspace.idea, directory), {recursive:true,force:true});
  return {metadata:nextMetadata,migrated:true};
}

module.exports = {migrateWorkspaceV2ToV3, LEGACY_FINALIZATION_STAGE};
