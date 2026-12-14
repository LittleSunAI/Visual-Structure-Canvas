"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {writeArchiveFile, inspectArchive, hashFile, zipError} = require("./zip-adapter");

async function captureTargetState(destinationPath) {
  const target = path.resolve(destinationPath);
  try {
    const stat = await fs.lstat(target, {bigint: true});
    if (!stat.isFile() || stat.isSymbolicLink()) throw zipError("destination_type", "ZIP destination must be a regular file.");
    const digest=await hashFile(target),after=await fs.lstat(target,{bigint:true});
    if(!after.isFile()||after.isSymbolicLink()||stat.size!==after.size||stat.mtimeNs!==after.mtimeNs||stat.dev!==after.dev||stat.ino!==after.ino)throw zipError("destination_changed","ZIP destination changed while its identity was captured.");
    return {
      kind: "file",
      size: Number(after.size),
      mtime_ns: String(after.mtimeNs),
      dev: String(after.dev),
      ino: String(after.ino),
      sha256: digest
    };
  } catch (error) {
    if (error?.code === "ENOENT") return {kind: "absent"};
    throw error;
  }
}

function sameTargetState(left, right) {
  if (!left || !right || left.kind !== right.kind) return false;
  if (left.kind === "absent") return true;
  return left.size === right.size && left.mtime_ns === right.mtime_ns && left.dev === right.dev && left.ino === right.ino && left.sha256 === right.sha256;
}

async function safeRemoveOwn(file) {
  if (!file) return;
  await fs.rm(file, {force: true}).catch(() => {});
}

async function validateRecoveryJournal(privateJournal){
  if(!privateJournal?.destination_path)throw zipError("destination_recovery_journal","Destination recovery journal is incomplete.");
  const target=path.resolve(privateJournal.destination_path),parent=path.dirname(target),parentStat=await fs.lstat(parent);
  if(!parentStat.isDirectory()||parentStat.isSymbolicLink())throw zipError("destination_recovery_journal","Destination recovery parent is unsafe.");
  const targetName=path.basename(target),checkSibling=(value,suffix)=>{
    if(!value)return null;const resolved=path.resolve(value),name=path.basename(resolved);
    if(path.dirname(resolved)!==parent||resolved===target||!name.startsWith(`.${targetName}.`)||!name.endsWith(suffix))throw zipError("destination_recovery_journal","Destination recovery journal contains an unsafe sibling path.");
    return resolved;
  };
  return {target,backup:checkSibling(privateJournal.backup_path,".bak"),temporary:checkSibling(privateJournal.temporary_path,".tmp")};
}

async function restorePredecessor({target, backup, expectedFinalHash = null}) {
  if (!backup) {
    if (expectedFinalHash) {
      const state = await captureTargetState(target).catch(() => null);
      if (state?.kind === "file" && state.sha256 === expectedFinalHash) await safeRemoveOwn(target);
    }
    return;
  }
  const backupState = await captureTargetState(backup).catch(() => null);
  if (!backupState || backupState.kind !== "file") return;
  const targetState = await captureTargetState(target).catch(() => null);
  if (!targetState || targetState.kind === "absent" || (expectedFinalHash && targetState.sha256 === expectedFinalHash)) {
    if (targetState?.kind === "file") await safeRemoveOwn(target);
    await fs.rename(backup, target);
  }
}

async function writeDestinationArchive({
  destinationPath,
  entries,
  expectedTargetState,
  overwriteConfirmed = false,
  updatePrivate = async () => {},
  beforePublish = async () => {},
  commitReceipt,
  signal = null
} = {}) {
  const target = path.resolve(destinationPath);
  const parent = path.dirname(target);
  const parentStat = await fs.lstat(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw zipError("destination_parent", "ZIP destination parent must be a regular directory.");
  if (!expectedTargetState || (expectedTargetState.kind === "file" && !overwriteConfirmed)) throw zipError("destination_confirmation", "Existing ZIP destination was not explicitly confirmed for overwrite.");
  const token = crypto.randomBytes(8).toString("hex");
  const temporary = path.join(parent, "." + path.basename(target) + "." + token + ".tmp");
  const backup = expectedTargetState.kind === "file" ? path.join(parent, "." + path.basename(target) + "." + token + ".bak") : null;
  let published = false;
  let result = null;
  await updatePrivate({destination_path: target, temporary_path: temporary, backup_path: backup, expected_target: expectedTargetState, phase: "writing"});
  try {
    result = await writeArchiveFile({outputPath: temporary, entries, signal});
    await updatePrivate({destination_path: target, temporary_path: temporary, backup_path: backup, expected_target: expectedTargetState, final_hash: result.sha256, phase: "self_checked"});
    const actualTarget = await captureTargetState(target);
    if (!sameTargetState(actualTarget, expectedTargetState)) throw zipError("destination_changed", "ZIP destination changed after the save confirmation.");
    await beforePublish({...result, destination_basename: path.basename(target)});
    if (expectedTargetState.kind === "absent") {
      try { await fs.link(temporary, target); }
      catch (error) {
        if (error?.code === "EEXIST") throw zipError("destination_changed", "ZIP destination was created after the save confirmation.");
        throw error;
      }
      await fs.unlink(temporary);
    } else {
      await fs.rename(target, backup);
      const backupState = await captureTargetState(backup);
      if (!sameTargetState(backupState, expectedTargetState)) {
        await fs.rename(backup, target).catch(() => {});
        throw zipError("destination_changed", "ZIP destination changed during publication.");
      }
      await fs.rename(temporary, target);
    }
    published = true;
    await updatePrivate({destination_path: target, temporary_path: null, backup_path: backup, expected_target: expectedTargetState, final_hash: result.sha256, phase: "published"});
    const finalState = await captureTargetState(target);
    if (finalState.kind !== "file" || finalState.sha256 !== result.sha256) throw zipError("destination_verification", "Published ZIP does not match the self-checked temporary archive.");
    await inspectArchive({archivePath: target, signal});
    if (typeof commitReceipt !== "function") throw new Error("Destination transaction requires a receipt commit callback.");
    const receipt = await commitReceipt({...result, destination_basename: path.basename(target)});
    await updatePrivate({destination_path: target, temporary_path: null, backup_path: backup, expected_target: expectedTargetState, final_hash: result.sha256, phase: "ledger_committed"});
    await safeRemoveOwn(backup);
    return {...result, receipt, destination_basename: path.basename(target)};
  } catch (error) {
    await safeRemoveOwn(temporary);
    if (published) await restorePredecessor({target, backup, expectedFinalHash: result?.sha256});
    else if (backup) await restorePredecessor({target, backup});
    throw error;
  }
}

async function recoverDestinationTransaction(privateJournal, {ledgerHasHash = async () => false} = {}) {
  if (!privateJournal?.destination_path) return {recovered: false};
  const {target,backup,temporary}=await validateRecoveryJournal(privateJournal);
  const targetState = await captureTargetState(target).catch(() => ({kind: "absent"}));
  const ledgerCommitted = privateJournal.final_hash ? await ledgerHasHash(privateJournal.final_hash) : false;
  if (ledgerCommitted && targetState.kind === "file" && targetState.sha256 === privateJournal.final_hash) {
    await safeRemoveOwn(temporary);
    await safeRemoveOwn(backup);
    return {recovered: true, outcome: "committed"};
  }
  await safeRemoveOwn(temporary);
  await restorePredecessor({target, backup, expectedFinalHash: privateJournal.final_hash || null});
  return {recovered: true, outcome: "predecessor"};
}

module.exports = {
  captureTargetState, sameTargetState, writeDestinationArchive, recoverDestinationTransaction, restorePredecessor,validateRecoveryJournal
};
