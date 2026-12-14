"use strict";

const crypto = require("node:crypto");
const {invariant} = require("../multi-project/errors");
const {safeId, clone, fingerprint, revision, object, ids, recordData, operationIdFor} = require("./contracts");

const TASK_FIELDS = new Set(["title", "settings", "requirements", "materialRequirements", "importAssignments", "selectedMaterialIds", "instructionIds", "groups"]);
const data = recordData;
const TERMINAL = new Set(["completed", "cancelled", "failed"]);
const COMMANDS = new Set(["discover", "evaluate", "prepare", "prepare-and-apply", "apply", "discuss", "import", "receive"]);

class ProjectContentService {
  constructor({store, createId = prefix => `${prefix}-${crypto.randomUUID()}`,assertCaptureRead=null,assertCaptureArtifactRead=null} = {}) {
    invariant(store && typeof store.withProject === "function", "CONTENT_STORE_REQUIRED", "A content store is required.");
    this.store = store;
    this.createId = createId;
    this.assertCaptureRead=assertCaptureRead;
    this.assertCaptureArtifactRead=assertCaptureArtifactRead;
  }

  async createTask(projectId, {taskId = this.createId("ct"), title = "", settings = {analysisTypes: []}, requirements = {}} = {},options={}) {
    safeId(taskId, "taskId");
    invariant(typeof title === "string", "CONTENT_INVALID_DATA", "Task title must be text.");
    return this.store.save(projectId, "tasks", taskId, {title, settings: object(settings, "settings"), requirements: object(requirements, "requirements"), selectedMaterialIds: [], instructionIds: [], groups: [], currentOperationRef: null,...(options.assistantCreation?{assistantCreation:object(options.assistantCreation,"assistant creation")}: {})}, 0,options);
  }

  overview(projectId, options) { return this.store.list(projectId, "tasks", options); }

  async task(projectId, taskId) {
    return this.store.withProject(projectId, async records => {
      const task = await records.read("tasks", safeId(taskId, "taskId"));
      invariant(task, "CONTENT_TASK_NOT_FOUND", "Content task does not exist.");
      const instructions = [];
      for (const id of task.instructionIds) {
        const instruction = await records.read("instructions", id);
        invariant(instruction?.taskId === taskId, "CONTENT_INSTRUCTION_MISSING", "A task instruction is missing or belongs to another task."); instructions.push(instruction);
      }
      const operation = task.currentOperationRef ? await records.read("operations", task.currentOperationRef) : null;
      invariant(!task.currentOperationRef || operation?.taskId === taskId, "CONTENT_TARGET_MISMATCH", "Task operation reference is inconsistent.");
      return {task, instructions, operation};
    });
  }

  async saveLayout(projectId, taskId, {expectedRevision, layout},options={}) {
    revision(expectedRevision);
    const value = object(layout, "layout");
    return this.store.withProject(projectId, async records => {
      invariant(await records.read("tasks", safeId(taskId)), "CONTENT_TASK_NOT_FOUND", "Layout needs its owning task.");
      const current = await records.read("layouts", taskId);
      return records.save("layouts", taskId, {...(current ? data(current) : {}), taskId, layout: value}, expectedRevision);
    },options);
  }

  async saveTask(projectId, taskId, {expectedRevision, patch},options={}) {
    revision(expectedRevision);
    const changes = object(patch, "patch");
    invariant(Object.keys(changes).every(key => TASK_FIELDS.has(key)), "CONTENT_RESERVED_FIELD", "Only task draft fields may be edited.");
    if (Object.hasOwn(changes, "title")) invariant(typeof changes.title === "string", "CONTENT_INVALID_DATA", "Title must be text.");
    for (const key of ["settings", "requirements"]) if (Object.hasOwn(changes, key)) object(changes[key], key);
    if(Object.hasOwn(changes,'materialRequirements'))require('./material-requirements').validateMaterialRequirements(changes.materialRequirements);
    for (const key of ["selectedMaterialIds", "instructionIds"]) if (Object.hasOwn(changes, key)) changes[key] = ids(changes[key], key);
    if (Object.hasOwn(changes, "groups")) invariant(Array.isArray(changes.groups), "CONTENT_INVALID_DATA", "groups must be an array.");
    return this.store.withProject(projectId, async records => {
      const task = await records.read("tasks", safeId(taskId));
      invariant(task, "CONTENT_TASK_NOT_FOUND", "Content task does not exist.");
      const next={...task,...changes};if(Object.hasOwn(changes,'importAssignments'))await require('./import-assignments').captureImportAssignments({records,store:this.store,projectId,task:next});
      return records.save("tasks", taskId, {...data(task), ...changes}, expectedRevision);
    },options);
  }

  async saveInstruction(projectId, taskId, {instructionId = this.createId("ci"), expectedRevision = 0, mode = "instruction", text, scope},options={}) {
    const target = object(scope, "scope");
    invariant(["instruction", "literal"].includes(mode) && typeof text === "string", "CONTENT_INVALID_INSTRUCTION", "An instruction or literal text is required.");
    invariant(["material", "fragment", "group", "new"].includes(target.kind), "CONTENT_INVALID_SCOPE", "Instruction scope is invalid.");
    if (["material", "fragment"].includes(target.kind)) safeId(target.materialId, "materialId");
    if (target.kind === "group") safeId(target.groupId, "groupId");
    if (target.kind === "fragment") {
      invariant(typeof target.sourceVersion === "string" && target.sourceVersion && typeof target.quote === "string",
        "CONTENT_INVALID_SCOPE", "A fragment needs its source version and quotation.");
      object(target.locator, "fragment locator");
    }
    return this.store.withProject(projectId, async records => {
      const task = await records.read("tasks", safeId(taskId));
      invariant(task, "CONTENT_TASK_NOT_FOUND", "Content task does not exist.");
      const previous = await records.read("instructions", safeId(instructionId));
      invariant(!previous || previous.taskId === taskId, "CONTENT_TARGET_MISMATCH", "Instruction belongs to a different task.");
      const next = {...(previous ? data(previous) : {}), taskId, mode, text, scope: target};
      // Lost ACK/task-link writes may replay exactly the just-saved revision.
      const replay = previous?.revision === expectedRevision + 1 && fingerprint(data(previous)) === fingerprint(next);
      const instruction = replay ? previous : await records.save("instructions", instructionId, next, expectedRevision);
      if (!task.instructionIds.includes(instructionId)) {
        await records.save("tasks", taskId, {...data(task), instructionIds: [...task.instructionIds, instructionId]}, task.revision);
      }
      return instruction;
    },options);
  }

  // Durable command capture only. Admission/start/control are added in stage 2.
  async persistCommand(projectId, taskId, {commandId, type, payload = {}, expectedTaskRevision}, trustedBinding = null, trustedRoleAssignments = null,options={}) {
    safeId(projectId, "projectId"); safeId(taskId, "taskId"); safeId(commandId, "commandId"); revision(expectedTaskRevision);
    invariant(COMMANDS.has(type), "CONTENT_INVALID_COMMAND", "Unknown content command.");
    if(type==="discuss")require("./discussion-role").discussionRole(object(payload,"payload"));
    if(type==="evaluate")require("./evaluation-request").evaluationRequest(object(payload,"payload"));
    const receiving=type==='receive'?require('./receiving-plan').captureReceivingRequest(payload):null;
    const request = {projectId, taskId, commandId, type, payload: object(payload, "payload"), expectedTaskRevision, binding: trustedBinding === null ? null : object(trustedBinding, "trusted binding")};
    const requestHash = fingerprint(request);
    const operationId = operationIdFor(projectId, taskId, commandId);
    return this.store.withProject(projectId, async records => {
      const task = await records.read("tasks", taskId);
      invariant(task, "CONTENT_TASK_NOT_FOUND", "Content task does not exist.");
      let operation = await records.read("operations", operationId);
      let input = await records.read("inputs", operationId);
      invariant(!operation || operation.requestHash === requestHash, "CONTENT_COMMAND_REUSED", "Command ID was reused with a different request.");
      invariant(!input || input.requestHash === requestHash, "CONTENT_COMMAND_REUSED", "Pending input belongs to a different request.");
      if (operation) {
        invariant(input && operation.inputHash === fingerprint(input), "CONTENT_INPUT_CORRUPT", "Stored command input is missing or changed.");
      } else {
        if (!input) {
          invariant(task.revision === expectedTaskRevision, "CONTENT_STALE_REVISION", "Task changed before command capture.");
          if (type !== "discuss") await this.#assertAvailable(records, task);
          const instructions = [];
          for (const id of type==='apply' ? [] : task.instructionIds) {
            if(["prepare","prepare-and-apply"].includes(type)&&trustedRoleAssignments?.editor)await this.assertCaptureRead?.(projectId,"instructions",id);
            const instruction = await records.read("instructions", id);
            invariant(instruction && instruction.taskId === taskId, "CONTENT_INSTRUCTION_MISSING", "A referenced instruction is missing or has another owner.");
            instructions.push(instruction);
          }
          const captureRecords={read:async(kind,id)=>{await this.assertCaptureRead?.(projectId,kind,id);return records.read(kind,id);}};
          const application=type==='apply'&&trustedBinding?await require('./application-input').captureApplicationInput(captureRecords,task,payload):null;
          if(application&&trustedBinding.applicationHash)invariant(trustedBinding.applicationHash===fingerprint(application),'CONTENT_ACCEPTED_SET_CHANGED','Accepted application changed between admitted binding and immutable capture.');
          const analysisBaseline=type==='discover'&&trustedBinding?await require('./analysis-baseline').captureAnalysisBaseline(captureRecords,trustedBinding):null;
          const evaluationSelection=type==="evaluate"?await require("./evaluation-selection").captureEvaluationSelection(captureRecords,payload,task.settings.analysisTypes):null;
          const preparation=["prepare","prepare-and-apply"].includes(type)&&trustedBinding&&trustedRoleAssignments?.editor&&trustedRoleAssignments?.["material-reviewer"]?await require("./preparation-input").capturePreparationInput(captureRecords,task,instructions,payload):null;
          if(preparation&&task.importAssignments?.length){const imports=await require('./import-assignments').captureImportAssignments({records:captureRecords,store:this.store,projectId,task,assertArtifactRead:id=>this.assertCaptureArtifactRead?.(projectId,id)});invariant(fingerprint(trustedBinding.importRefs)===fingerprint(require('./import-assignments').assignmentRefs(task.importAssignments)),'CONTENT_IMPORT_ASSIGNMENT_CHANGED','Import assignments changed between admitted binding and immutable capture.');preparation.importAssignments=imports;for(const job of preparation.jobs)job.importAssignmentIds=imports.filter(a=>require('./import-assignments').appliesToJob(a,job,task.groups)).map(a=>a.id);}
          if(preparation)require('./preparation-capability').assertPreparationInput({projectId,taskSnapshot:task,preparation});
          if(receiving)require('./receive-request').validateReceiveTargets({items:receiving.items||receiving.searches},task,instructions);
          input = await records.putImmutable("inputs", operationId, {requestHash, request, taskSnapshot: task, instructions, ...(application?{application}:{}), ...(analysisBaseline?{analysisBaseline}:{}), ...(evaluationSelection?{evaluationSelection}:{}), ...(preparation?{preparation}:{}), ...(receiving?{receiving}:{}), ...(trustedRoleAssignments ? {roleAssignments:object(trustedRoleAssignments,"trusted role assignments")} : {})});
        } else {
          if (type !== "discuss") await this.#assertAvailable(records, task);
        }
        operation = await records.save("operations", operationId, {taskId, commandId, type, requestHash, inputRef: {kind: "inputs", id: operationId}, inputHash: fingerprint(input), status: "created", handoff: null}, 0);
      }
      // Crash after operation persistence is repaired by the same command.
      // A discussion captured behind another operation stays in the common
      // queue. Only admitted start may transfer the task head after full proof.
      const queuedDiscussion = type === "discuss" && Boolean(input.taskSnapshot.currentOperationRef);
      if (!queuedDiscussion && !TERMINAL.has(operation.status) && task.currentOperationRef !== operationId) {
        await this.#assertAvailable(records, task);
        await records.save("tasks", taskId, {...data(task), currentOperationRef: operationId}, task.revision);
      }
      return clone(operation);
    },options);
  }

  async #assertAvailable(records, task) {
    if (!task.currentOperationRef) return;
    const previous = await records.read("operations", task.currentOperationRef);
    invariant(previous && TERMINAL.has(previous.status), "CONTENT_OPERATION_EXISTS", "This task already has an unfinished operation.", {operationId: task.currentOperationRef});
  }

  async publishCatalog(projectId, {expectedRevision, materials, coverage = {}, pageSize = 250}) {
    revision(expectedRevision);
    invariant(Array.isArray(materials) && Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 500,
      "CONTENT_INVALID_CATALOG", "Catalog pages contain at most 500 materials.");
    const seen = new Set();
    for (const material of materials) {
      object(material, "material"); safeId(material.materialId, "materialId");
      invariant(!seen.has(material.materialId), "CONTENT_DUPLICATE_MATERIAL", "Duplicate catalog material identity."); seen.add(material.materialId);
    }
    const checkedCoverage = object(coverage, "coverage");
    const previous = await this.store.read(projectId, "catalog", "project");
    invariant((previous?.revision || 0) === expectedRevision, "CONTENT_STALE_REVISION", "Catalog changed during analysis.");
    const pages = [];
    // Prepare immutable pages without holding a project metadata lock for the
    // entire catalog. A short final CAS publishes one consistent page list.
    for (let offset = 0; offset < materials.length; offset += pageSize) {
      const page = await this.store.save(projectId, "catalog-pages", this.createId("cp"), {materials: clone(materials.slice(offset, offset + pageSize))}, 0);
      pages.push({id: page.id, count: page.materials.length, hash: fingerprint(page)});
    }
    return this.store.withProject(projectId, async records => {
      const previous = await records.read("catalog", "project");
      invariant((previous?.revision || 0) === expectedRevision, "CONTENT_STALE_REVISION", "Catalog changed during analysis.");
      return records.save("catalog", "project", {...(previous ? data(previous) : {}), pages, total: materials.length, coverage: checkedCoverage}, expectedRevision);
    });
  }

  async catalogPage(projectId, {cursor = null, limit = 100} = {}) {
    invariant(Number.isSafeInteger(limit) && limit >= 1 && limit <= 500, "CONTENT_INVALID_CURSOR", "Catalog page limit must be between 1 and 500.");
    const head = await this.store.read(projectId, "catalog", "project");
    if (!head) { invariant(cursor === null, "CONTENT_STALE_CURSOR", "Catalog no longer exists."); return {revision: 0, materials: [], nextCursor: null, coverage: null}; }
    const position = cursor === null ? {revision: head.revision, offset: 0} : object(cursor, "cursor");
    invariant(position.revision === head.revision, "CONTENT_STALE_CURSOR", "Catalog snapshot changed; restart pagination.");
    invariant(Number.isSafeInteger(position.offset) && position.offset >= 0 && position.offset <= head.total, "CONTENT_INVALID_CURSOR", "Catalog cursor is invalid.");
    const result = [];
    let skipped = 0;
    for (const ref of head.pages) {
      if (skipped + ref.count <= position.offset) { skipped += ref.count; continue; }
      const page = await this.store.read(projectId, "catalog-pages", ref.id);
      invariant(page && page.materials.length === ref.count && fingerprint(page) === ref.hash, "CONTENT_CATALOG_CORRUPT", "Catalog page is missing or changed.");
      const start = Math.max(0, position.offset - skipped);
      result.push(...page.materials.slice(start, start + limit - result.length));
      skipped += ref.count;
      if (result.length === limit) break;
    }
    const offset = position.offset + result.length;
    return {revision: head.revision, materials: result, coverage: clone(head.coverage), nextCursor: offset < head.total ? {revision: head.revision, offset} : null};
  }
}

module.exports = {ProjectContentService};
