"use strict";

const fs = require("fs/promises");
const path = require("path");
const {IDEA_STAGE} = require("./constants");
const {sha256} = require("./atomic-store");
const {BROWSER_USAGE_INSTRUCTIONS} = require("../codex/browser-mcp");
const stageInstructions=require("./stage-instruction-parts");

const STAGE_PROMPTS = Object.freeze({
  [IDEA_STAGE.IDEA]: "phase-1.system.md",
  [IDEA_STAGE.TECHNICAL]: "phase-2.system.md"
});

const AUTONOMY_PROMPTS = Object.freeze({
  USER_LEADS: "runtime-autonomy-user-leads.system.md",
  COLLABORATIVE: "runtime-autonomy-collaborative.system.md",
  AI_LEADS: "runtime-autonomy-ai-leads.system.md",
  AUTONOMOUS: "runtime-autonomy-autonomous.system.md"
});

const EVENT_PROMPTS = Object.freeze({
  IDEA_READINESS: "phase-1-readiness.system.md",
  TECHNICAL_READINESS: "phase-2-readiness.system.md"
});

const TRANSITION_PROMPTS = Object.freeze({
  IDEA_TO_TECHNICAL: "phase-idea-to-technical.transition.system.md"
});

class IdeaArchitectPromptLibrary {
  constructor({root = path.join(__dirname, "prompts")} = {}) { this.root = path.resolve(root); this.cache = new Map(); }
  async read(name) {
    if (!this.cache.has(name)) this.cache.set(name, await fs.readFile(path.join(this.root, name), "utf8"));
    return this.cache.get(name);
  }
  async manifest() {
    const manifest = JSON.parse(await this.read("manifest.json"));
    const files = [];
    for (const name of manifest.files || []) { const content = await this.read(name); files.push({name, sha256: sha256(content)}); }
    return {...manifest, files};
  }
  async staticInstructions({stage, autonomyMode, instructionSet=null}) {
    const workingStage = [IDEA_STAGE.IDEA, IDEA_STAGE.TECHNICAL].includes(stage);
    const autonomyPrompt = AUTONOMY_PROMPTS[autonomyMode];
    if (workingStage && !autonomyPrompt) throw new Error(`Unknown Idea Architect autonomy mode: ${autonomyMode}`);
    const part=instructionSet?stageInstructions.resolve(instructionSet):null;
    const read=file=>part?stageInstructions.resolveFile(part,file):this.read(file);
    const blocks = [
      await read(STAGE_PROMPTS[stage]),
      stage === IDEA_STAGE.IDEA ? await read("notes-policy.system.md") : "",
      workingStage ? await read("runtime-autonomy-common.system.md") : "",
      workingStage ? await read(autonomyPrompt) : "",
      workingStage
        ? part?part('currentMode').replace('{{mode}}',()=>autonomyMode):`Текущий autonomy_mode: ${autonomyMode}.`
        : part?part('controlMode'):"Это контрольная стадия: autonomy_mode к ней не применяется.",
      workingStage ? part?part('browser'):BROWSER_USAGE_INSTRUCTIONS : ""
    ];
    return blocks.map(value => String(value || "").trim()).filter(Boolean).join("\n\n---\n\n");
  }
  async turnContext({readiness = false, event = null, context = "",instructionSet=null} = {}) {
    const eventPrompt = event ? EVENT_PROMPTS[event] : null;
    const part=instructionSet?stageInstructions.resolve(instructionSet):null;
    const read=file=>part?stageInstructions.resolveFile(part,file):this.read(file);
    const blocks = [readiness ? await read("working-stage-readiness.system.md") : "", eventPrompt ? await read(eventPrompt) : "", context];
    return blocks.map(value => String(value || "").trim()).filter(Boolean).join("\n\n---\n\n");
  }
  async transition(name,instructionSet=null) {
    const prompt = TRANSITION_PROMPTS[name];
    if (!prompt) throw new Error(`Unknown Idea Architect transition prompt: ${name}`);
    return instructionSet?stageInstructions.resolveFile(stageInstructions.resolve(instructionSet),prompt):this.read(prompt);
  }
  async transitionAudit(instructionSet=null) { return instructionSet?stageInstructions.resolve(instructionSet)('transitionAudit'):this.read("transition-readiness.system.md"); }
  async foundationStart({autonomyMode, context = "",instructionSet=null} = {}) {
    const blocks = [
      await this.staticInstructions({stage:IDEA_STAGE.IDEA, autonomyMode,instructionSet}),
      instructionSet?stageInstructions.resolve(instructionSet)('foundation'):await this.read("foundation-start.system.md"),
      context
    ];
    return blocks.map(value => String(value || "").trim()).filter(Boolean).join("\n\n---\n\n");
  }
  async assemble({stage, autonomyMode, readiness = false, context = "",instructionSet=null}) {
    const blocks = [
      await this.staticInstructions({stage, autonomyMode,instructionSet}),
      await this.turnContext({readiness, context,instructionSet})
    ];
    return blocks.map(value => String(value || "").trim()).filter(Boolean).join("\n\n---\n\n");
  }
}

module.exports = {IdeaArchitectPromptLibrary, STAGE_PROMPTS, AUTONOMY_PROMPTS, EVENT_PROMPTS, TRANSITION_PROMPTS};
