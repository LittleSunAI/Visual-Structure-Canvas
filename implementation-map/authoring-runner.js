"use strict";

const crypto = require("node:crypto");
const {parseOutline, parseChapters, parseVerdict, parseDocument, runReviewLoop} =
  require("./authoring-protocol");
const authoringInstructions=require('./authoring-instructions');

function fail(code) { const error = new Error(code); error.code = code; throw error; }
const json = value => JSON.stringify(value);

/** Model-authored content only. Identity assignment and publication remain outside this runner. */
async function runAuthoring({sourceRoot, settings, transport, resolveTargets, contextInstruction = "", allowAuthorCommentary = false,
  onProgress = async () => {}, signal, journal = {threads: {}, calls: {}}, part = authoringInstructions.resolve(null)} = {}) {
  if (typeof sourceRoot !== "string" || !sourceRoot ||
      !["quick", "deep"].includes(settings?.depth) ||
      typeof transport?.invoke !== "function" || typeof resolveTargets !== "function")
    throw new TypeError("Invalid map authoring run.");
  const threads = journal.threads || (journal.threads = {});
  const calls = journal.calls || (journal.calls = {});
  const authorNotes = new Map();
  const render=(key,values)=>authoringInstructions.render(part,key,values);
  const noteForReview = role => allowAuthorCommentary && authorNotes.get(role)
    ? render('authorNote',{note:authorNotes.get(role)}) : "";
  const profile = key => {
    const value = settings.profiles?.[key];
    if (!value) fail("MODEL_CAPABILITY");
    return value;
  };
  const send = async (role, profileKey, instruction, parser) => {
    if (contextInstruction) instruction += `\n\n${contextInstruction}`;
    let response;
    const primaryKey = crypto.createHash("sha256").update(JSON.stringify([role, profileKey, instruction])).digest("hex");
    for (let repair = 0; repair < 2; repair += 1) {
      const text = repair === 0 ? instruction : part('formatRepair');
      const selectedProfile = profile(profileKey);
      const callKey = crypto.createHash("sha256").update(JSON.stringify([primaryKey, repair, selectedProfile, text])).digest("hex");
      let recorded = calls[callKey];
      if (recorded?.invalidOutput) {
        try { parser(recorded.response.text); delete recorded.invalidOutput; }
        catch (error) { if (error?.code !== "INVALID_MODEL_OUTPUT") throw error; }
      }
      if (recorded?.status === "complete" && !recorded.invalidOutput) response = recorded.response;
      else if (recorded?.status === "pending" && recorded.dispatchState !== "queued") {
        try { response = await transport.recoverPending?.(recorded); }
        catch (error) {
          if (error?.code !== "TURN_INTERRUPTED" || !recorded.threadId) throw error;
          response = await transport.invoke({role,
            text: part('resume'),
            profile: selectedProfile, threadId: recorded.threadId, signal,
            onDispatching: async () => {
              // The former turn is terminal; it cannot stand in for a new,
              // unconfirmed dispatch if the process stops before onStarted.
              recorded.turnId = null;
              await onProgress({journal, role});
            },
            onThreadSelected: async id => {
              threads[role] = id; recorded.threadId = id;
              await onProgress({journal, role});
            }, onStarted: async ({turnId}) => {
              recorded.turnId = turnId;
              await onProgress({journal, role, turnId});
            }});
        }
        if (!response) fail("RECOVERY_REQUIRED");
        recorded.status = "complete";
        recorded.response = response;
        await onProgress({journal, role, turnId: response.turnId});
      } else {
        recorded = recorded?.dispatchState === "queued" ? recorded :
          {status: "pending", dispatchState: "queued", role, threadId: threads[role] || null, turnId: null,
          ...(recorded?.invalidOutput ? {previousResponse: recorded.response,
            priorCompletedTurns: (recorded.priorCompletedTurns || 0) + 1} : {})};
        calls[callKey] = recorded;
        await onProgress({journal, role});
        response = await transport.invoke({role, text, profile: selectedProfile,
          threadId: threads[role] || null, signal,
          onDispatching: async () => {
            if (recorded.dispatchState === "dispatching") return;
            recorded.dispatchState = "dispatching";
            await onProgress({journal, role});
          },
          onThreadSelected: async id => {
            recorded.dispatchState = "dispatching";
            threads[role] = id; recorded.threadId = id;
            await onProgress({journal, role});
          },
          onStarted: async ({turnId}) => {
            recorded.dispatchState = "dispatching";
            recorded.turnId = turnId;
            await onProgress({journal, role, turnId});
          }});
        recorded.status = "complete";
        recorded.response = response;
        await onProgress({journal, role, turnId: response.turnId});
      }
      if (threads[role] && response.threadId !== threads[role]) fail("THREAD_MISMATCH");
      threads[role] = response.threadId;
      try {
        const parsed = parser(response.text);
        authorNotes.set(role, typeof response.commentary === "string" ? response.commentary.slice(0, 8000) : "");
        return parsed;
      }
      catch (error) {
        if (error?.code !== "INVALID_MODEL_OUTPUT") throw error;
        if (repair === 1) {
          recorded.invalidOutput = true;
          await onProgress({journal, role, turnId: response.turnId});
          throw error;
        }
      }
    }
    fail("INVALID_MODEL_OUTPUT");
  };
  const root=sourceRoot;
  const depth = part(settings.depth==='deep'?'depthDeep':'depthQuick');
  const outlineInstruction = render('outline',{root,depth});
  let outline = await send("outline-author", "outlineAuthor", outlineInstruction, parseOutline);
  const checkedOutline = await runReviewLoop({initial: outline,
    limit: settings.attempts?.outline,
    review: async (draft, attempt) => send("outline-reviewer", "outlineReviewer",
      render('outlineReview',{root,draft:json(draft),depth:settings.depth,attempt}), parseVerdict),
    revise: async (draft, issues) => send("outline-author", "outlineAuthor",
      render('outlineRevise',{root,draft:json(draft),issues:json(issues)}), parseOutline),
    checkpoint: value => onProgress({stage: "outline-review", review: value})});
  outline = checkedOutline.draft;
  await onProgress({stage: "outline-ready", outline});
  const targets = await resolveTargets(outline);
  if (!Array.isArray(targets)) fail("TARGET_SELECTION_FAILED");
  await onProgress({stage:"targets-ready",completed:0,total:targets.length});
  const documents = [];
  for (const target of targets) {
    const capsule = outline.capsules.find(item => item.key === target?.key);
    if (!capsule) fail("TARGET_SELECTION_FAILED");
    const role = `capsule-author-${capsule.key}`;
    const neighbors = outline.capsules.filter(item => item.key !== capsule.key);
    const prior = target.previousMarkdown || null;
    let priorIsComplete = false;
    if (prior) {
      try { parseDocument(prior, {title: capsule.title}); priorIsComplete = true; }
      catch (error) { if (error?.code !== "INVALID_MODEL_OUTPUT") throw error; }
    }
    const priorReference = target.previousDocumentPath
      ? render('priorFile',{path:target.previousDocumentPath})
      : prior ? render('priorInline',{prior}) : part('priorAbsent');
    const scope = render('capsuleScope',{capsule:json(capsule),neighbors:json(neighbors)});
    let plan = await send(role, "chapterAuthor",
      render('chapters',{root,scope,priorReference,depth}), parseChapters);
    const reviewedPlan = await runReviewLoop({initial: plan, limit: settings.attempts?.chapters,
      review: async (draft, attempt) => send(`chapter-reviewer-${capsule.key}`, "chapterReviewer",
        render('chaptersReview',{root,scope,draft:json(draft),attempt,depth:settings.depth}), parseVerdict),
      revise: async (draft, issues) => send(role, "chapterAuthor",
        render('chaptersRevise',{root,draft:json(draft),issues:json(issues)}), parseChapters),
      checkpoint: value => onProgress({stage: "chapter-review", key: capsule.key, title: capsule.title, review: value})});
    plan = reviewedPlan.draft;
    await onProgress({stage: "chapters-ready", key: capsule.key, title: capsule.title, plan});
    const assignment=part(target.rebuild||prior&&!priorIsComplete?'documentRebuild':'documentUpdate');
    let document = await send(role, "documentAuthor",
      render('document',{root,scope,priorReference,plan:json(plan),depth,assignment}),
      text => parseDocument(text, {title: capsule.title, hasPrevious: priorIsComplete && !target.rebuild}));
    const unchanged = document === "NO_CHANGE";
    if (unchanged) document = parseDocument(prior, {title: capsule.title});
    for (const [enabledKey, roleName, profileKey, attemptKey, instruction] of [
      ["technical", "technical-auditor", "technicalAuditor", "technical", "technicalAudit"],
      ["editorial", "editorial-auditor", "editorialAuditor", "editorial", "editorialAudit"]
    ]) {
      if (settings.audits?.[enabledKey] !== true) continue;
      const reviewed = await runReviewLoop({initial: document, limit: settings.attempts?.[attemptKey],
        review: async (draft, attempt) => send(`${roleName}-${capsule.key}`, profileKey,
          render('documentReview',{root,scope,plan:json(plan),draft,authorNote:noteForReview(role),attempt,depth:settings.depth,assignment:part(instruction)}), parseVerdict),
        revise: async (draft, issues) => send(role, "documentAuthor",
          render('documentRevise',{issues:json(issues),root,plan:json(plan),draft,
            assignment:part(allowAuthorCommentary?'revisionCommentary':'revisionNoCommentary')}),
          text => parseDocument(text, {title: capsule.title})),
        checkpoint: value => onProgress({stage: `${enabledKey}-review`, key: capsule.key, review: value})});
      document = reviewed.draft;
    }
    documents.push({key: capsule.key, title: capsule.title, scope: capsule.scope,
      chapters: plan.chapters, markdown: document, unchanged: unchanged && document === parseDocument(prior, {title: capsule.title})});
    await onProgress({stage: "document-ready", key: capsule.key, title: capsule.title, document: documents.at(-1),
      completed:documents.length,total:targets.length});
  }
  return {outline, documents, threads};
}

module.exports = {runAuthoring};
