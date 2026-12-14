"use strict";

const IDEA_STAGE = Object.freeze({
  FOUNDATION: "FOUNDATION",
  IDEA: "IDEA",
  TECHNICAL: "TECHNICAL"
});

const PLAN_PROFILE = Object.freeze({STANDARD:"standard", DETAILED:"detailed"});
const PLAN_STATE = Object.freeze({
  DRAFT:"DRAFT",
  MAPPING:"MAPPING",
  REVIEWING_MAP:"REVIEWING_MAP",
  WRITING_GROUPS:"WRITING_GROUPS",
  REVIEWING_WHOLE:"REVIEWING_WHOLE",
  WRITING_VERIFICATION:"WRITING_VERIFICATION",
  READY:"PLAN_READY",
  STALE:"STALE",
  BLOCKED:"BLOCKED"
});

const AUTONOMY_MODE = Object.freeze({USER_LEADS: "USER_LEADS", COLLABORATIVE: "COLLABORATIVE", AI_LEADS: "AI_LEADS", AUTONOMOUS: "AUTONOMOUS"});
const ACCESS_MODE = Object.freeze({PARTIAL: "partial", FULL_ACCESS: "fullAccess"});
const SUBJECT_TYPE = Object.freeze({CAPSULE: "CAPSULE", GROUP: "GROUP"});

const STAGE_GRAPH = Object.freeze({
  [IDEA_STAGE.FOUNDATION]: Object.freeze([IDEA_STAGE.IDEA]),
  [IDEA_STAGE.IDEA]: Object.freeze([IDEA_STAGE.TECHNICAL, "IMPLEMENTATION"]),
  [IDEA_STAGE.TECHNICAL]: Object.freeze(["PLAN_STANDARD", "PLAN_DETAILED", "IMPLEMENTATION"]),
  PLAN_STANDARD: Object.freeze(["IMPLEMENTATION"]),
  PLAN_DETAILED: Object.freeze(["IMPLEMENTATION"])
});

const DISPLAY_STAGE_ORDER = Object.freeze([IDEA_STAGE.FOUNDATION, IDEA_STAGE.IDEA, IDEA_STAGE.TECHNICAL]);

const STAGE_DEFINITIONS = Object.freeze({
  [IDEA_STAGE.FOUNDATION]: {
    scope: "foundation",
    documents: [],
    auxiliaryDocuments: [],
    primary: null
  },
  [IDEA_STAGE.IDEA]: {
    scope: "idea",
    documents: ["IDEA.md", "DECISIONS.md", "NOTES.md", "branches/**/*.md"],
    auxiliaryDocuments: ["NOTES.md"],
    primary: "IDEA.md"
  },
  [IDEA_STAGE.TECHNICAL]: {
    scope: "technical",
    documents: ["TECH_CONTEXT.md", "DECISIONS.md", "RISKS_AND_GAPS.md", "VERIFICATION.md", "components/**/*.md", "deep_analysis/**/*.md", "final/TECHNICAL_DESIGN.md"],
    primary: "final/TECHNICAL_DESIGN.md"
  }
});

const READINESS_OUTCOMES = Object.freeze(["READY_TO_TRANSITION", "NEEDS_WORK"]);

module.exports = {
  IDEA_STAGE,
  AUTONOMY_MODE,
  ACCESS_MODE,
  SUBJECT_TYPE,
  STAGE_GRAPH,
  DISPLAY_STAGE_ORDER,
  STAGE_DEFINITIONS,
  READINESS_OUTCOMES,
  PLAN_PROFILE,
  PLAN_STATE
};
