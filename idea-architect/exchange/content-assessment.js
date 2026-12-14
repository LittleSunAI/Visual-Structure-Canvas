"use strict";

const REQUIRED_BLOCKS = Object.freeze({
  understanding: ["problem_intent", "user_scope", "context_constraints", "open_questions_or_none"],
  ideas: ["core_proposal", "main_scenario", "alternatives_considered", "decisions_rationale", "boundaries_risks"],
  final: ["canonical_definition", "user_value", "main_scenario", "principles_decisions", "boundaries_non_goals", "unresolved_or_none"]
});

const MARKER = /<!--\s*canvas:block:([a-z0-9_]+)\s*-->/giu;
const EMPTY_PATTERN = /^(?:todo\s*:?.*|tbd|n\/?a|нет|none|пока не заполнено\.?|not analyzed yet\.?)$/iu;
const HEADING_PATTERNS=Object.freeze({problem_intent:/problem|intent|проблем|намер/iu,user_scope:/user|scope|пользоват|област/iu,context_constraints:/context|constraint|контекст|огранич/iu,open_questions_or_none:/open|question|открыт|вопрос/iu,core_proposal:/proposal|core|суть|предлож/iu,main_scenario:/scenario|сценар/iu,alternatives_considered:/alternative|альтернат/iu,decisions_rationale:/decision|rationale|решен|причин/iu,boundaries_risks:/boundar|risk|границ|риск/iu,canonical_definition:/definition|определен/iu,user_value:/value|ценност/iu,principles_decisions:/principle|decision|принцип|решен/iu,boundaries_non_goals:/boundar|non.?goal|границ|не.?\u0446ел/iu,unresolved_or_none:/unresolved|нерешен/iu});

function normalizeMeaningful(value) {
  return String(value || "")
    .replace(/<!--[^]*?-->/g, " ")
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/^\s*[-*+]\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("ru");
}

function markerBlocks(markdown) {
  const text = String(markdown || "").replace(/\r\n?/g, "\n");
  const matches = [...text.matchAll(MARKER)];
  const blocks = new Map();
  const duplicates = new Set();
  for (let index = 0; index < matches.length; index += 1) {
    const id = matches[index][1];
    const start = matches[index].index + matches[index][0].length;
    const end = matches[index + 1]?.index ?? text.length;
    if (blocks.has(id)) duplicates.add(id);
    else blocks.set(id, text.slice(start, end));
  }
  return {blocks, duplicates, marker_count: matches.length};
}
function headingFallbacks(markdown,requiredIds){const text=String(markdown||"").replace(/\r\n?/g,"\n"),headings=[...text.matchAll(/^(#{1,6})\s+(.+)$/gmu)],result=new Map();for(let index=0;index<headings.length;index+=1){const title=headings[index][2].trim(),start=headings[index].index+headings[index][0].length,end=headings[index+1]?.index??text.length,id=requiredIds.find(value=>!result.has(value)&&HEADING_PATTERNS[value]?.test(title));if(id)result.set(id,{heading:title,content:text.slice(start,end)});}return result;}

function contentQuality(normalized,foundationNormalized=""){
  const tokens=String(normalized||"").match(/[\p{L}\p{N}]{2,}/gu)||[],unique=new Set(tokens);
  const lowDiversity=tokens.length>=8&&(unique.size<4||unique.size/tokens.length<.25);
  const min=Math.min(normalized.length,foundationNormalized.length),max=Math.max(normalized.length,foundationNormalized.length),foundationRepetition=Boolean(min>=24&&max&&min/max>=.8&&(normalized.includes(foundationNormalized)||foundationNormalized.includes(normalized)));
  return {low_diversity:lowDiversity,foundation_repetition:foundationRepetition,acceptable:!lowDiversity&&!foundationRepetition};
}

function blockEvidence(markdown, requiredIds,{foundationNormalized=""}={}) {
  const parsed = markerBlocks(markdown);
  const fallbacks=headingFallbacks(markdown,requiredIds);
  const evidence = {};
  const normalizedSeen = new Map();
  let highConfidence = true;
  let hasAnyContent = false;
  for (const id of requiredIds) {
    const raw = parsed.blocks.get(id),fallback=!raw?fallbacks.get(id):null;
    const normalized = normalizeMeaningful(raw);
    const fallbackNormalized=normalizeMeaningful(fallback?.content);
    const quality=contentQuality(normalized,foundationNormalized);
    const meaningfulNone = id.endsWith("_or_none") && normalized.length >= 30 && !EMPTY_PATTERN.test(normalized)&&quality.acceptable;
    const templateLike = !normalized || EMPTY_PATTERN.test(normalized) || /\btodo\b/iu.test(normalized) || normalized.length < 24;
    const duplicateOf = normalized && normalizedSeen.has(normalized) ? normalizedSeen.get(normalized) : null;
    if (normalized) normalizedSeen.set(normalized, id);
    const confirmed = Boolean(raw) && !parsed.duplicates.has(id) && !templateLike && !duplicateOf&&quality.acceptable && (!id.endsWith("_or_none") || meaningfulNone);
    evidence[id] = {
      marker_present: Boolean(raw),
      duplicate_marker: parsed.duplicates.has(id),
      normalized_sha256_anchor: normalized ? require("crypto").createHash("sha256").update(normalized).digest("hex") : null,
      fallback_heading_path:fallback?.heading||null,
      fallback_sha256_anchor:fallbackNormalized?require("crypto").createHash("sha256").update(fallbackNormalized).digest("hex"):null,
      meaningful_none: meaningfulNone,
      duplicate_of: duplicateOf,
      low_diversity:quality.low_diversity,
      foundation_repetition:quality.foundation_repetition,
      confirmed
    };
    hasAnyContent ||= Boolean((normalized && !templateLike)||(fallbackNormalized&&fallbackNormalized.length>=24&&!EMPTY_PATTERN.test(fallbackNormalized)));
    highConfidence &&= confirmed;
  }
  const missingMarkers = requiredIds.filter(id => !parsed.blocks.has(id));
  return {
    confidence: highConfidence ? "high" : hasAnyContent ? "borderline" : "incomplete",
    marker_count: parsed.marker_count,
    missing_markers: missingMarkers,
    evidence
  };
}

function assessImportedContent({understanding = "", ideas = "", finalIdea = "",foundation=""} = {}) {
  const foundationNormalized=normalizeMeaningful(foundation);
  const phase1Understanding = blockEvidence(understanding, REQUIRED_BLOCKS.understanding,{foundationNormalized});
  const phase1Ideas = blockEvidence(ideas, REQUIRED_BLOCKS.ideas,{foundationNormalized});
  const phase1High = phase1Understanding.confidence === "high" && phase1Ideas.confidence === "high";
  const phase1Any = [phase1Understanding.confidence, phase1Ideas.confidence].some(value => value !== "incomplete");
  const final = blockEvidence(finalIdea, REQUIRED_BLOCKS.final,{foundationNormalized});
  const finalHasCandidate = final.confidence !== "incomplete";
  const developmentStatus = phase1High ? "CONFIRMED" : phase1Any ? "BORDERLINE" : "INCOMPLETE";
  const canonicalStatus = final.confidence === "high" ? "CONFIRMED" : finalHasCandidate ? "BORDERLINE" : "INCOMPLETE";
  const ideaStatus = canonicalStatus === "CONFIRMED" || developmentStatus === "CONFIRMED" ? "IDEA_CONFIRMED"
    : canonicalStatus === "BORDERLINE" || developmentStatus === "BORDERLINE" ? "IDEA_BORDERLINE"
      : "IDEA_INCOMPLETE";
  const highestCandidateStage = ideaStatus === "IDEA_INCOMPLETE" ? "FOUNDATION" : "IDEA";
  const requiresContentReview = ideaStatus === "IDEA_BORDERLINE";
  return {
    schema_version: 1,
    verification_source: "IMPORT_VALIDATION",
    highest_candidate_stage: highestCandidateStage,
    foundation: "FOUNDATION_CONFIRMED",
    idea: ideaStatus,
    source_sections: {development: developmentStatus, canonical: canonicalStatus},
    requires_content_review: requiresContentReview,
    evidence: {
      understanding: phase1Understanding,
      ideas: phase1Ideas,
      canonical: finalHasCandidate ? final : null
    }
  };
}

module.exports = {REQUIRED_BLOCKS, markerBlocks, headingFallbacks, normalizeMeaningful,contentQuality, blockEvidence, assessImportedContent};
