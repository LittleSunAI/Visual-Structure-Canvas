"use strict";

const crypto = require("crypto");
const {createReadStream} = require("fs");
const fs = require("fs/promises");
const path = require("path");

const FINAL_STAGES = Object.freeze(["SPEC", "FUNCTIONAL", "SAFETY", "PERFORMANCE"]);
const PIPELINE_STATUSES = new Set(["NOT_STARTED", "RUNNING", "PASS", "FAIL", "BLOCKED", "UNCERTAIN", "COMPLETE", "STALE"]);
const CHECKER_STATUSES = new Set(["PENDING", "RUNNING", "PASS", "FAIL", "BLOCKED", "UNCERTAIN", "STALE"]);
const LIVENESS_EVENTS = new Set(["HEARTBEAT", "CAPACITY_WAIT", "CANCEL", "LEASE_EXPIRED", "LOST", "NUDGE", "REDISPATCH", "RESULT"]);
const SEVERITIES = new Set(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const CAUSE_LEVELS = new Set(["REQUIREMENT", "IDEA", "TECH", "PLAN", "IMPLEMENTATION", "ENVIRONMENT", "UNKNOWN"]);

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function fail(message, code = "PROTOCOL_ERROR") { throw Object.assign(new Error(message), {code}); }
function assert(value, message, code) { if (!value) fail(message, code); }
function nonEmpty(value, name) { assert(typeof value === "string" && value.trim(), `${name} is required.`); return value.trim(); }
function integer(value, name, minimum = 0) { assert(Number.isInteger(value) && value >= minimum, `${name} is invalid.`); return value; }
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function hash(value) { return `sha256:${crypto.createHash("sha256").update(typeof value === "string" ? value : stable(value)).digest("hex")}`; }
function exactKeys(value, keys, name) {
  assert(value && typeof value === "object" && !Array.isArray(value), `${name} must be an object.`);
  for (const key of keys) assert(Object.prototype.hasOwnProperty.call(value, key), `${name}.${key} is required.`);
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  assert(!unknown.length, `${name} contains unknown field(s): ${unknown.join(", ")}.`);
}
function uniqueReceipts(value, name) {
  assert(Array.isArray(value), `${name} must be an array.`);
  const refs = value.map(item => typeof item === "string" ? item : item?.receiptId).map(item => nonEmpty(item, `${name} receipt`));
  assert(new Set(refs).size === refs.length, `${name} contains duplicate receipts.`);
  return clone(value);
}

function projectFingerprint({provider, entries, exclusionsRevision = 1} = {}) {
  nonEmpty(provider, "projectFingerprint.provider");
  integer(exclusionsRevision, "projectFingerprint.exclusionsRevision", 1);
  assert(Array.isArray(entries), "Fingerprint entries must be an array.");
  const normalized = entries.map(entry => {
    exactKeys(entry, ["path", "digest"], "FingerprintEntry");
    return {path: nonEmpty(entry.path, "FingerprintEntry.path").replace(/\\/gu, "/"), digest: nonEmpty(entry.digest, "FingerprintEntry.digest")};
  }).sort((left, right) => left.path.localeCompare(right.path, "en"));
  assert(new Set(normalized.map(entry => entry.path)).size === normalized.length, "Fingerprint entries contain duplicate paths.");
  return {
    provider,
    rootHash: hash(normalized),
    includedSetHash: hash(normalized.map(entry => entry.path)),
    exclusionsRevision
  };
}

const DEFAULT_FINGERPRINT_EXCLUSIONS = Object.freeze([
  ".git", "node_modules", ".build-temp", ".tmp-tests", ".cache", "Cache", "Code Cache", "GPUCache",
  "data", "artifacts", "releases", "coverage", "dist", "build", "out", "bin", "obj", "snapshots", "recovery-quarantine",
  "user-data", "logs", "tmp", "temp", "dumps", "debug.log", ".smart-memory-evidence"
]);
const DEFAULT_FINGERPRINT_ROOT_FILE_EXCLUSIONS = new Set([
  "Visual Structure Canvas.exe", "chrome_100_percent.pak", "chrome_200_percent.pak", "d3dcompiler_47.dll",
  "dxcompiler.dll", "dxil.dll", "ffmpeg.dll", "icudtl.dat", "libEGL.dll", "libGLESv2.dll",
  "LICENSE.electron.txt", "LICENSES.chromium.html", "resources.pak", "snapshot_blob.bin",
  "v8_context_snapshot.bin", "vk_swiftshader.dll", "vk_swiftshader_icd.json", "vulkan-1.dll"
]);
const DEFAULT_FINGERPRINT_RUNTIME_PATH_EXCLUSIONS = new Set([
  "resources/app.asar", "resources/app.asar.unpacked", "resources/default_app.asar"
]);

function digestFile(absolute, streamFactory = createReadStream) {
  return new Promise((resolve,reject) => {
    const digest=crypto.createHash("sha256"),stream=streamFactory(absolute,{highWaterMark:1024*1024});
    stream.on("data",chunk=>digest.update(chunk));
    stream.once("error",reject);
    stream.once("end",()=>resolve(`sha256:${digest.digest("hex")}`));
  });
}

function entryDisappeared(error) { return ["ENOENT", "ENOTDIR"].includes(String(error?.code || "").toUpperCase()); }
function undecodableWindowsEntry(name, error, platform = process.platform) {
  return platform === "win32" && String(name || "").includes("\uFFFD") && entryDisappeared(error);
}
function unstableProjectScanError(error, target) {
  const result = new Error(`Project tree changed while it was being scanned: ${target}`);
  result.code = "PROJECT_SCAN_UNSTABLE";
  result.cause = error;
  result.path = target;
  return result;
}

async function snapshotProjectRoot(projectRoot, {
  exclude = DEFAULT_FINGERPRINT_EXCLUSIONS,
  exclusionsRevision = 4,
  fsApi = fs,
  streamFactory = createReadStream,
  platform = process.platform,
  scanRetries = 2,
  onSkippedEntry = null
} = {}) {
  const root = path.resolve(nonEmpty(projectRoot, "projectRoot")), excluded = new Set(exclude), retries = Math.max(0, Number(scanRetries) || 0);
  const scan = async () => {
    const entries = [];
    async function visit(directory) {
      const children = await fsApi.readdir(directory, {withFileTypes:true});
      children.sort((left,right)=>left.name.localeCompare(right.name,"en"));
      for (const child of children) {
        if (excluded.has(child.name)) continue;
        if (directory === root && DEFAULT_FINGERPRINT_ROOT_FILE_EXCLUSIONS.has(child.name)) continue;
        const absolute=path.join(directory,child.name),relative=path.relative(root,absolute).replace(/\\/gu,"/");
        if (DEFAULT_FINGERPRINT_RUNTIME_PATH_EXCLUSIONS.has(relative.toLowerCase())) continue;
        try {
          if (child.isSymbolicLink()) { entries.push({path:relative,digest:hash(`symlink:${await fsApi.readlink(absolute)}`)}); continue; }
          if (child.isDirectory()) { await visit(absolute); continue; }
          if (!child.isFile()) continue;
          const digest=await digestFile(absolute,streamFactory);
          entries.push({path:relative,digest});
        } catch (error) {
          // Win32 can enumerate a directory entry whose UTF-16 name contains an
          // unpaired surrogate. Node exposes replacement characters for that name,
          // so joining the returned name can never address the same entry again.
          // Such an entry cannot contribute stable bytes to the fingerprint.
          if (undecodableWindowsEntry(child.name,error,platform)) {
            onSkippedEntry?.({path:relative,code:String(error.code||"ENOENT"),reason:"undecodable-windows-entry"});
            continue;
          }
          throw error;
        }
      }
    }
    await visit(root);
    return {...projectFingerprint({provider:"file-manifest.v1",entries,exclusionsRevision}),entries};
  };
  for (let attempt = 0; ; attempt += 1) {
    try { return await scan(); }
    catch (error) {
      if (!entryDisappeared(error)) throw error;
      const target=path.resolve(String(error.path||root));
      if (target === root) throw error;
      if (attempt < retries) continue;
      throw unstableProjectScanError(error,target);
    }
  }
}

async function fingerprintProjectRoot(projectRoot, options = {}) {
  const {entries: _entries, ...fingerprint} = await snapshotProjectRoot(projectRoot, options);
  return fingerprint;
}

function diffProjectSnapshots(before, after) {
  assert(before && Array.isArray(before.entries), "Before project snapshot is invalid.");
  assert(after && Array.isArray(after.entries), "After project snapshot is invalid.");
  const beforeByPath=new Map(before.entries.map(entry=>[entry.path,entry.digest]));
  const afterByPath=new Map(after.entries.map(entry=>[entry.path,entry.digest]));
  const added=[],modified=[],deleted=[];
  for(const [entryPath,digest] of afterByPath){if(!beforeByPath.has(entryPath))added.push(entryPath);else if(beforeByPath.get(entryPath)!==digest)modified.push(entryPath);}
  for(const entryPath of beforeByPath.keys())if(!afterByPath.has(entryPath))deleted.push(entryPath);
  for(const values of [added,modified,deleted])values.sort((left,right)=>left.localeCompare(right,"en"));
  return {added,modified,deleted,changedPaths:[...added,...modified,...deleted].sort((left,right)=>left.localeCompare(right,"en"))};
}

const CANDIDATE_KEYS = [
  "schema", "candidateId", "candidateRevision", "taskId", "runId", "transferRevision",
  "executionSnapshotRef", "parentBaselineRevision", "mutationOwnerEpoch", "projectFingerprint",
  "changedTargetReceipts", "sideEffectReceipts", "documentBindings", "generation", "bootSessionId",
  "createdAt", "integrityStatus"
];

function validateCandidateSnapshot(input) {
  const value = clone(input);
  exactKeys(value, CANDIDATE_KEYS, "CandidateSnapshot.v1");
  assert(value.schema === "CandidateSnapshot.v1", "Candidate snapshot schema is invalid.");
  for (const key of ["candidateId", "taskId", "runId", "executionSnapshotRef", "bootSessionId", "createdAt"]) nonEmpty(value[key], `CandidateSnapshot.${key}`);
  integer(value.candidateRevision, "CandidateSnapshot.candidateRevision", 1);
  integer(value.transferRevision, "CandidateSnapshot.transferRevision");
  integer(value.parentBaselineRevision, "CandidateSnapshot.parentBaselineRevision");
  integer(value.mutationOwnerEpoch, "CandidateSnapshot.mutationOwnerEpoch");
  integer(value.generation, "CandidateSnapshot.generation");
  exactKeys(value.projectFingerprint, ["provider", "rootHash", "includedSetHash", "exclusionsRevision"], "CandidateSnapshot.projectFingerprint");
  for (const key of ["provider", "rootHash", "includedSetHash"]) nonEmpty(value.projectFingerprint[key], `CandidateSnapshot.projectFingerprint.${key}`);
  integer(value.projectFingerprint.exclusionsRevision, "CandidateSnapshot.projectFingerprint.exclusionsRevision", 1);
  uniqueReceipts(value.changedTargetReceipts, "CandidateSnapshot.changedTargetReceipts");
  uniqueReceipts(value.sideEffectReceipts, "CandidateSnapshot.sideEffectReceipts");
  assert(value.documentBindings && typeof value.documentBindings === "object" && !Array.isArray(value.documentBindings), "CandidateSnapshot.documentBindings is required.");
  assert(value.integrityStatus === "VERIFIED", "A new candidate snapshot must be VERIFIED.");
  return value;
}

function createCandidateSnapshot(input = {}) {
  const candidateRevision = integer(input.candidateRevision, "candidateRevision", 1);
  const value = {
    schema: "CandidateSnapshot.v1",
    candidateId: nonEmpty(input.candidateId || `candidate:${input.runId}:${candidateRevision}`, "candidateId"),
    candidateRevision,
    taskId: input.taskId,
    runId: input.runId,
    transferRevision: input.transferRevision,
    executionSnapshotRef: input.executionSnapshotRef,
    parentBaselineRevision: input.parentBaselineRevision,
    mutationOwnerEpoch: input.mutationOwnerEpoch,
    projectFingerprint: clone(input.projectFingerprint),
    changedTargetReceipts: clone(input.changedTargetReceipts || []),
    sideEffectReceipts: clone(input.sideEffectReceipts || []),
    documentBindings: clone(input.documentBindings || {}),
    generation: input.generation,
    bootSessionId: input.bootSessionId,
    createdAt: input.createdAt || new Date().toISOString(),
    integrityStatus: "VERIFIED"
  };
  return validateCandidateSnapshot(value);
}

function compareCandidate(candidate, binding = {}) {
  const valid = validateCandidateSnapshot(candidate);
  const checks = {
    candidateId: binding.candidateId == null || binding.candidateId === valid.candidateId,
    candidateRevision: binding.candidateRevision == null || binding.candidateRevision === valid.candidateRevision,
    rootHash: binding.rootHash == null || binding.rootHash === valid.projectFingerprint.rootHash,
    baselineRevision: binding.baselineRevision == null || binding.baselineRevision === valid.parentBaselineRevision,
    generation: binding.generation == null || binding.generation === valid.generation,
    bootSessionId: binding.bootSessionId == null || binding.bootSessionId === valid.bootSessionId
  };
  return {matches: Object.values(checks).every(Boolean), checks};
}

function checkerRiskProfile(stage, risk = {}) {
  assert(FINAL_STAGES.includes(stage), `Unknown final checker stage: ${stage}.`);
  const declared = String(risk.requiredClass || "").toUpperCase();
  const computed = risk.critical === true ? "CRITICAL" : risk.high === true || ["SAFETY", "PERFORMANCE"].includes(stage) ? "HIGH" : "NORMAL";
  const rank = {NORMAL: 0, HIGH: 1, CRITICAL: 2};
  const requiredClass = rank[declared] > rank[computed] ? declared : computed;
  assert(Object.prototype.hasOwnProperty.call(rank, requiredClass), "Unknown checker risk class.");
  const availableProfiles = new Set((risk.availableProfiles || ["NORMAL", "HIGH", "CRITICAL"]).map(item => String(item).toUpperCase()));
  return {requiredClass, profile: risk.profile || requiredClass, available: availableProfiles.has(requiredClass)};
}

function validateFindingBatch(input) {
  const value = clone(input);
  exactKeys(value, ["schema", "batchId", "pipelineId", "candidateId", "candidateRevision", "checkerStage", "attemptId", "complete", "findings", "createdAt"], "FindingBatch.v1");
  assert(value.schema === "FindingBatch.v1", "Finding batch schema is invalid.");
  for (const key of ["batchId", "pipelineId", "candidateId", "checkerStage", "attemptId", "createdAt"]) nonEmpty(value[key], `FindingBatch.${key}`);
  assert(FINAL_STAGES.includes(value.checkerStage), "Finding batch checker stage is invalid.");
  integer(value.candidateRevision, "FindingBatch.candidateRevision", 1);
  assert(value.complete === true, "Finding batch must be complete before FAIL is accepted.");
  assert(Array.isArray(value.findings) && value.findings.length > 0, "FAIL requires at least one complete finding.");
  const ids = new Set();
  for (const finding of value.findings) {
    exactKeys(finding, ["findingId", "criterion", "evidenceRefs", "severity", "causeLevel", "summary"], "Finding.v1");
    nonEmpty(finding.findingId, "Finding.findingId"); nonEmpty(finding.criterion, "Finding.criterion"); nonEmpty(finding.summary, "Finding.summary");
    assert(!ids.has(finding.findingId), "Finding batch contains duplicate finding IDs."); ids.add(finding.findingId);
    assert(Array.isArray(finding.evidenceRefs) && finding.evidenceRefs.length > 0, "Finding evidenceRefs are required.");
    finding.evidenceRefs.forEach(ref => nonEmpty(ref, "Finding.evidenceRef"));
    assert(SEVERITIES.has(finding.severity), "Finding severity is invalid.");
    assert(CAUSE_LEVELS.has(finding.causeLevel), "Finding causeLevel is invalid.");
  }
  return value;
}

function createFindingBatch(input = {}) {
  const findings = (input.findings || []).map((finding, index) => ({
    findingId: finding.findingId || `finding:${input.pipelineId}:${input.checkerStage}:${index + 1}`,
    criterion: finding.criterion,
    evidenceRefs: clone(finding.evidenceRefs || []),
    severity: String(finding.severity || "MEDIUM").toUpperCase(),
    causeLevel: String(finding.causeLevel || "IMPLEMENTATION").toUpperCase(),
    summary: finding.summary
  }));
  return validateFindingBatch({
    schema: "FindingBatch.v1", batchId: input.batchId || `finding-batch:${input.pipelineId}:${input.checkerStage}`,
    pipelineId: input.pipelineId, candidateId: input.candidateId, candidateRevision: input.candidateRevision,
    checkerStage: input.checkerStage, attemptId: input.attemptId, complete: true, findings,
    createdAt: input.createdAt || new Date().toISOString()
  });
}

function normalizeFinalOrder(order = FINAL_STAGES) {
  assert(Array.isArray(order) && order.length > 0, "Final pipeline requires at least one checker stage.");
  const selected = FINAL_STAGES.filter(stage => order.includes(stage));
  assert(selected.length === order.length && new Set(order).size === order.length && stable(selected) === stable(order), "Final pipeline order is invalid.");
  return selected;
}

function createFinalPipelineAttempt({pipelineId, runId, candidate, generation, bootSessionId, order = FINAL_STAGES, createdAt = new Date().toISOString()} = {}) {
  const snapshot = validateCandidateSnapshot(candidate);
  assert(compareCandidate(snapshot, {generation, bootSessionId}).matches, "Pipeline binding does not match candidate generation/boot session.", "STALE_BINDING");
  const finalOrder = normalizeFinalOrder(order);
  const value = {
    schema: "FinalPipelineAttempt.v1", pipelineId: nonEmpty(pipelineId, "pipelineId"), runId: nonEmpty(runId, "runId"),
    candidateId: snapshot.candidateId, candidateRevision: snapshot.candidateRevision, rootHash: snapshot.projectFingerprint.rootHash,
    baselineRevision: snapshot.parentBaselineRevision, generation, bootSessionId, order: finalOrder, currentIndex: 0,
    checkers: finalOrder.map(stage => ({stage, status: "PENDING", attemptId: null, resultRef: null, findingBatchRef: null, riskProfile: null})),
    status: "NOT_STARTED", findingBatchRef: null, createdAt, updatedAt: createdAt
  };
  return validateFinalPipelineAttempt(value);
}

function validateFinalPipelineAttempt(input) {
  const value = clone(input);
  exactKeys(value, ["schema", "pipelineId", "runId", "candidateId", "candidateRevision", "rootHash", "baselineRevision", "generation", "bootSessionId", "order", "currentIndex", "checkers", "status", "findingBatchRef", "createdAt", "updatedAt"], "FinalPipelineAttempt.v1");
  assert(value.schema === "FinalPipelineAttempt.v1", "Final pipeline schema is invalid.");
  for (const key of ["pipelineId", "runId", "candidateId", "rootHash", "bootSessionId", "createdAt", "updatedAt"]) nonEmpty(value[key], `FinalPipelineAttempt.${key}`);
  integer(value.candidateRevision, "FinalPipelineAttempt.candidateRevision", 1); integer(value.baselineRevision, "FinalPipelineAttempt.baselineRevision"); integer(value.generation, "FinalPipelineAttempt.generation");
  const order = normalizeFinalOrder(value.order);
  integer(value.currentIndex, "FinalPipelineAttempt.currentIndex"); assert(value.currentIndex < order.length, "Final pipeline currentIndex is invalid.");
  assert(PIPELINE_STATUSES.has(value.status), "Final pipeline status is invalid.");
  assert(Array.isArray(value.checkers) && value.checkers.length === order.length, "Final pipeline checker set is incomplete.");
  value.checkers.forEach((checker, index) => {
    exactKeys(checker, ["stage", "status", "attemptId", "resultRef", "findingBatchRef", "riskProfile"], "FinalPipelineChecker.v1");
    assert(checker.stage === order[index] && CHECKER_STATUSES.has(checker.status), "Final pipeline checker state is invalid.");
  });
  return value;
}

function beginChecker(pipeline, {candidate, stage, risk = {}, attemptId, now = new Date().toISOString()} = {}) {
  const current = validateFinalPipelineAttempt(pipeline), snapshot = validateCandidateSnapshot(candidate);
  const binding = compareCandidate(snapshot, current);
  if (!binding.matches) return {...current, status: "STALE", checkers: current.checkers.map(item => item.status === "PASS" ? {...item, status: "STALE"} : item), updatedAt: now};
  assert(!["FAIL", "COMPLETE", "STALE"].includes(current.status), `Pipeline ${current.status} cannot dispatch a checker.`);
  assert(stage === current.order[current.currentIndex], `Checker ${stage} is out of order.`);
  assert(current.checkers.slice(0, current.currentIndex).every(item => item.status === "PASS"), "Previous checker verdict is not PASS.");
  const profile = checkerRiskProfile(stage, risk);
  if (!profile.available) return {...current, status: "BLOCKED", checkers: current.checkers.map(item => item.stage === stage ? {...item, status: "BLOCKED", riskProfile: profile} : item), updatedAt: now};
  const existing = current.checkers[current.currentIndex];
  if (existing.status === "RUNNING") {
    assert(existing.attemptId === attemptId, "A second checker attempt cannot replace a running attempt.", "REVISION_CONFLICT");
    return current;
  }
  assert(existing.status === "PENDING" || ["BLOCKED", "UNCERTAIN"].includes(existing.status), "Checker has already reached a terminal verdict.");
  const next = clone(current);
  next.status = "RUNNING"; next.updatedAt = now;
  next.checkers[current.currentIndex] = {...existing, status: "RUNNING", attemptId: nonEmpty(attemptId, "checker attemptId"), resultRef: null, findingBatchRef: null, riskProfile: profile};
  return validateFinalPipelineAttempt(next);
}

function acceptCheckerResult(pipeline, {candidate, stage, attemptId, verdict, resultRef, findingBatch = null, generation, bootSessionId, now = new Date().toISOString()} = {}) {
  const current = validateFinalPipelineAttempt(pipeline), snapshot = validateCandidateSnapshot(candidate);
  if (!compareCandidate(snapshot, {...current, generation, bootSessionId}).matches) return {accepted: false, reason: "STALE_BINDING", pipeline: {...current, status: "STALE", updatedAt: now}};
  assert(stage === current.order[current.currentIndex], "Checker result is out of order.");
  const checker = current.checkers[current.currentIndex];
  if (["PASS", "FAIL"].includes(checker.status)) return {accepted: checker.attemptId === attemptId && checker.resultRef === resultRef, duplicate: true, pipeline: current};
  assert(checker.status === "RUNNING" && checker.attemptId === attemptId, "Checker result does not match the running attempt.", "STALE_BINDING");
  const normalized = String(verdict || "").toUpperCase();
  assert(["PASS", "FAIL", "BLOCKED", "UNCERTAIN"].includes(normalized), "Unknown checker verdict.");
  const next = clone(current), index = current.currentIndex;
  if (normalized === "FAIL") {
    const batch = validateFindingBatch(findingBatch);
    assert(batch.pipelineId === current.pipelineId && batch.candidateId === current.candidateId && batch.candidateRevision === current.candidateRevision && batch.checkerStage === stage && batch.attemptId === attemptId, "Finding batch binding is stale.");
    next.checkers[index] = {...checker, status: "FAIL", resultRef: nonEmpty(resultRef, "checker resultRef"), findingBatchRef: batch.batchId};
    next.status = "FAIL"; next.findingBatchRef = batch.batchId;
  } else {
    next.checkers[index] = {...checker, status: normalized, resultRef: nonEmpty(resultRef, "checker resultRef")};
    if (normalized === "PASS") {
      if (index === current.order.length - 1) next.status = "COMPLETE";
      else { next.currentIndex += 1; next.status = "PASS"; }
    } else next.status = normalized;
  }
  next.updatedAt = now;
  return {accepted: true, duplicate: false, pipeline: validateFinalPipelineAttempt(next)};
}

function replaceLostChecker(pipeline, {candidate, stage, lostAttemptId, replacementAttemptId, effectStatus = "UNKNOWN", now = new Date().toISOString()} = {}) {
  const current=validateFinalPipelineAttempt(pipeline),snapshot=validateCandidateSnapshot(candidate),checker=current.checkers[current.currentIndex];
  assert(compareCandidate(snapshot,current).matches,"Replacement checker candidate binding is stale.","STALE_BINDING");
  assert(stage===current.order[current.currentIndex]&&checker.status==="RUNNING"&&checker.attemptId===lostAttemptId,"Lost checker attempt binding is stale.","STALE_BINDING");
  const disposition=recoveryDisposition({sideEffectClass:"READ_ONLY",effectStatus});
  assert(disposition==="REDISPATCH","Read-only checker replacement is not safe.","RECONCILE_REQUIRED");
  const reset=clone(current);reset.status="UNCERTAIN";reset.updatedAt=now;reset.checkers[current.currentIndex]={...checker,status:"UNCERTAIN",resultRef:null};
  return beginChecker(reset,{candidate:snapshot,stage,attemptId:replacementAttemptId,risk:{requiredClass:checker.riskProfile?.requiredClass,availableProfiles:["NORMAL","HIGH","CRITICAL"]},now});
}

function completeGate(pipeline, binding = {}) {
  const current = validateFinalPipelineAttempt(pipeline);
  assert(current.status === "COMPLETE", "Final pipeline is not complete.");
  assert(current.checkers.every(item => item.status === "PASS" && item.resultRef), "All mandatory final verdicts must be durable PASS.");
  for (const key of ["candidateId", "candidateRevision", "rootHash", "baselineRevision", "generation", "bootSessionId"]) assert(binding[key] === current[key], `Complete Gate ${key} binding is stale.`, "STALE_BINDING");
  return Object.freeze(clone({...current, immutable: true}));
}

function createLivenessState({attemptId, generation, bootSessionId, sideEffectClass = "READ_ONLY", now = new Date().toISOString()} = {}) {
  return {schema: "AttemptLiveness.v1", attemptId: nonEmpty(attemptId, "attemptId"), generation: integer(generation, "generation"), bootSessionId: nonEmpty(bootSessionId, "bootSessionId"), sideEffectClass, status: "LIVE", command: null, lastHeartbeatAt: now, nudgeCount: 0, redispatchCount: 0, updatedAt: now};
}

function reduceLiveness(input, event = {}) {
  const state = clone(input); assert(state?.schema === "AttemptLiveness.v1", "Attempt liveness schema is invalid.");
  assert(LIVENESS_EVENTS.has(event.type), `Unknown liveness event: ${event.type}.`);
  const now = event.at || new Date().toISOString();
  if (event.type === "RESULT") {
    if (event.attemptId !== state.attemptId || event.generation !== state.generation || event.bootSessionId !== state.bootSessionId || ["CANCELLED", "LEASE_EXPIRED", "REDISPATCH_PENDING", "SAFE_HOLD"].includes(state.status)) return {...state, lateResultRejected: true, updatedAt: now};
    return {...state, status: "TERMINAL", command: null, result: event.result || "UNKNOWN", updatedAt: now};
  }
  if (event.type === "HEARTBEAT") return {...state, status: "LIVE", command: null, lastHeartbeatAt: now, updatedAt: now};
  if (event.type === "CAPACITY_WAIT") return {...state, status: "CAPACITY_WAIT", command: null, updatedAt: now};
  if (event.type === "CANCEL") return {...state, status: "CANCELLED", command: "CANCEL", updatedAt: now};
  if (event.type === "LEASE_EXPIRED") return {...state, status: "LEASE_EXPIRED", command: "RECONCILE", updatedAt: now};
  if (event.type === "LOST") return {...state, status: "LOST", command: "RECONCILE", updatedAt: now};
  if (event.type === "NUDGE") return {...state, status: "NUDGED", command: "NUDGE", nudgeCount: Number(state.nudgeCount || 0) + 1, updatedAt: now};
  assert(event.type === "REDISPATCH", "Unsupported liveness transition.");
  assert(event.effectDisposition === "ABSENT" || state.sideEffectClass === "READ_ONLY", "Mutating attempt cannot be redispatched before its effect is proven absent.", "RECONCILE_REQUIRED");
  return {...state, status: "REDISPATCH_PENDING", command: "REDISPATCH", redispatchCount: Number(state.redispatchCount || 0) + 1, generation: state.generation + 1, updatedAt: now};
}

function recoveryDisposition({sideEffectClass, effectStatus} = {}) {
  const effect = String(effectStatus || "UNKNOWN").toUpperCase();
  if (effect === "COMPLETE") return "ACCEPT_EXISTING";
  if (effect === "ABSENT") return "REDISPATCH";
  if (sideEffectClass === "READ_ONLY") return "REDISPATCH";
  return "SAFE_HOLD";
}

module.exports = {
  FINAL_STAGES, DEFAULT_FINGERPRINT_EXCLUSIONS, projectFingerprint, snapshotProjectRoot, fingerprintProjectRoot, diffProjectSnapshots, validateCandidateSnapshot, createCandidateSnapshot, compareCandidate,
  checkerRiskProfile, validateFindingBatch, createFindingBatch, validateFinalPipelineAttempt,
  createFinalPipelineAttempt, beginChecker, acceptCheckerResult, replaceLostChecker, completeGate,
  createLivenessState, reduceLiveness, recoveryDisposition, hash, stable
};
