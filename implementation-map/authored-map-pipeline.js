"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const {canonicalDigest} = require("./canonical");
const {createSnapshotWorkspace, verifySnapshotWorkspace} = require("./snapshot-workspace");
const {runAuthoring} = require("./authoring-runner");
const authoringInstructions=require('./authoring-instructions');
const {parseMatchAnswer, assignCapsuleIdentity} = require("./identity-matcher");
const {redactSourceText} = require("./source-policy");
const {RESOURCE_CONTEXT_FILE} = require("./resource-context");

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function recordedThreads(runState) {
  const threads = {...(runState.authoringJournal?.threads || {})};
  const matcher = runState.matcherClarificationReply || runState.matcherRepairReply || runState.matcherReply;
  if (matcher?.threadId) threads["identity-matcher"] = matcher.threadId;
  return threads;
}

/** Complete one content pass; UI admission and durable turn recovery live above this boundary. */
async function runAuthoredMapPipeline({projectId, projectRoot, repository, snapshotService,
  workspaceParent, transportFactory, settings, command, selectedIds = [], sessionId,
  commandId, signal, onProgress = async () => {}, runState = {}, part = authoringInstructions.resolve(null)} = {}) {
  if (typeof projectId !== "string" || !path.isAbsolute(projectRoot || "") ||
      !repository?.publishAuthoredImplementationMap || !snapshotService?.capture ||
      !path.isAbsolute(workspaceParent || "") || typeof transportFactory !== "function" ||
      !["full-update", "add-missing", "rebuild", "selected-update"].includes(command) ||
      !/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId || "") ||
      typeof commandId !== "string" || !Array.isArray(selectedIds))
    throw new TypeError("Invalid authored map run.");
  if (signal?.aborted) fail("CANCELLED");
  const render=(key,values)=>authoringInstructions.render(part,key,values);
  // Unfinished runs retain the old receipt contract. Only fresh runs opt into
  // the complete fingerprint; their subsequent checkpoints keep that choice.
  if (runState.publicationFingerprintVersion === undefined)
    runState.publicationFingerprintVersion = runState.snapshotRoot || runState.authoringJournal ? 1 : 2;
  if (runState.sourceContextVersion === undefined)
    runState.sourceContextVersion = runState.snapshotRoot || runState.authoringJournal ? 1 : 2;
  const published = await repository.loadIndex();
  if (published.spaces?.implementation?.lastCommittedSessionId === sessionId) {
    const verification = await repository.readImplementationVerification(published);
    if (verification?.sessionId !== sessionId) fail("RECOVERY_REQUIRED");
    let receipt;
    if (typeof repository.receiptPath === "function" && typeof repository.readReceipt === "function") {
      const stored = await fs.readFile(repository.receiptPath(commandId), "utf8").then(JSON.parse);
      if (stored.commandId !== commandId || stored.operation !== "publish_authored_implementation_map")
        fail("RECOVERY_REQUIRED");
      receipt = await repository.readReceipt(commandId, stored.fingerprint);
      if (!receipt) fail("RECOVERY_REQUIRED");
    } else receipt = {revision: published.project.revision,
      implementationSemanticRevision: published.spaces.implementation.semanticRevision,
      implementationDigest: published.spaces.implementation.certificate?.implementationDigest};
    return {recovered: true, receipt, threads: recordedThreads(runState), command, selectedIds};
  }
  const sessionKey = runState.sessionKey && /^[a-f0-9]{64}$/u.test(runState.sessionKey)
    ? Buffer.from(runState.sessionKey, "hex") : crypto.randomBytes(32);
  runState.sessionKey = sessionKey.toString("hex");
  const resourceGuard = () => { if (signal?.aborted) fail("CANCELLED"); };
  const snapshotOptions = {projectRoot, sessionKey,
    includeResources: runState.sourceContextVersion === 2, resourceGuard};
  const prior = await snapshotService.captureImplementation(repository, {expectedProjectId: projectId});
  const snapshot = await snapshotService.capture({...snapshotOptions, priorTargets: prior.capsules.length});
  if (snapshot.diagnostics.some(item => item.severity === "blocking")) fail("SNAPSHOT_INCOMPLETE");
  if (!snapshot.readInputs.length) fail("NO_SOURCE");
  if (runState.codeFingerprint && runState.codeFingerprint !== snapshot.fingerprint ||
      runState.priorDigest && runState.priorDigest !== prior.semanticDigest) fail("SNAPSHOT_STALE");
  const verifySource = () => snapshotService.verify(snapshot,
    {...snapshotOptions, priorTargets: prior.capsules.length});
  const certificate = published.spaces?.implementation?.certificate;
  const canAcknowledgeUnchanged = command === "full-update" &&
    !runState.snapshotRoot && !runState.authoringJournal &&
    published.spaces?.implementation?.lastCommittedSessionId?.startsWith("ims_") &&
    published.spaces.implementation.groupIds.length === 0 &&
    certificate?.status === "CURRENT" &&
    certificate.codeFingerprint === snapshot.fingerprint &&
    certificate.implementationDigest === prior.semanticDigest &&
    certificate.modelCapabilityDigest === canonicalDigest(settings.profiles) &&
    certificate.commandSettingsDigest === canonicalDigest({command, selectedIds, settings});
  if (canAcknowledgeUnchanged) {
    try {
      const fresh = await snapshotService.captureImplementation(repository,
        {expectedProjectId: projectId});
      if (fresh.semanticDigest !== prior.semanticDigest) fail("SNAPSHOT_STALE");
      const index = await repository.loadIndex();
      const links = new Set(index.spaces.implementation.connectionIds);
      const connections = index.connections.filter(item => links.has(item.id))
        .map(item => ({from: item.from.id, to: item.to.id, label: item.label}));
      if (connections.length !== links.size) fail("SNAPSHOT_STALE");
      const capsules = prior.capsules.map(item => {
        const body = prior.bodies.get(item.capsuleId);
        return {id: item.capsuleId, mechanismId: item.mechanismId,
          title: body.content.title, scope: body.content.title,
          markdown: prior.markdown.get(item.capsuleId)};
      });
      const receipt = await repository.publishAuthoredImplementationMap({
        commandId, baseRevision: index.project.revision,
        authorization: {mode: "workspaceWrite"}}, {
        sessionId, capsules, connections, codeFingerprint: snapshot.fingerprint,
        modelCapabilityDigest: canonicalDigest(settings.profiles),
        commandSettingsDigest: canonicalDigest({command, selectedIds, settings}),
        publicationScope: "all", publicationStatus: "CURRENT",
        expectedSemanticDigest: prior.semanticDigest, expectedProjectId: projectId,
        publicationFingerprintVersion: runState.publicationFingerprintVersion, signal, beforePublish: verifySource
      });
      return {noOp: true, receipt, command, selectedIds,
        codeFingerprint: snapshot.fingerprint, threads: {}};
    } finally { snapshot.redactedTexts.clear(); }
  }
  if (runState.snapshotRoot && (path.relative(workspaceParent, runState.snapshotRoot).startsWith("..") ||
      path.isAbsolute(path.relative(workspaceParent, runState.snapshotRoot)))) fail("SNAPSHOT_STALE");
  if (runState.snapshotRoot) await verifySnapshotWorkspace({snapshot,
    root: runState.snapshotRoot, resourceGuard,
    priorPaths: prior.capsules.map(item => `.vsc-prior-map/${Buffer.from(item.capsuleId).toString("base64url")}.md`)});
  const snapshotRoot = runState.snapshotRoot || await createSnapshotWorkspace({snapshot,
    parentRoot: workspaceParent, verifySource, resourceGuard});
  const contextInstruction = runState.sourceContextVersion === 2 ?
    render('resourceContext',{path:path.join(snapshotRoot,RESOURCE_CONTEXT_FILE)}) : "";
  runState.snapshotRoot = snapshotRoot;
  runState.codeFingerprint = snapshot.fingerprint;
  runState.priorDigest = prior.semanticDigest;
  await onProgress({stage: "snapshot-ready", runState});
  let completed = false;
  try {
    const priorDir = path.join(snapshotRoot, ".vsc-prior-map");
    if (prior.capsules.length) {
      await fs.mkdir(priorDir, {recursive: true});
      for (const item of prior.capsules) {
        const previous = prior.markdown.get(item.capsuleId);
        if (typeof previous !== "string") fail("SNAPSHOT_INCOMPLETE");
        const redactedPrevious = redactSourceText(previous, sessionKey).text;
        const previousPath = path.join(priorDir,
          `${Buffer.from(item.capsuleId).toString("base64url")}.md`);
        const existing = await fs.readFile(previousPath, "utf8").catch(error =>
          error?.code === "ENOENT" ? null : Promise.reject(error));
        if (existing !== null && existing !== redactedPrevious) fail("SNAPSHOT_STALE");
        if (existing === null) await fs.writeFile(previousPath, redactedPrevious, {flag: "wx", mode: 0o444});
      }
    }
    const transport = transportFactory(snapshotRoot, sessionId);
    if (!transport?.invoke) fail("MODEL_CAPABILITY");
    const oldCapsules = prior.capsules.map((item, index) => {
      const body = prior.bodies.get(item.capsuleId);
      return {id: item.capsuleId, mechanismId: item.mechanismId,
        title: body.content.title, alias: `s${index + 1}`,
        documentPath: path.join(priorDir,
          `${Buffer.from(item.capsuleId).toString("base64url")}.md`)};
    });
    let selection;
    const resolveTargets = async outline => {
      let match = {same: [], removed: [], unresolved: []};
      if (oldCapsules.length) {
        const priorContext={root:snapshotRoot,outline:JSON.stringify(outline),oldCapsules:JSON.stringify(oldCapsules)};
        const prompt = [render('matcher',priorContext),contextInstruction].filter(Boolean).join('\n\n');
        let reply = runState.matcherReply;
        if (!reply && runState.matcherPending && runState.matcherPending.dispatchState !== "queued") {
          try { reply = await transport.recoverPending?.(runState.matcherPending); }
          catch (error) {
            if (error?.code !== "TURN_INTERRUPTED" || !runState.matcherPending.threadId) throw error;
            reply = await transport.invoke({role: "identity-matcher",
              text: part('matcherResume'),
              profile: settings.profiles.matcher,
              threadId: runState.matcherPending.threadId, signal,
              onDispatching: async () => {
                runState.matcherPending.turnId = null;
                await onProgress({stage: "matching", runState});
              },
              onStarted: async ({turnId}) => {
                runState.matcherPending.turnId = turnId;
                await onProgress({stage: "matching", runState});
              }});
          }
          if (!reply) fail("RECOVERY_REQUIRED");
        }
        if (!reply) {
          runState.matcherPending = {dispatchState: "queued", threadId: null, turnId: null};
          await onProgress({stage: "matching", runState});
          reply = await transport.invoke({role: "identity-matcher", text: prompt,
            profile: settings.profiles.matcher, signal,
            onDispatching: async () => {
              if (runState.matcherPending.dispatchState === "dispatching") return;
              runState.matcherPending.dispatchState = "dispatching";
              await onProgress({stage: "matching", runState});
            },
            onThreadSelected: async id => {
              runState.matcherPending.dispatchState = "dispatching";
              runState.matcherPending.threadId = id;
              await onProgress({stage: "matching", runState});
            },
            onStarted: async ({turnId}) => {
              runState.matcherPending.dispatchState = "dispatching";
              runState.matcherPending.turnId = turnId;
              await onProgress({stage: "matching", runState});
            }});
        }
        runState.matcherReply = reply;
        runState.matcherPending = null;
        await onProgress({stage: "matching-ready", runState});
        for (;;) {
          try {
            match = parseMatchAnswer(reply.text, {oldCapsules, outline});
            break;
          } catch (error) {
            if (!["INVALID_MODEL_OUTPUT", "INCOMPLETE_MATCH"].includes(error?.code) ||
                (runState.matcherRepairCount || 0) >= 1) throw error;
            const repairText = render('matcherRepair',{aliases:JSON.stringify(oldCapsules.map(item=>item.alias)),
              newKeys:JSON.stringify(outline.capsules.map(item=>item.key))});
            let corrected;
            if (runState.matcherRepairPending && runState.matcherRepairPending.dispatchState !== "queued") {
              try { corrected = await transport.recoverPending?.(runState.matcherRepairPending); }
              catch (recoveryError) {
                if (recoveryError?.code !== "TURN_INTERRUPTED" ||
                    !runState.matcherRepairPending.threadId) throw recoveryError;
                corrected = await transport.invoke({role: "identity-matcher", text: repairText,
                  profile: settings.profiles.matcher, threadId: runState.matcherRepairPending.threadId,
                  signal, onDispatching: async () => {
                    runState.matcherRepairPending.turnId = null;
                    await onProgress({stage: "matching-repair", runState});
                  }, onStarted: async ({turnId}) => {
                    runState.matcherRepairPending.turnId = turnId;
                    await onProgress({stage: "matching-repair", runState});
                  }});
              }
            } else {
              runState.matcherRepairPending = {dispatchState: "queued", threadId: reply.threadId, turnId: null};
              await onProgress({stage: "matching-repair", runState});
              corrected = await transport.invoke({role: "identity-matcher", text: repairText,
                profile: settings.profiles.matcher, threadId: reply.threadId, signal,
                onDispatching: async () => {
                  if (runState.matcherRepairPending.dispatchState === "dispatching") return;
                  runState.matcherRepairPending.dispatchState = "dispatching";
                  await onProgress({stage: "matching-repair", runState});
                },
                onStarted: async ({turnId}) => {
                  runState.matcherRepairPending.dispatchState = "dispatching";
                  runState.matcherRepairPending.turnId = turnId;
                  await onProgress({stage: "matching-repair", runState});
                }});
            }
            if (!corrected) fail("RECOVERY_REQUIRED");
            reply = corrected;
            runState.matcherReply = reply;
            runState.matcherRepairCount = 1;
            runState.matcherRepairPending = null;
            await onProgress({stage: "matching-ready", runState});
          }
        }
        if (match.unresolved.length) {
          const clarificationText = render('matcherClarify',{...priorContext,unresolved:JSON.stringify(match.unresolved)});
          let clarified = runState.matcherClarificationReply;
          if (!clarified && runState.matcherClarificationPending && runState.matcherClarificationPending.dispatchState !== "queued") {
            try { clarified = await transport.recoverPending?.(runState.matcherClarificationPending); }
            catch (error) {
              if (error?.code !== "TURN_INTERRUPTED" ||
                  !runState.matcherClarificationPending.threadId) throw error;
              clarified = await transport.invoke({role: "identity-matcher", text: clarificationText,
                profile: settings.profiles.matcher,
                threadId: runState.matcherClarificationPending.threadId, signal,
                onDispatching: async () => {
                  runState.matcherClarificationPending.turnId = null;
                  await onProgress({stage: "matching-clarification", runState});
                },
                onStarted: async ({turnId}) => {
                  runState.matcherClarificationPending.turnId = turnId;
                  await onProgress({stage: "matching-clarification", runState});
                }});
            }
          }
          if (!clarified) {
            runState.matcherClarificationPending = {dispatchState: "queued", threadId: reply.threadId, turnId: null};
            await onProgress({stage: "matching-clarification", runState});
            clarified = await transport.invoke({role: "identity-matcher", text: clarificationText,
              profile: settings.profiles.matcher, threadId: reply.threadId, signal,
              onDispatching: async () => {
                if (runState.matcherClarificationPending.dispatchState === "dispatching") return;
                runState.matcherClarificationPending.dispatchState = "dispatching";
                await onProgress({stage: "matching-clarification", runState});
              },
              onStarted: async ({turnId}) => {
                runState.matcherClarificationPending.dispatchState = "dispatching";
                runState.matcherClarificationPending.turnId = turnId;
                await onProgress({stage: "matching-clarification", runState});
              }});
          }
          if (!clarified) fail("RECOVERY_REQUIRED");
          runState.matcherClarificationReply = clarified;
          runState.matcherClarificationPending = null;
          await onProgress({stage: "matching-ready", runState});
          match = parseMatchAnswer(clarified.text, {oldCapsules, outline});
          reply = clarified;
        }
        await onProgress({stage: "matching-ready", match, turnId: reply.turnId});
      }
      selection = assignCapsuleIdentity({sessionId, oldCapsules, outline, match,
        command, selectedIds});
      const existing = new Map(oldCapsules.map(item => [item.id, item]));
      return selection.targets.map(item => ({key: item.key,
        previousMarkdown: item.old ? prior.markdown.get(item.id) : null,
        previousDocumentPath: item.old ? existing.get(item.id).documentPath : null,
        rebuild: command === "rebuild"}));
    };
    const authored = await runAuthoring({sourceRoot: snapshotRoot, settings, contextInstruction, part,
      allowAuthorCommentary: runState.sourceContextVersion === 2,
      transport, resolveTargets, onProgress: value => onProgress({...value, runState}),
      signal, journal: runState.authoringJournal || (runState.authoringJournal = {threads: {}, calls: {}})});
    if (signal?.aborted) fail("CANCELLED");
    const fresh = await snapshotService.captureImplementation(repository,
      {expectedProjectId: projectId});
    if (fresh.semanticDigest !== prior.semanticDigest) fail("SNAPSHOT_STALE");
    const selectedByKey = new Map(selection.targets.map(item => [item.key, item]));
    const capsules = authored.documents.map(item => {
      const selected = selectedByKey.get(item.key);
      if (!selected) fail("TARGET_SELECTION_FAILED");
      return {id: selected.id,
        mechanismId: selected.old?.mechanismId || `imm_${selected.id}`,
        title: item.title, scope: item.scope, markdown: item.markdown};
    });
    const scope = command === "selected-update" ? "selected" :
      command === "add-missing" ? "missing" : "all";
    const identityByKey = new Map(selection.all.map(item => [item.key, item.id]));
    const connections = scope === "selected" ? [] : authored.outline.relations.map(link => ({
      from: identityByKey.get(link.from), to: identityByKey.get(link.to), label: link.label
    })).filter(link => scope === "all" ||
      capsules.some(item => item.id === link.from || item.id === link.to));
    const index = await repository.loadIndex();
    if (signal?.aborted) fail("CANCELLED");
    const receipt = await repository.publishAuthoredImplementationMap({
      commandId, baseRevision: index.project.revision,
      authorization: {mode: "workspaceWrite"}}, {
      sessionId, capsules, connections,
      expectedSemanticDigest: prior.semanticDigest, expectedProjectId: projectId,
      publicationFingerprintVersion: runState.publicationFingerprintVersion, signal, beforePublish: verifySource,
      removedCapsuleIds: scope === "all" ? selection.removed.map(item => item.id) : [],
      codeFingerprint: snapshot.fingerprint,
      modelCapabilityDigest: canonicalDigest(settings.profiles),
      commandSettingsDigest: canonicalDigest({command, selectedIds, settings}),
      publicationScope: scope,
      publicationStatus: scope === "missing" ? "MISSING_CHECKED_NOT_FULLY_VERIFIED" :
        scope === "selected" ? "CURRENT_WITH_ATTENTION" : "CURRENT"
    });
    completed = true;
    return {receipt, outline: authored.outline, command, selectedIds,
      codeFingerprint: snapshot.fingerprint, threads: {...recordedThreads(runState), ...authored.threads}};
  } finally {
    snapshot.redactedTexts.clear();
    if (completed) {
      try { await fs.rm(snapshotRoot, {recursive: true, force: true, maxRetries: 3, retryDelay: 100}); }
      catch (error) {
        // The Codex App Server can still hold this snapshot as a thread cwd on
        // Windows after its final turn. Publication is already committed;
        // cleanup is retried by the next job-state read or application start.
        // Once publication succeeds, cleanup must not change its outcome.
      }
    }
  }
}

module.exports = {runAuthoredMapPipeline};
