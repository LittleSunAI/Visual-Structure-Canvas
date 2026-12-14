"use strict";

const path = require("path");
const {AtomicJsonStore} = require("./atomic-json-store");
const {invariant} = require("./errors");

const WORKSPACE_SECTIONS = Object.freeze(["ideas","idea-architect","code","smart-memory","project-checks","project-workflow","experimental-testing","project-cleanup","project-logging","project-autotests","ui-design","project-content"]);
const sectionSet = new Set(WORKSPACE_SECTIONS);

function optionalString(value) { const text=String(value||"").trim();return text||null; }
function normalizeNavigation(value = {}, selectedThreadId = null) {
  const source=value&&typeof value==="object"&&!Array.isArray(value)?value:{};
  const ordinaryThreadId=optionalString(source.ordinary?.threadId||selectedThreadId);
  const idea=source.ideaArchitect&&typeof source.ideaArchitect==="object"?source.ideaArchitect:{};
  const memory=source.smartMemory&&typeof source.smartMemory==="object"?source.smartMemory:{};
  const checks=source.projectChecks&&typeof source.projectChecks==="object"?source.projectChecks:{};
  const workflow=source.projectWorkflow&&typeof source.projectWorkflow==="object"?source.projectWorkflow:{};
  const testing=source.experimentalTesting&&typeof source.experimentalTesting==="object"?source.experimentalTesting:{};
  const cleanup=source.projectCleanup&&typeof source.projectCleanup==="object"?source.projectCleanup:{};
  const logging=source.projectLogging&&typeof source.projectLogging==="object"?source.projectLogging:{};
  const autotests=source.projectAutotests&&typeof source.projectAutotests==="object"?source.projectAutotests:{};
  const design=source.uiDesign&&typeof source.uiDesign==="object"?source.uiDesign:{};
  const content=source.projectContent&&typeof source.projectContent==="object"?source.projectContent:{};
  return {
    ordinary:{threadId:ordinaryThreadId},
    ideaArchitect:{workspaceId:optionalString(idea.workspaceId),stage:optionalString(idea.stage),technicalWorkspaceId:optionalString(idea.technicalWorkspaceId)},
    smartMemory:{taskId:optionalString(memory.taskId),runId:optionalString(memory.runId),dialogContextId:optionalString(memory.dialogContextId)},
    projectChecks:{sessionId:optionalString(checks.sessionId)},
    projectWorkflow:{taskId:optionalString(workflow.taskId),channel:new Set(["advisor","thinker"]).has(workflow.channel)?workflow.channel:null},
    experimentalTesting:{taskId:optionalString(testing.taskId),groupId:optionalString(testing.groupId),view:new Set(["work","results","compare"]).has(testing.view)?testing.view:"work",settingsScope:new Set(["new","selected"]).has(testing.settingsScope)?testing.settingsScope:"new"},
    projectCleanup:{sessionId:optionalString(cleanup.sessionId)},
    projectLogging:{operationId:optionalString(logging.operationId),view:new Set(["files","functions","logs"]).has(logging.view)?logging.view:"files"},
    projectAutotests:{runId:optionalString(autotests.runId),kind:optionalString(autotests.kind),query:String(autotests.query||"")},
    projectContent:{taskId:optionalString(content.taskId),set:new Set(["found","selected","plan"]).has(content.set)?content.set:"found",grouping:new Set(["folders","usage","types"]).has(content.grouping)?content.grouping:"folders",view:new Set(["table","list","small","medium","large"]).has(content.view)?content.view:"medium",tab:new Set(["execution","info","chats"]).has(content.tab)?content.tab:"execution"},
    uiDesign:{taskId:optionalString(design.taskId),role:optionalString(design.role),mode:design.mode==="detailed"?"detailed":"compact",screenId:optionalString(design.screenId)}
  };
}

function emptySession(clock = Date.now) {
  return {
    schemaVersion: 2,
    revision: 0,
    selectedArea: "ideas",
    navigation:normalizeNavigation(),
    canvasView: {x: 0, y: 0, scale: 1},
    selection: {capsuleIds: [], groupIds: []},
    panels: {},
    draftRefs: [],
    updatedAt: new Date(clock()).toISOString()
  };
}

function normalizeSession(value, clock = Date.now) {
  const source = value && (value.schemaVersion === undefined || value.schemaVersion === 1 || value.schemaVersion === 2) ? value : emptySession(clock);
  const selectedArea=sectionSet.has(String(source.selectedArea||""))?String(source.selectedArea):"ideas";
  const navigation=normalizeNavigation(source.navigation,source.selectedThreadId);
  return {
    schemaVersion: 2,
    revision: Math.max(0, Number(source.revision) || 0),
    selectedArea,
    ...(navigation.ordinary.threadId ? {selectedThreadId:navigation.ordinary.threadId} : {}),
    navigation,
    canvasView: {
      x: Number(source.canvasView?.x) || 0,
      y: Number(source.canvasView?.y) || 0,
      scale: Math.max(0.05, Number(source.canvasView?.scale) || 1)
    },
    selection: {
      capsuleIds: Array.isArray(source.selection?.capsuleIds) ? source.selection.capsuleIds.map(String) : [],
      groupIds: Array.isArray(source.selection?.groupIds) ? source.selection.groupIds.map(String) : []
    },
    panels: source.panels && typeof source.panels === "object" ? JSON.parse(JSON.stringify(source.panels)) : {},
    draftRefs: Array.isArray(source.draftRefs) ? source.draftRefs.map(String) : [],
    updatedAt: String(source.updatedAt || new Date(clock()).toISOString())
  };
}

class ProjectUiSessionStore {
  constructor({filePathForProject, clock = Date.now} = {}) {
    invariant(typeof filePathForProject === "function", "INVALID_UI_SESSION_STORE", "ProjectUiSessionStore requires filePathForProject().");
    this.filePathForProject = filePathForProject;
    this.clock = clock;
    this.serial = new Map();
  }

  async read(projectId, runtime) {
    const store = this.#store(projectId, runtime);
    return normalizeSession(await store.read(null), this.clock);
  }

  async write(projectId, runtime, session, {expectedRevision = null} = {}) {
    const id = String(projectId);
    const previous = this.serial.get(id) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      const store = this.#store(id, runtime);
      const current = normalizeSession(await store.read(null), this.clock);
      if (expectedRevision !== null && expectedRevision !== undefined) {
        invariant(Number(expectedRevision) === current.revision, "STALE_REVISION", "Project UI session revision changed.", {expected:Number(expectedRevision), actual:current.revision});
      }
      const next = normalizeSession({...session, revision:current.revision + 1, updatedAt:new Date(this.clock()).toISOString()}, this.clock);
      await store.write(next);
      return next;
    }).finally(() => { if (this.serial.get(id) === operation) this.serial.delete(id); });
    this.serial.set(id, operation);
    return operation;
  }

  #store(projectId, runtime) {
    const filePath = path.resolve(this.filePathForProject(String(projectId), runtime));
    return new AtomicJsonStore({filePath});
  }
}

module.exports = {ProjectUiSessionStore, emptySession, normalizeSession, normalizeNavigation, WORKSPACE_SECTIONS};
