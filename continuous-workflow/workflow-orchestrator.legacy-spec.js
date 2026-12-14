const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const {WorkflowStore} = require("./workflow-store");
const {WorkflowPlan} = require("./workflow-plan");
const {WorkflowOrchestrator, routeFor, layersFor, targetValuesForStep} = require("./workflow-orchestrator");
const {ManagedAccessGrantService} = require("./managed-access-grant-service");
const {createFlow,begin:beginLightweightFlow}=require("./lightweight-execution");

test("step verification dispatch uses its independent model profile",()=>{
  const task={settingsBaseline:{routes:{analysisPlan:{modelId:"analysis"},execution:{modelId:"execution"},verification:{modelId:"final"}},stepCheckProfile:{modelId:"step",reasoningEffort:"high"}}};
  assert.equal(routeFor(task,"PC-07","step-verification").modelId,"step");
  assert.equal(routeFor(task,"PC-22","final-verification").modelId,"final");
  assert.equal(routeFor({...task,settingsBaseline:{...task.settingsBaseline,stepCheckProfile:null}},"PC-07","step-verification").modelId,"execution");
});

function planMarkdown(targets = ["src/a.js", "src/b.js"]) {
  const steps = targets.map((target, index) => `## Шаг ${index + 1}. Изменить ${target}\n<!-- sm-step-id: step-${index + 1} -->\nОснования: task-basis.md\nНаблюдаемый результат: Поведение ${index + 1} работает и наблюдаемо проверяется.\nФактическая база: ${target}.\nКонтракт изменения: Изменить реализацию и тесты указанного поведения.\nЗависимости: ${index ? `step-${index}` : "нет"}\nTargets: ${target}\nГраница готовности: Узкие тесты и интеграция проходят.\nПроверки и evidence: node --test и адресное чтение результата.\n${"Инварианты, совместимость, ошибки, миграция и rollback проверяются по применимости. ".repeat(5)}`).join("\n\n");
  return `# План\n\n## Основания и цель\nДостичь результата без изменения посторонней работы.\n\n## Матрица покрытия\nR-1 -> D-1 -> step-1 -> A/B/C\n\n## Порядок и зависимости\nШаги выполняются последовательно.\n\n${steps}\n\n## Финальная проверка\nA: функции. B: ошибки и регрессии. C: системные эффекты.\n`;
}

function completed(outcome, {changed = false, defects = []} = {}) {
  return {status: "completed", phaseOutcome: outcome, summary: outcome, changed, artifacts: changed ? [{kind: "diff", ref: "actual"}] : [], requirements: [], sourcesRead: [], checks: [{kind: "test", target: "fixture", result: "passed", evidenceRefs: ["fixture"]}], defects, blocker: null,
    artifactRevisions:[],coverageMatrix:[],planValidation:{valid:true},unsupportedAssumptions:[],activation:{ready:true},reviewFocus:"fixture",defectsBefore:[],corrections:[],defectsAfter:[],coverageAfter:[],outcomes:[],changedTargets:[],scopeExpansion:null,checkpoint:{},reconcilerHints:[],layer:"A",applicability:[],coverage:[],defectsFound:defects,fixes:[],rechecks:[],limitations:[],originalBasisRevisions:{},resultMatrix:[],outcomeBefore:"absent",actionsTaken:[],outcomeAfter:"complete",idempotencyEvidence:[],namedScope:"fixture",savedResumeCheckpoint:{},changeRequestId:"fixture",previousPlanRevision:1,newPlanRevision:2,changedSections:[],validation:{valid:true},reanalyzeRecommended:false,claims:[],conflicts:[],unknowns:[],normalizationStatus:"complete",inputRevisions:{}};
}
function contract(options, id) { return options.developerInstructions.includes(`# ${id}\n`); }
function activationClaims(options) {
  const match=String(options.developerInstructions||"").match(/# ModelActivationView\.v1\n([^\n]+)\n\n# ModelOutput\.v1 boundary/u);
  if(!match)return [];
  try{return JSON.parse(match[1]).writeConstraints||[];}catch(_){return [];}
}

class FakeChatService {
  constructor(handler = null) { this.handler = handler; this.overlapHandler = null; this.calls = []; this.nextContext = 1; this.active = 0; this.maxActive = 0; }
  async sendManagedTurn(options) {
    this.calls.push(options); this.active += 1; this.maxActive = Math.max(this.maxActive, this.active);
    try {
      const threadId = options.threadId || `ctx-${this.nextContext++}`;
      if (!options.threadId) await options.onThreadSelected?.(threadId);
      await options.onStarted?.(`turn-${this.calls.length}`);
      await this.foundationWriter?.(options);
      const value = contract(options,"PC-04") ? (this.overlapHandler ? await this.overlapHandler(options,this.calls.length) : completed("mapped")) : (this.handler ? await this.handler(options, this.calls.length) : completed(options.mode === "implementation" ? "whole-implemented" : "clean"));
      const transport=value&&Object.prototype.hasOwnProperty.call(value,"structuredOutput")?value:{};
      const structured=transport.structuredOutput||value, successful=["completed","recovered","already-complete","partial","absent"].includes(structured?.status), changed=structured?.changed===true;
      const claimPaths=activationClaims(options).map(claim=>String(claim?.value||"")).filter(value=>value&&value!=="project");
      const defaultActivities=successful?[{activityType:"test",status:"completed"},...(changed?[{activityType:"file-change",paths:claimPaths,status:"completed"}]:[])]:[];
      return {threadId, turnId: `turn-${this.calls.length}`, modelId: options.modelId, reasoningEffort: options.reasoningEffort, usage: {inputTokens: 100, outputTokens: 20, totalTokens: 120},activities:transport.activities||defaultActivities,codeStats:transport.codeStats||{},...transport,structuredOutput:structured};
    } finally { this.active -= 1; }
  }
  async interruptManagedTurn() { return true; }
}

async function fixture(handler = null) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "orchestrator-v2-"));
  const projectRoot = path.join(root, "product"); await fs.mkdir(projectRoot, {recursive: true});
  const store = new WorkflowStore({dataRoot: path.join(root, "data")}); await store.ensureProject(projectRoot);
  const plan = new WorkflowPlan(), chatService = new FakeChatService(handler);
  chatService.foundationWriter = async options => {
    if (!contract(options, "PC-02")) return;
    const current = await store.getTask(projectRoot, options.taskId);
    const required = current.task.sourceSet.members.some(source => !source.removedAt && source.role === "required" && !source.unresolvedReason);
    if (!required) await fs.writeFile(current.paths.taskBasis, "# Основание задачи\n\nТочная постановка доступна в task-input.jsonl.\n", "utf8");
  };
  const orchestrator = new WorkflowOrchestrator({store, plan, chatService});
  return {root, projectRoot, store, plan, chatService, orchestrator};
}

async function stepsTask(f, targets, settings = {}) {
  const created = await f.store.createTask(f.projectRoot, {originalMessageId: `m-${Date.now()}-${Math.random()}`, instruction: "Выполнить план", settings: {preset: "custom", workLevel: "work", implementationMode: "steps", stepVerificationLevel: "quick", verificationLevel: "work", ...settings}});
  await f.plan.write(created.paths.plan, planMarkdown(targets));
  const parsed=await f.plan.steps(created.paths.plan);
  await f.store.updateState(f.projectRoot, created.task.taskId, state => ({...state, phase: "implementation", planRevision: 1, planSteps:parsed.map((step,index)=>({stepId:step.id,number:index+1,title:step.title,status:index===0?"active":"pending"})),cursor: {stepId: parsed[0]?.id||null, verificationLayer: null}}));
  return created.task;
}

test("workflow route helpers keep their canonical behavior", () => {
  assert.deepEqual(layersFor("full"), ["A", "B", "C"]);
  assert.deepEqual(targetValuesForStep({title: "Шаг 1. `left.txt` содержит результат", text: "без служебной строки"}), ["left.txt"]);
  assert.deepEqual(targetValuesForStep({title: "Шаг 2. Изменить src/store/index.js", text: "Targets: explicit.js"}), ["explicit.js"]);
  assert.deepEqual(targetValuesForStep({title: "Шаг 3", text: "Targets: `result.txt` в product root"}), ["result.txt"]);
});

test("missing required source stops before the model without retry", async t => {
  const f = await fixture(); t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const source = path.join(f.projectRoot, "required.txt");
  await fs.writeFile(source, "live", "utf8");
  const created = await f.store.createTask(f.projectRoot, {originalMessageId: "m-missing", instruction: "Выполнить", sourcePaths: [source]});
  await f.store.updateState(f.projectRoot, created.task.taskId, state => ({...state, phase: "implementation"}));
  await fs.rm(source);
  await f.orchestrator.dispatch(f.projectRoot, created.task.taskId);
  const current = await f.store.getTask(f.projectRoot, created.task.taskId);
  assert.equal(current.state.phase, "needs-attention");
  assert.equal(current.state.error.class, "missing-source");
  assert.equal(current.state.error.retryable, false);
  assert.equal(f.chatService.calls.length, 0);
});

test("verified implementation package is checked again after every worker turn",async t=>{
  const f=await fixture(async()=>completed("done"));t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const canonical=path.join(f.projectRoot,"TECHNICAL_DESIGN.md");await fs.writeFile(canonical,"verified","utf8");
  const contentHash=`sha256:${require("node:crypto").createHash("sha256").update("verified").digest("hex")}`;
  const created=await f.store.createTask(f.projectRoot,{originalMessageId:"m-package-postflight",instruction:"Выполнить",sourcePaths:[canonical],implementationHandoff:{packageId:"impl-postflight",canonicalDocument:"TECHNICAL_DESIGN.md",documents:[{relativePath:"TECHNICAL_DESIGN.md",sourcePath:canonical,contentHash}]}});
  await f.store.updateState(f.projectRoot,created.task.taskId,state=>({...state,phase:"implementation"}));
  f.chatService.sendManagedTurn=async options=>{f.chatService.calls.push(options);await fs.writeFile(canonical,"changed","utf8");return {structuredOutput:completed("done"),threadId:"worker",turnId:"turn"};};
  await f.orchestrator.dispatch(f.projectRoot,created.task.taskId);
  const current=await f.store.getTask(f.projectRoot,created.task.taskId);
  assert.equal(current.state.phase,"needs-attention");assert.equal(current.state.error.class,"missing-source");assert.equal(f.chatService.calls.length,1);
});

test("a mutating phase with read-only access pauses before any model turn", async t => {
  const f=await fixture();t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const created=await f.store.createTask(f.projectRoot,{originalMessageId:"m-read-only",instruction:"Изменить код",settings:{preset:"custom",workLevel:"simple",implementationMode:"whole",verificationLevel:"none"}});
  await f.store.updateTask(f.projectRoot,created.task.taskId,{accessMode:"readOnly"},created.task.revision);
  await f.store.updateState(f.projectRoot,created.task.taskId,state=>({...state,phase:"implementation"}));
  await f.orchestrator.dispatch(f.projectRoot,created.task.taskId);
  const current=await f.store.getTask(f.projectRoot,created.task.taskId);
  assert.equal(current.state.phase,"needs-attention");
  assert.equal(current.state.error.class,"access");
  assert.equal(f.chatService.calls.length,0);
});

test("continue preflights access before changing phase and migrates a legacy session grant without losing the checkpoint",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"orchestrator-access-legacy-")),projectRoot=path.join(root,"product");await fs.mkdir(projectRoot,{recursive:true});
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const access=new ManagedAccessGrantService({filePath:path.join(root,"protected","grants.json")}),store=new WorkflowStore({dataRoot:path.join(root,"data"),managedAccessService:access});await store.ensureProject(projectRoot);
  const created=await store.createTask(projectRoot,{originalMessageId:"legacy-access",instruction:"Продолжить"});
  const fullSettings={...created.task.settingsBaseline,accessMode:"fullAccess"};
  await store.updateTask(projectRoot,created.task.taskId,{accessMode:"fullAccess",accessGrantRef:{kind:"session",providerSessionGeneration:"old"},settingsBaseline:fullSettings},created.task.revision);
  await store.updateState(projectRoot,created.task.taskId,state=>({...state,phase:"needs-attention",resumePhase:"implementation",cursor:{stepId:"step-5",verificationLayer:null},recovery:{required:true,reason:"application-shutdown"}}));
  const orchestrator=new WorkflowOrchestrator({store,plan:new WorkflowPlan(),chatService:new FakeChatService(),managedAccessService:access});orchestrator.dispatch=()=>Promise.resolve();
  await orchestrator.continue(projectRoot,created.task.taskId);
  const current=await store.getTask(projectRoot,created.task.taskId);
  assert.equal(current.task.accessMode,"workspaceWrite");assert.equal(current.task.accessGrantRef.kind,"managed-project");
  assert.equal(current.state.phase,"implementation");assert.equal(current.state.cursor.stepId,"step-5");assert.equal(current.state.recovery.reason,"application-shutdown");
});

test("every lifecycle start rejects a revoked durable full grant before the task becomes active",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"orchestrator-access-revoked-")),projectRoot=path.join(root,"product");await fs.mkdir(projectRoot,{recursive:true});
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const access=new ManagedAccessGrantService({filePath:path.join(root,"protected","grants.json")}),store=new WorkflowStore({dataRoot:path.join(root,"data"),managedAccessService:access});await store.ensureProject(projectRoot);
  await store.setSettings(projectRoot,{accessMode:"fullAccess",confirmFullAccess:true});
  const created=await store.createTask(projectRoot,{originalMessageId:"revoked-access",instruction:"Начать"});
  await access.setProjectAccess({projectId:created.task.projectId,projectRoot,accessMode:"workspaceWrite"});
  const orchestrator=new WorkflowOrchestrator({store,plan:new WorkflowPlan(),chatService:new FakeChatService(),managedAccessService:access});
  await assert.rejects(()=>orchestrator.startLifecycle(projectRoot,created.task.taskId),error=>error.code==="MANAGED_FULL_ACCESS_REVOKED");
  const current=await store.getTask(projectRoot,created.task.taskId);
  assert.equal(current.state.phase,"discussion");assert.equal(current.task.accessMode,"fullAccess");
});

test("a final checker cannot accept PASS after the candidate root changes during its turn", async t => {
  let f;
  f=await fixture(async options=>{
    if(contract(options,"PC-06")){
      await fs.writeFile(path.join(f.projectRoot,"result.js"),"implemented\n","utf8");
      return completed("whole-implemented",{changed:true});
    }
    if(options.text.includes("PERFORMANCE checker"))await fs.writeFile(path.join(f.projectRoot,"late-change.js"),"changed during checker\n","utf8");
    return completed("clean");
  });
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await f.orchestrator.start(f.projectRoot,{originalMessageId:"m-final-root-race",instruction:"Выполнить direct order",startImmediately:false,settings:{preset:"custom",workLevel:"simple",implementationMode:"whole",finalChecks:["spec","functional","safety","performance"]}});
  await f.orchestrator.commitTransfer(f.projectRoot,task.taskId,{route:"DIRECT",directOrder:{result:"Готовый результат",constraints:["Сохранить совместимость"],prescribedChecks:["node --test"],completionCriterion:"Все проверки проходят"}});
  await f.orchestrator.startLifecycle(f.projectRoot,task.taskId);
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);

  const current=await f.store.getTask(f.projectRoot,task.taskId),ledger=await f.store.readExecutionLedger(f.projectRoot,task.taskId);
  const candidate=ledger.candidateSnapshots.at(-1),pipeline=ledger.finalPipelines.at(-1);
  const specAssignment=ledger.assignments.find(item=>item.package?.purposeCode==="PC-21")?.package;
  assert.equal(await fs.readFile(path.join(f.projectRoot,"late-change.js"),"utf8"),"changed during checker\n");
  assert.equal(current.state.phase,"needs-attention");
  assert.equal(current.state.recoveryState,"SAFE_HOLD");
  assert.equal(current.state.recovery.reason,"candidate-root-changed-after-final-check");
  assert.equal(pipeline.status,"STALE");
  assert.notEqual(current.state.canonicalStage,"COMPLETE");
  assert.equal(specAssignment.inputBindings.baselineRevision,String(candidate.parentBaselineRevision));
  assert.equal(specAssignment.inputBindings.candidateRevision,String(candidate.candidateRevision));
  assert.ok(f.chatService.calls.filter(call=>call.text.includes("checker against the exact CandidateSnapshot")).every(call=>call.accessMode==="readOnly"));
});

test("full analysis uses three independent hidden contexts before implementation", async t => {
  let f;
  f = await fixture(async options => {
    if (contract(options, "PC-02")) await fs.writeFile((await f.store.getCurrentTask(f.projectRoot)).paths.plan, planMarkdown(["src/a.js"]));
    if (contract(options, "PC-02")) return completed("ready");
    if (contract(options, "PC-03A") || contract(options, "PC-03B")) return completed("clean");
    if (contract(options, "PC-06")) return completed("whole-implemented", {changed: true});
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const task = await f.orchestrator.start(f.projectRoot, {originalMessageId: "m-1", instruction: "Внедрить", settings: {preset: "deep", implementationMode: "whole", verificationLevel: "none"}});
  await f.orchestrator.dispatch(f.projectRoot, task.taskId);
  const detail = await f.store.getTask(f.projectRoot, task.taskId),state=detail.state;
  assert.equal(state.phase, "completed");
  assert.deepEqual(f.chatService.calls.slice(0, 3).map(call => call.threadId), [null, null, null]);
  assert.ok(f.chatService.calls.slice(0, 3).every(call => call.hiddenContext));
  assert.ok(f.chatService.calls.slice(0, 3).every(call => call.workingDirectory === path.dirname(detail.paths.plan)));
  assert.ok(f.chatService.calls.slice(0, 3).every(call => call.accessMode === "workflowArtifactWrite"));
  assert.ok(f.chatService.calls.slice(0, 3).every(call => call.statusOnly === false && call.outputSchema?.properties?.schema?.enum?.includes("ModelOutput.v1")));
  assert.ok(f.chatService.calls.slice(0, 3).every(call => call.workflowPlanPath === detail.paths.plan));
  assert.ok(f.chatService.calls.slice(0, 3).every(call => !call.developerInstructions.includes('"transcript"')));
  assert.ok(f.chatService.calls.slice(0, 3).every(call => call.developerInstructions.includes("task-input.jsonl")));
  assert.match(f.chatService.calls[0].text, /publish_workflow_plan/u);
  assert.match(f.chatService.calls[0].text, /task-input\.jsonl/u);
  assert.match(f.chatService.calls[0].text, /перечитай .*plan\.md и ответь complete/u);
  assert.match(f.chatService.calls[0].developerInstructions, /product-read-only; publish_workflow_plan writes exact PartPackage\.plan\.path/u);
  assert.ok(f.chatService.calls.every(call => !call.developerInstructions.includes('"completedParts"')));
});

test("transient read-only analysis failure retries the same phase without recovery or user pause", async t => {
  let f, failed=false;
  f = await fixture(async options => {
    if (contract(options, "PC-02")) {
      await fs.writeFile((await f.store.getCurrentTask(f.projectRoot)).paths.plan, planMarkdown(["src/a.js"]));
      return completed("ready");
    }
    if (contract(options, "PC-03A") && !failed) {
      failed=true;
      throw Object.assign(new Error("temporary analysis transport timeout"), {code:"ETIMEDOUT"});
    }
    if (contract(options, "PC-03A") || contract(options, "PC-03B")) return completed("clean");
    if (contract(options, "PC-06")) return completed("whole-implemented", {changed:true});
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await f.orchestrator.start(f.projectRoot,{originalMessageId:"m-analysis-timeout",instruction:"Внедрить",settings:{preset:"custom",implementationMode:"whole",verificationLevel:"none"}});

  await f.orchestrator.dispatch(f.projectRoot,task.taskId);

  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed");
  assert.equal(current.state.recovery.required,false);
  assert.equal(f.chatService.calls.filter(call=>contract(call,"PC-03A")).length,2);
  assert.equal(f.chatService.calls.some(call=>contract(call,"PC-14")),false);
});

test("an incomplete analysis artifact is corrected automatically without a user pause", async t => {
  let f, planAttempts = 0;
  f = await fixture(async options => {
    if (contract(options, "PC-02")) {
      planAttempts += 1;
      if (planAttempts === 2) return {status:"blocked",note:"blocked"};
      if (planAttempts === 3) await fs.writeFile((await f.store.getCurrentTask(f.projectRoot)).paths.plan, planMarkdown(["src/a.js"]), "utf8");
      return completed("ready");
    }
    if (contract(options, "PC-03A") || contract(options, "PC-03B")) return completed("clean");
    if (contract(options, "PC-06")) return completed("whole-implemented", {changed: true});
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task = await f.orchestrator.start(f.projectRoot, {originalMessageId: "m-artifact-retry", instruction: "Внедрить", settings: {preset: "deep", implementationMode: "whole", verificationLevel: "none"}});
  await f.orchestrator.dispatch(f.projectRoot, task.taskId);
  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "completed");
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-02")).length, 3);
  assert.match(f.chatService.calls.filter(call => contract(call, "PC-02"))[1].developerInstructions, /План не содержит смысловых шагов/u);
  assert.match(f.chatService.calls.filter(call => contract(call, "PC-02"))[2].developerInstructions, /голый status не останавливает задачу/u);
  assert.equal(current.state.evidenceRetryAttempts, 0);
  assert.equal(current.state.error, null);
});

test("continue repairs a previously accepted legacy plan transition without repeating the analysis turn", async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const created = await f.store.createTask(f.projectRoot, {originalMessageId: "m-legacy-comma-recovery", instruction: "Внедрить", settings: {preset: "deep", implementationMode: "whole", verificationLevel: "none"}});
  const foundation = await f.orchestrator.resolveFoundation(f.projectRoot, created.task.taskId);
  const legacyPlan = `# План

## Step 1. Prepare parser, contracts, and storage
<!-- sm-step-id: step-first -->
Основания: task-basis.md
Result: The plan boundary is prepared and covered by tests.
Dependencies: none
Constraints: Preserve the complete lifecycle and its phases.
Prescribed Checks: node --test
Completion Criterion: The parser, contracts, and storage tests pass.

## Step 2. Connect the independent Control Center projection
<!-- sm-step-id: step-second -->
Основания: task-basis.md
Result: The Control Center reads durable workflow state without owning execution.
Dependencies: Step 1. Prepare parser, contracts, and storage
Constraints: Keep execution independent from renderer availability.
Prescribed Checks: node --test
Completion Criterion: Projection and control tests pass.
`;
  await fs.writeFile(created.paths.plan, legacyPlan, "utf8");
  await f.store.updateState(f.projectRoot, created.task.taskId, state => ({
    ...state,
    phase: "needs-attention",
    resumePhase: "analysis",
    analysisStage: 0,
    foundation,
    completedParts: [...state.completedParts, {partId: "analysis-1", contractId: "PC-02"}],
    error: {class: "protocol", retryable: false, evidence: [{code: "INVALID_PLAN", message: "legacy title reference was split at commas"}]},
    recovery: {required: true, reason: "accepted-turn-transition-failed"},
    recoveryState: "RECONCILING"
  }));

  const beforeCalls = f.chatService.calls.length;
  const repaired = await f.orchestrator.recoverAcceptedPlanTransition(f.projectRoot, await f.store.getTask(f.projectRoot, created.task.taskId));
  const current = await f.store.getTask(f.projectRoot, created.task.taskId);

  assert.equal(repaired, true);
  assert.equal(f.chatService.calls.length, beforeCalls, "deterministic recovery does not repeat the accepted model turn");
  assert.equal(current.state.phase, "analysis");
  assert.equal(current.state.analysisStage, 1);
  assert.equal(current.state.canonicalStage, "TECH");
  assert.equal(current.state.planRevision, 1);
  assert.equal(current.state.recovery.required, false);
  assert.equal(current.state.recoveryState, "IDLE");
  assert.equal(current.state.error, null);
  assert.deepEqual(current.state.planSteps.find(step => step.stepId === "step-second").dependencies, ["step-first"]);
});

test("continue recovers an accepted analysis transition after application shutdown without PC-14", async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const created = await f.store.createTask(f.projectRoot, {originalMessageId: "m-shutdown-after-plan", instruction: "Внедрить", settings: {preset: "deep", implementationMode: "whole", verificationLevel: "none"}});
  const foundation = await f.orchestrator.resolveFoundation(f.projectRoot, created.task.taskId);
  await fs.writeFile(created.paths.plan, planMarkdown(["src/a.js"]), "utf8");
  await f.store.updateState(f.projectRoot, created.task.taskId, state => ({
    ...state,
    phase: "needs-attention",
    resumePhase: "analysis",
    analysisStage: 0,
    foundation,
    completedParts: [
      ...state.completedParts,
      {partId: "analysis-1", contractId: "PC-02"},
      {partId: "recovery-analysis", contractId: "PC-14", summary: "Фактический результат не изменён."}
    ],
    error: {class: "ambiguous-external", retryable: false, evidence: [], message: "Фактический результат не изменён."},
    recovery: {required: true, reason: "application-shutdown"},
    recoveryState: "IDLE"
  }));

  const beforeCalls = f.chatService.calls.length;
  const repaired = await f.orchestrator.recoverAcceptedPlanTransition(f.projectRoot, await f.store.getTask(f.projectRoot, created.task.taskId));
  const current = await f.store.getTask(f.projectRoot, created.task.taskId);

  assert.equal(repaired, true);
  assert.equal(f.chatService.calls.length, beforeCalls);
  assert.equal(current.state.phase, "analysis");
  assert.equal(current.state.analysisStage, 1);
  assert.equal(current.state.canonicalStage, "TECH");
  assert.equal(current.state.recovery.required, false);
  assert.equal(current.state.error, null);
});

test("continue replays an interrupted analysis turn after application shutdown instead of invoking PC-14", async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const created = await f.store.createTask(f.projectRoot, {originalMessageId: "m-shutdown-during-analysis", instruction: "Внедрить", settings: {preset: "deep", implementationMode: "whole", verificationLevel: "none"}});
  await f.store.updateState(f.projectRoot, created.task.taskId, state => ({...state, phase: "paused", resumePhase: "analysis", analysisStage: 1, recovery: {required: true, reason: "application-shutdown"}, recoveryState: "RECONCILING"}));

  const resumed = await f.orchestrator.resumeReplayableAnalysisAfterShutdown(f.projectRoot, await f.store.getTask(f.projectRoot, created.task.taskId));
  const current = await f.store.getTask(f.projectRoot, created.task.taskId);

  assert.equal(resumed, true);
  assert.equal(current.state.phase, "analysis");
  assert.equal(current.state.analysisStage, 1);
  assert.equal(current.state.canonicalStage, "TECH");
  assert.equal(current.state.recovery.required, false);
  assert.equal(current.state.recoveryState, "IDLE");
  assert.equal(f.chatService.calls.some(call => contract(call, "PC-14")), false);
});

test("repeated empty analysis replaces its hidden context and keeps running",async t=>{
  let f,attempts=0;
  f=await fixture(async options=>{
    if(contract(options,"PC-02")){
      attempts+=1;
      if(attempts<=5)return {structuredOutput:{status:"complete"},activities:[]};
      await fs.writeFile((await f.store.getCurrentTask(f.projectRoot)).paths.plan,planMarkdown(["src/a.js"]),"utf8");
      return {structuredOutput:{status:"complete"},activities:[{activityType:"read",status:"completed"},{activityType:"file-change",paths:["plan.md"],status:"completed"}]};
    }
    if(contract(options,"PC-03A")||contract(options,"PC-03B"))return completed("clean");
    if(contract(options,"PC-06"))return completed("whole-implemented",{changed:true});
    return completed("clean");
  });
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await f.orchestrator.start(f.projectRoot,{originalMessageId:"m-empty-analysis",instruction:"Внедрить",settings:{preset:"deep",implementationMode:"whole",verificationLevel:"none"}});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const current=await f.store.getTask(f.projectRoot,task.taskId),analysisCalls=f.chatService.calls.filter(call=>contract(call,"PC-02"));
  assert.equal(current.state.phase,"completed");assert.equal(attempts,6);assert.equal(current.state.evidenceContextResets,0);assert.equal(analysisCalls[4].isolateThread,true);
  assert.ok(analysisCalls.every(call=>call.reasoningEffort==="high"),"retry preserves the configured immutable part model profile");
});

test("concurrent plan writers use isolated run cwd while reading the addressed product root", async t => {
  const planPaths=new Map();
  const f = await fixture(async options => {
    if (contract(options, "PC-02")) {
      const target = options.taskId === "t-000001" ? "src/a.js" : "src/b.js";
      await fs.writeFile(planPaths.get(options.taskId), planMarkdown([target]), "utf8");
      return completed("ready");
    }
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const first = await f.store.createTask(f.projectRoot, {originalMessageId: "m-a", instruction: "A"});
  const second = await f.store.createTask(f.projectRoot, {originalMessageId: "m-b", instruction: "B"});
  planPaths.set(first.task.taskId,first.paths.plan);planPaths.set(second.task.taskId,second.paths.plan);
  await Promise.all([first, second].map(item => f.store.updateState(f.projectRoot, item.task.taskId, state => ({...state, phase: "analysis", analysisStage: 0}))));
  const currents = await Promise.all([first, second].map(item => f.store.getTask(f.projectRoot, item.task.taskId)));
  const prepared = await Promise.all(currents.map(item => f.orchestrator.prepare(f.projectRoot, item)));
  const outcomes = await Promise.all(currents.map((item, index) => f.orchestrator.runPrepared(f.projectRoot, item, prepared[index])));

  assert.ok(outcomes.every(item => item.accepted));
  const calls = f.chatService.calls.filter(call => contract(call, "PC-02"));
  assert.equal(new Set(calls.map(call => call.workingDirectory)).size, 2);
  assert.deepEqual(new Set(calls.map(call => call.workingDirectory)),new Set([path.dirname(first.paths.plan),path.dirname(second.paths.plan)]));
  assert.ok(calls.every(call => call.developerInstructions.includes(f.projectRoot.replace(/\\/gu,"\\\\"))));
  assert.match(await f.plan.read(first.paths.plan), /src\/a\.js/u);
  assert.match(await f.plan.read(second.paths.plan), /src\/b\.js/u);
  assert.equal(await f.plan.exists(path.join(f.projectRoot, "plan.md")), false);
});

test("each semantic step gets a fresh context while A and recheck stay in that step context", async t => {
  let layerAFixed = false;
  const f = await fixture(async options => {
    if (contract(options, "PC-05")) return completed("step-implemented", {changed: true});
    if (contract(options, "PC-07") && !layerAFixed) { layerAFixed = true; return {structuredOutput:{status:"fix"},activities:[{activityType:"file-change",paths:["src/a.js"],status:"completed"}]}; }
    if (contract(options, "PC-10")) return {structuredOutput:{status:"complete"},activities:[{activityType:"command",commandKind:"test",status:"completed",outcome:"success"}]};
    if (contract(options, "PC-11") || contract(options, "PC-12")) return completed("clean");
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const task = await stepsTask(f, ["src/a.js", "src/b.js"]);
  await f.orchestrator.dispatch(f.projectRoot, task.taskId);
  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "completed");
  assert.equal(current.state.planSteps.length,2);
  assert.ok(current.state.planSteps.every(step=>step.status==="completed"));
  const implementations = f.chatService.calls.filter(call => contract(call, "PC-05"));
  assert.equal(implementations.length, 2); assert.equal(implementations[0].threadId, null); assert.equal(implementations[1].threadId, null);
  const firstVerification = f.chatService.calls.find(call => contract(call, "PC-07"));
  const recheck = f.chatService.calls.find(call => contract(call, "PC-10"));
  assert.ok(firstVerification.threadId); assert.equal(recheck.threadId, firstVerification.threadId);
});

test("independent non-overlapping task parts really run in parallel", async t => {
  const f = await fixture(async options => { await new Promise(resolve => setTimeout(resolve, 60)); return contract(options, "PC-05") ? completed("step-implemented", {changed: false}) : completed("clean"); });
  t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const first = await stepsTask(f, ["src/a.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  const second = await stepsTask(f, ["src/b.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  await Promise.all([f.orchestrator.dispatch(f.projectRoot, first.taskId), f.orchestrator.dispatch(f.projectRoot, second.taskId)]);
  assert.equal(f.chatService.maxActive, 2);
  assert.equal((await f.store.getTask(f.projectRoot, first.taskId)).state.phase, "completed");
  assert.equal((await f.store.getTask(f.projectRoot, second.taskId)).state.phase, "completed");
});

test("technical capacity wait is separate from overlap and automatically resumes", async t => {
  let releaseFirst;
  let firstTaskId = null;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const f = await fixture(async options => {
    if (contract(options, "PC-05") && options.taskId === firstTaskId) await firstGate;
    return completed("step-implemented", {changed: false});
  });
  f.orchestrator.maxConcurrentTurns = 1;
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const first = await stepsTask(f, ["first.txt"], {verificationLevel: "none", stepVerificationLevel: "none"});
  firstTaskId = first.taskId;
  const second = await stepsTask(f, ["second.txt"], {verificationLevel: "none", stepVerificationLevel: "none"});
  const firstRun = f.orchestrator.dispatch(f.projectRoot, first.taskId);
  while (!f.chatService.calls.some(call => contract(call, "PC-05") && call.taskId === first.taskId)) await new Promise(resolve => setTimeout(resolve, 5));
  const secondRun = f.orchestrator.dispatch(f.projectRoot, second.taskId);
  let waiting = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    waiting = await f.store.getTask(f.projectRoot, second.taskId);
    if (waiting.state.coordination.capacityWait) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.ok(waiting.state.coordination.capacityWait);
  assert.equal(waiting.state.phase, "implementation");
  assert.deepEqual(waiting.state.coordination.waitingFor, []);
  releaseFirst();
  await Promise.all([firstRun, secondRun]);
  assert.equal((await f.store.getTask(f.projectRoot, second.taskId)).state.phase, "completed");
  assert.equal(f.chatService.maxActive, 1);
});

test("conflicting parts wait and automatically resume with post-intersection contract", async t => {
  const f = await fixture(async options => { await new Promise(resolve => setTimeout(resolve, 40)); return contract(options, "PC-15") ? completed("already-satisfied", {changed: false}) : completed("step-implemented", {changed: false}); });
  t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const first = await stepsTask(f, ["src/shared.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  const second = await stepsTask(f, ["src/shared.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  const one = f.orchestrator.dispatch(f.projectRoot, first.taskId), two = f.orchestrator.dispatch(f.projectRoot, second.taskId);
  await Promise.all([one, two]);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal((await f.store.getTask(f.projectRoot, second.taskId)).state.phase, "completed");
  const postIntersection = f.chatService.calls.find(call => contract(call, "PC-15"));
  assert.ok(postIntersection);
  assert.match(postIntersection.developerInstructions, /ownerResults/u);
  assert.match(postIntersection.developerInstructions, new RegExp(first.taskId, "u"));
});

test("fresh overlap claims are the exact claims dispatched to the worker", async t => {
  const f=await fixture(async options=>contract(options,"PC-05")?completed("step-implemented",{changed:false}):completed("clean"));
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  f.chatService.overlapHandler=async()=>({...completed("mapped"),claims:[{kind:"file",mode:"write",value:"src/a.js",semanticParents:[]},{kind:"file",mode:"write",value:"src/discovered.js",semanticParents:[]}]});
  await stepsTask(f,["src/other.js"],{verificationLevel:"none",stepVerificationLevel:"none"});
  const task=await stepsTask(f,["src/a.js"],{verificationLevel:"none",stepVerificationLevel:"none"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const implementation=f.chatService.calls.find(call=>call.taskId===task.taskId&&contract(call,"PC-05"));
  assert.match(implementation.developerInstructions,/src\/discovered\.js/u);
  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.ok(current.state.completedParts[0].promptVersions);
});

test("one expansion status makes the orchestrator remap and continue without completion fields", async t => {
  let implementationTurns=0;
  const f=await fixture(async options=>{
    if(contract(options,"PC-05")){
      implementationTurns+=1;
      if(implementationTurns===1)return {status:"remap"};
      return completed("step-implemented",{changed:false});
    }
    return completed("clean");
  });
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  f.chatService.overlapHandler=async()=>({...completed("mapped"),claims:[{kind:"file",mode:"write",value:"src/a.js",semanticParents:[]},{kind:"file",mode:"write",value:"src/new-scope.js",semanticParents:[]}]});
  const task=await stepsTask(f,["src/a.js"],{verificationLevel:"none",stepVerificationLevel:"none"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed");
  assert.equal(current.state.coordination.scopeExpansionCount,1);
  assert.equal(implementationTurns,2);
  assert.equal(current.state.completedParts.filter(part=>part.contractId==="PC-05").length,1,"remap status is a checkpoint, not a completed part");
  const secondImplementation=f.chatService.calls.filter(call=>contract(call,"PC-05"))[1];
  assert.match(secondImplementation.developerInstructions,/src\/new-scope\.js/u);
});

test("verification remap expands claims and continues without needs-attention",async t=>{
  let verificationTurns=0;
  const f=await fixture(async options=>{
    if(contract(options,"PC-05"))return {structuredOutput:{status:"complete"},activities:[{activityType:"file-change",paths:["src/a.js"],status:"completed"}]};
    if(contract(options,"PC-07")){verificationTurns+=1;if(verificationTurns===1)return {status:"remap"};return {structuredOutput:{status:"complete"},activities:[{activityType:"command",commandKind:"test",status:"completed",outcome:"success"}]};}
    return completed("clean");
  });
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  f.chatService.overlapHandler=async()=>({...completed("mapped"),claims:[{kind:"file",mode:"write",value:"src/a.js",semanticParents:[]},{kind:"file",mode:"write",value:"src/verification-scope.js",semanticParents:[]}]});
  const task=await stepsTask(f,["src/a.js"],{verificationLevel:"none",stepVerificationLevel:"quick"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed",JSON.stringify(current.state.error));assert.equal(verificationTurns,2);assert.equal(current.state.coordination.scopeExpansionCount,1);
});

test("repeated verification remap falls back to a conservative project claim and keeps running",async t=>{
  let verificationTurns=0;
  const f=await fixture(async options=>{
    if(contract(options,"PC-05"))return {structuredOutput:{status:"complete"},activities:[{activityType:"file-change",paths:["src/a.js"],status:"completed"}]};
    if(contract(options,"PC-07")){verificationTurns+=1;if(verificationTurns<=4)return {status:"remap"};return {structuredOutput:{status:"complete"},activities:[{activityType:"command",commandKind:"test",status:"completed",outcome:"success"}]};}
    return completed("clean");
  });
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  f.chatService.overlapHandler=async()=>({...completed("mapped"),claims:[{kind:"file",mode:"write",value:"src/a.js",semanticParents:[]}]});
  const task=await stepsTask(f,["src/a.js"],{verificationLevel:"none",stepVerificationLevel:"quick"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed",JSON.stringify(current.state.error));assert.equal(verificationTurns,5);assert.equal(current.state.coordination.scopeExpansionCount,4);
  assert.match(f.chatService.calls.filter(call=>contract(call,"PC-07")).at(-1).developerInstructions,/"kind":"unknown".*"value":"project"/u);
  assert.match(await fs.readFile(path.join(current.paths.events,"workflow.jsonl"),"utf8"),/workflow\.coordination\.project-fallback/u);
});

test("unknown provider failures do not retry and preserve exact resume phase", async t => {
  const f = await fixture(async () => { const error = new Error("mystery"); error.code = "PROVIDER_MYSTERY"; throw error; });
  t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const task = await stepsTask(f, ["src/a.js"], {verificationLevel: "none"});
  await f.orchestrator.dispatch(f.projectRoot, task.taskId);
  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "needs-attention"); assert.equal(current.state.resumePhase, "implementation"); assert.equal(current.state.error.class, "permanent"); assert.equal(current.state.recovery.required,true); assert.equal(f.chatService.calls.length, 1);
});

test("a second invalid protocol result clears the repair generation instead of hanging active", async t => {
  const f = await fixture(async options => {
    if (contract(options, "PC-05") || contract(options, "PC-17")) return completed("not-a-valid-outcome");
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task = await stepsTask(f, ["src/a.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  await f.orchestrator.dispatch(f.projectRoot, task.taskId);
  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "needs-attention");
  assert.equal(current.state.resumePhase, "implementation");
  assert.equal(current.state.activeTurnId, null);
  assert.equal(current.state.error.class, "invalid-task");
  assert.equal(current.state.dispatchGeneration, 2);
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-17")).length, 1);
});

test("protocol repair validates its one status against facts from the original worker turn", async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  let callNumber=0;
  f.chatService.sendManagedTurn=async options=>{
    f.chatService.calls.push(options);
    const threadId=options.threadId||`ctx-${++f.chatService.nextContext}`;
    if(!options.threadId)await options.onThreadSelected?.(threadId);
    await options.onStarted?.(`turn-repair-${++callNumber}`);
    if(contract(options,"PC-17"))return {threadId,turnId:`turn-repair-${callNumber}`,structuredOutput:{status:"complete"},modelId:options.modelId,activities:[]};
    return {threadId,turnId:`turn-repair-${callNumber}`,structuredOutput:completed("not-a-valid-outcome"),modelId:options.modelId,activities:[{activityType:"search",status:"completed"}]};
  };
  const task = await stepsTask(f, ["src/a.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  await f.orchestrator.dispatch(f.projectRoot, task.taskId);
  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "completed");
  assert.equal(current.state.completedParts.length, 1);
  assert.equal(current.state.completedParts[0].contractId, "PC-05");
  assert.ok(current.state.completedParts[0].evidence.some(item=>item.kind==="search"));
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-17")).length, 1);
});

test("implementation fix repeats the same step until complete", async t => {
  let implementationCalls=0;
  const f=await fixture(async options=>{
    if(contract(options,"PC-05")&&++implementationCalls===1)return {structuredOutput:{status:"fix"},activities:[{activityType:"search",status:"completed"}]};
    if(contract(options,"PC-05"))return {structuredOutput:{status:"complete"},activities:[{activityType:"search",status:"completed"}]};
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"none"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed");
  assert.equal(implementationCalls,2);
  assert.equal(current.state.implementationFixAttempts,0);
  assert.equal(f.chatService.calls.filter(call=>contract(call,"PC-05")).map(call=>call.threadId).join("|"),"|ctx-1");
});

test("complete without factual verification repeats the same layer instead of protocol repair", async t => {
  let finalCalls=0;
  const f=await fixture(async options=>{
    if(contract(options,"PC-05"))return {structuredOutput:{status:"complete"},activities:[{activityType:"search",status:"completed"}]};
    if(contract(options,"PC-11")&&++finalCalls===1)return {structuredOutput:{status:"complete"},activities:[]};
    if(contract(options,"PC-11"))return {structuredOutput:{status:"complete"},activities:[{activityType:"search",status:"completed"}]};
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"quick"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed");
  assert.equal(finalCalls,2);
  assert.equal(current.state.evidenceRetryAttempts,0);
  assert.equal(f.chatService.calls.filter(call=>contract(call,"PC-17")).length,0);
  assert.ok(f.chatService.calls.filter(call=>contract(call,"PC-11"))[1].text.includes("Выполни фактическую работу"));
});

test("report-only verification fix is rejected until the same layer actually changes the result and rechecks it",async t=>{
  let finalCalls=0;
  const f=await fixture(async options=>{
    if(contract(options,"PC-05"))return {structuredOutput:{status:"complete"},activities:[{activityType:"file-change",paths:["src/a.js"],status:"completed"}]};
    if(contract(options,"PC-11")&&++finalCalls===1)return {structuredOutput:{status:"fix"},activities:[{activityType:"command",commandKind:"search",status:"completed",outcome:"success"}]};
    if(contract(options,"PC-11"))return {structuredOutput:{status:"fix"},activities:[{activityType:"file-change",paths:["src/a.js"],status:"completed"}]};
    if(contract(options,"PC-10"))return {structuredOutput:{status:"complete"},activities:[{activityType:"command",commandKind:"test",status:"completed",outcome:"success"}]};
    return completed("clean");
  });
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"quick"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed");
  assert.equal(f.chatService.calls.filter(call=>contract(call,"PC-11")).length,2);
  assert.equal(f.chatService.calls.filter(call=>contract(call,"PC-10")).length,1);
  assert.ok(f.chatService.calls.filter(call=>contract(call,"PC-11"))[1].text.includes("Выполни фактическую работу"));
});

test("continue sends one short command while the package keeps the exact step", async t=>{
  const f=await fixture();
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"none"});
  await f.store.updateState(f.projectRoot,task.taskId,state=>({...state,continuationRequested:true}));
  const current=await f.store.getTask(f.projectRoot,task.taskId),prepared=await f.orchestrator.prepare(f.projectRoot,current);
  assert.equal(prepared.action,"Продолжи.");
  assert.match(prepared.partPackage.plan.activePart,/src\/a\.js/u);
  assert.equal(prepared.contextKey,"step:step-1:1");
});

test("continued plan analysis repeats the explicit scalar publication contract",async t=>{
  const f=await fixture();
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const created=await f.store.createTask(f.projectRoot,{originalMessageId:"m-plan-resume",instruction:"Построить план"});
  await f.store.updateState(f.projectRoot,created.task.taskId,state=>({...state,phase:"analysis",analysisStage:1,continuationRequested:true}));
  const current=await f.store.getTask(f.projectRoot,created.task.taskId),prepared=await f.orchestrator.prepare(f.projectRoot,current);
  assert.equal(prepared.contractId,"PC-03A");
  assert.notEqual(prepared.action,"Продолжи.");
  assert.match(prepared.action,/planJson: JSON\.stringify\(plan\)/u);
});

test("dispatcher durably joins a thin result to runtime receipts and a bounded prompt snapshot", async t=>{
  const f=await fixture(async options=>contract(options,"PC-05")?completed("step-implemented",{changed:true}):completed("clean"));
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"none"});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  const ledger=await f.store.readExecutionLedger(f.projectRoot,task.taskId);
  assert.equal(ledger.assignments.length,1);
  assert.equal(ledger.dispatchIntents[0].status,"INVOKED");
  assert.equal(ledger.attempts[0].status,"COMMITTED");
  assert.match(ledger.attempts[0].invokeKey,/^sha256:/u);
  assert.equal(ledger.promptSnapshots[0].builderTrace.mode,"BOOTSTRAP");
  assert.equal(ledger.promptSnapshots[0].telemetry.dynamicChars>0,true);
  assert.equal(ledger.promptSnapshots[0].telemetry.observedUsage.inputTokens,100);
  assert.equal(ledger.authoritativeResults[0].taskId,task.taskId);
  assert.equal(ledger.authoritativeResults[0].acceptedStatus,"DONE");
  assert.equal(ledger.authoritativeResults[0].grants.mutation.length,1);
  assert.equal(ledger.authoritativeResults[0].grants.evidence.length,1);
  assert.equal(ledger.authoritativeResults[0].receiptRefs.length,2);
  assert.ok(ledger.receipts.every(receipt=>receipt.issuer==="RUNTIME"&&receipt.attemptId===ledger.attempts[0].attemptId));
  assert.equal(Object.hasOwn(ledger.authoritativeResults[0],"changedTargets"),false);
});

test("interrupt marks recovery required without changing logical task or run", async t => {
  let release;
  const f = await fixture(async options => new Promise(resolve => { release = () => resolve(completed("step-implemented", {changed: false})); }));
  t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const task = await stepsTask(f, ["src/a.js"], {verificationLevel: "none"});
  f.orchestrator.dispatch(f.projectRoot, task.taskId).catch(() => {});
  while (typeof release !== "function") await new Promise(resolve => setTimeout(resolve, 5));
  await f.orchestrator.interrupt(f.projectRoot, task.taskId); release();
  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.task.taskId, task.taskId); assert.equal(current.task.selectedRunId, task.selectedRunId); assert.equal(current.state.phase, "paused"); assert.equal(current.state.recovery.required, true);
});

test("interrupting an explicitly read-only part resumes without unnecessary recovery", async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const created = await f.store.createTask(f.projectRoot, {originalMessageId: "read-only-interrupt", instruction: "Проанализировать"});
  await f.store.updateState(f.projectRoot, created.task.taskId, state => ({...state, phase: "analysis", activeTurnId: "turn-analysis", partSnapshot: {mutating: false}}));
  await f.orchestrator.interrupt(f.projectRoot, created.task.taskId);
  const current = await f.store.getTask(f.projectRoot, created.task.taskId);
  assert.equal(current.state.phase, "paused");
  assert.equal(current.state.resumePhase, "analysis");
  assert.deepEqual(current.state.recovery, {required: false, reason: null});
});

test("provider switch supersedes old contexts and resumes the same task from its durable phase",async t=>{
  const f=await fixture();t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const created=await f.store.createTask(f.projectRoot,{originalMessageId:"m-provider-switch",instruction:"Продолжить после смены аккаунта"});
  const flow=beginLightweightFlow(createFlow({withAnalysis:false,usePlan:false}));
  await f.store.updateState(f.projectRoot,created.task.taskId,state=>({...state,phase:"implementation",lightweightFlow:flow,workerContexts:{step:{contextId:"old-provider-thread",kind:"step",createdAt:new Date().toISOString()}}}));
  const checkpoint=await f.orchestrator.prepareForProviderSwitch(f.projectRoot);
  let current=await f.store.getTask(f.projectRoot,created.task.taskId);
  assert.deepEqual(checkpoint.taskIds,[created.task.taskId]);
  assert.equal(current.state.phase,"paused");assert.equal(current.state.resumePhase,"implementation");
  assert.equal(current.state.error.class,"provider-switch");assert.deepEqual(current.state.workerContexts,{});
  let dispatched=null;f.orchestrator.dispatch=async(root,taskId)=>{dispatched={root,taskId};};
  const resumed=await f.orchestrator.resumeAfterProviderSwitch(checkpoint);
  current=await f.store.getTask(f.projectRoot,created.task.taskId);
  assert.deepEqual(resumed,[created.task.taskId]);assert.equal(current.state.phase,"implementation");assert.equal(current.state.lightweightFlow.taskState,"running");
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(dispatched,{root:f.projectRoot,taskId:created.task.taskId});
});

test("provider switch resumes the exact quota-limited task even when it paused before checkpoint capture",async t=>{
  const f=await fixture();t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const created=await f.store.createTask(f.projectRoot,{originalMessageId:"m-provider-quota-race",instruction:"continue after quota switch"});
  const quotaError="You've hit your usage limit.";
  const flow=beginLightweightFlow(createFlow({withAnalysis:false,usePlan:false}));flow.taskState="paused";flow.current.status="paused";flow.pause={reason:quotaError,operation:JSON.parse(JSON.stringify(flow.current)),canResume:true,pausedAt:new Date().toISOString()};
  await f.store.updateState(f.projectRoot,created.task.taskId,state=>({...state,phase:"paused",resumePhase:"implementation",lightweightFlow:flow,pauseAfterCurrentTurn:true,error:null}));
  const trigger={taskId:created.task.taskId,runId:created.task.selectedRunId,errorCode:"usage_limit_exceeded",error:quotaError};
  const checkpoint=await f.orchestrator.prepareForProviderSwitch(f.projectRoot,trigger);
  assert.deepEqual(checkpoint.taskIds,[created.task.taskId]);assert.equal(checkpoint.tasks[0].triggered,true);assert.equal(checkpoint.tasks[0].operationId,flow.current.operationId);
  const switched=await f.store.getTask(f.projectRoot,created.task.taskId);assert.equal(switched.state.pauseAfterCurrentTurn,false);
  let dispatched=null;f.orchestrator.dispatch=async(root,taskId)=>{dispatched={root,taskId};};
  const resumed=await f.orchestrator.resumeAfterProviderSwitch(checkpoint),current=await f.store.getTask(f.projectRoot,created.task.taskId);
  assert.deepEqual(resumed,[created.task.taskId]);assert.equal(current.task.selectedRunId,created.task.selectedRunId);assert.equal(current.state.phase,"implementation");assert.equal(current.state.lightweightFlow.current.operationId,flow.current.operationId);assert.equal(current.state.pauseAfterCurrentTurn,false);
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(dispatched,{root:f.projectRoot,taskId:created.task.taskId});
});

test("restart preserves task identity and bases while creating a new run", async t => {
  const f = await fixture(); t.after(() => fs.rm(f.root, {recursive: true, force: true,maxRetries:5,retryDelay:25}));
  const created = await f.store.createTask(f.projectRoot, {originalMessageId: "m-1", instruction: "A"});
  const restarted = await f.orchestrator.restart(f.projectRoot, created.task.taskId, {startImmediately: false});
  assert.equal(restarted.taskId, created.task.taskId); assert.notEqual(restarted.selectedRunId, created.task.selectedRunId); assert.equal(restarted.intent.text, "A"); assert.equal(restarted.runIds.length, 2);
});

test("explicit restart abandons an old lease without claiming clean completion", async t=>{
  const f=await fixture();t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const created=await f.store.createTask(f.projectRoot,{originalMessageId:"m-restart-lease",instruction:"A"});
  const lease=await f.orchestrator.coordinator(f.projectRoot).acquire({taskId:created.task.taskId,runId:created.task.selectedRunId,partId:"step-old",claims:[{kind:"file",mode:"write",value:"src/a.js"}]});
  await f.store.updateState(f.projectRoot,created.task.taskId,state=>({...state,phase:"paused",resumePhase:"implementation",coordination:{...state.coordination,claimLeaseId:lease.lease.leaseId}}));
  await f.orchestrator.restart(f.projectRoot,created.task.taskId,{startImmediately:false});
  const map=await f.orchestrator.coordinator(f.projectRoot).map(),retired=map.leases.find(item=>item.leaseId===lease.lease.leaseId);
  assert.equal(retired.releaseReason,"explicit-restart");
  assert.equal(retired.successful,false);
});

test("named verification returns to the exact paused checkpoint without auto-continuing", async t => {
  const f = await fixture(async options => contract(options, "PC-18") ? completed("clean") : completed("clean"));
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task = await stepsTask(f, ["src/a.js", "src/b.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  const checkpoint = {stepId: "step-2", verificationLayer: null};
  await f.store.updateState(f.projectRoot, task.taskId, state => ({...state, phase: "paused", resumePhase: "implementation", cursor: checkpoint}));

  await f.orchestrator.verifyScope(f.projectRoot, task.taskId, {scope: "Проверь только сохранение checkpoint", expectedResult: "Checkpoint не сдвинут", claims: [{kind: "file", mode: "read", value: "src/a.js"}]});
  await f.orchestrator.dispatch(f.projectRoot, task.taskId);

  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "paused");
  assert.equal(current.state.resumePhase, "implementation");
  assert.deepEqual(current.state.cursor, checkpoint);
  assert.equal(current.state.namedVerification, null);
  assert.deepEqual(f.chatService.calls.filter(call => contract(call, "PC-18")).map(call => call.threadId), [null]);
  assert.equal(f.chatService.calls.some(call => contract(call, "PC-05")), false);
});

test("change-plan publishes one valid revision and preserves completed history plus resume checkpoint", async t => {
  let f;
  f = await fixture(async options => {
    if (contract(options, "PC-19")) {
      const current = await f.store.getCurrentTask(f.projectRoot);
      const markdown = await f.plan.read(current.paths.plan);
      await f.plan.write(current.paths.plan, markdown.replace("Поведение 2 работает", "Поведение 2 с журналом работает"));
      return completed("plan-updated");
    }
    return completed("clean");
  });
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task = await stepsTask(f, ["src/a.js", "src/b.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  const initial = await f.store.getTask(f.projectRoot, task.taskId);
  await fs.mkdir(initial.paths.planRevisions, {recursive: true});
  await fs.writeFile(path.join(initial.paths.planRevisions, "1.md"), await f.plan.read(initial.paths.plan), "utf8");
  const completedMarker = {partId: "step-1", contractId: "PC-05", summary: "done", changed: true, evidence: ["fixture"], completedAt: new Date().toISOString()};
  const checkpoint = {stepId: "step-2", verificationLayer: null};
  await f.store.updateState(f.projectRoot, task.taskId, state => ({...state, phase: "paused", resumePhase: "implementation", cursor: checkpoint, completedParts: [completedMarker]}));

  await f.orchestrator.changePlan(f.projectRoot, task.taskId, {request: "Добавь журналирование только во второй будущий шаг."});

  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "paused");
  assert.equal(current.state.resumePhase, "implementation");
  assert.deepEqual(current.state.cursor, checkpoint);
  assert.equal(current.state.planRevision, 2);
  assert.equal(current.state.completedParts[0].partId, "step-1");
  assert.match(await f.plan.read(current.paths.plan), /Поведение 2 с журналом/u);
  assert.ok(await f.plan.exists(path.join(current.paths.planRevisions, "1.md")));
  assert.ok(await f.plan.exists(path.join(current.paths.planRevisions, "2.md")));
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-19")).length, 1);
  assert.equal(f.chatService.calls.some(call => contract(call, "PC-05") || contract(call, "PC-02")), false);
});

test("recovery without deterministic hints stops as ambiguous and never repeats the mutation", async t => {
  const f = await fixture(async options => contract(options, "PC-14") ? {status: "recovered", note: "checked actual state", idempotencyEvidence: []} : completed("step-implemented", {changed: true}));
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  const task = await stepsTask(f, ["src/a.js"], {stepVerificationLevel: "none", verificationLevel: "none"});
  await f.store.updateState(f.projectRoot, task.taskId, state => ({...state, recovery: {required: true, reason: "interrupted"}, activePart: {partId: "step-1", kind: "step", planRevision: 1}, partSnapshot: {partId: "step-1"}}));

  await f.orchestrator.dispatch(f.projectRoot, task.taskId);

  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "needs-attention");
  assert.equal(current.state.error.class, "ambiguous-external");
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-14")).length, 1);
  assert.equal(f.chatService.calls.some(call => contract(call, "PC-05")), false);
});

test("raw recovery with a complete deterministic file hint advances without false BLOCKED", async t => {
  const f = await fixture(async options => contract(options, "PC-14") ? {
    status: "recovered",
    note: "the interrupted step is already complete",
    idempotencyEvidence: [{kind: "file", path: "result.txt", assertions: [{type: "contains", value: "done"}], digest: null, idempotencyKey: null, receipt: null, confirmed: null}]
  } : completed("step-implemented", {changed: true}));
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  await fs.writeFile(path.join(f.projectRoot, "result.txt"), "done", "utf8");
  const task = await stepsTask(f, ["result.txt"], {stepVerificationLevel: "none", verificationLevel: "none"});
  await f.store.updateState(f.projectRoot, task.taskId, state => ({...state, recovery: {required: true, reason: "interrupted"}, activePart: {partId: "step-1", kind: "step", planRevision: 1}, partSnapshot: {partId: "step-1"}}));

  await f.orchestrator.dispatch(f.projectRoot, task.taskId);

  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "completed");
  assert.equal(current.state.recovery.required, false);
  assert.equal(current.state.error, null);
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-14")).length, 1);
  assert.equal(f.chatService.calls.some(call => contract(call, "PC-05")), false, "a proven complete effect must not be repeated");
});

for (const [label, setup] of [
  ["partial", async root => fs.writeFile(path.join(root, "result.txt"), "not yet", "utf8")],
  ["absent", async () => {}]
]) test(`raw recovery with ${label} evidence safely redispatches the unfinished step`, async t => {
  const f = await fixture(async options => contract(options, "PC-14") ? {
    status: "recovered",
    note: `the interrupted step is ${label}`,
    idempotencyEvidence: [{kind: "file", path: "result.txt", assertions: [{type: "contains", value: "done"}], digest: null, idempotencyKey: null, receipt: null, confirmed: null}]
  } : completed("step-implemented", {changed: true}));
  t.after(() => fs.rm(f.root, {recursive: true, force: true, maxRetries: 5, retryDelay: 25}));
  await setup(f.projectRoot);
  const task = await stepsTask(f, ["result.txt"], {stepVerificationLevel: "none", verificationLevel: "none"});
  await f.store.updateState(f.projectRoot, task.taskId, state => ({...state, recovery: {required: true, reason: "interrupted"}, activePart: {partId: "step-1", kind: "step", planRevision: 1}, partSnapshot: {partId: "step-1"}}));

  await f.orchestrator.dispatch(f.projectRoot, task.taskId);

  const current = await f.store.getTask(f.projectRoot, task.taskId);
  assert.equal(current.state.phase, "completed");
  assert.equal(current.state.recovery.required, false);
  assert.equal(current.state.error, null);
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-14")).length, 1);
  assert.equal(f.chatService.calls.filter(call => contract(call, "PC-05")).length, 1);
});

test("settings saved before verification replace only the not-started A/B/C tail", async t => {
  const f=await fixture(async options=>contract(options,"PC-05")?completed("step-implemented",{changed:true}):completed("clean"));
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"full"});

  await f.store.updateFutureSettings(f.projectRoot,task.taskId,{...task.settingsBaseline,preset:"custom",finalChecks:["functional"],stepCheckEnabled:false});
  const policyRevision=(await f.store.getTask(f.projectRoot,task.taskId)).task.revision;
  await f.store.updateFutureSettings(f.projectRoot,task.taskId,(await f.store.getTask(f.projectRoot,task.taskId)).task.settingsBaseline);
  assert.equal((await f.store.getTask(f.projectRoot,task.taskId)).task.revision,policyRevision,"saving an unchanged future policy must not create an empty revision");
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);

  const current=await f.store.getTask(f.projectRoot,task.taskId),finalCalls=f.chatService.calls.filter(call=>["PC-11","PC-12","PC-13"].some(id=>contract(call,id)));
  assert.equal(current.state.phase,"completed");
  assert.equal(current.task.settingsBaseline.verificationLevel,"quick");
  assert.equal(current.task.settingsHistory.at(-1).scope,"future-verification");
  assert.deepEqual(finalCalls.map(call=>["PC-11","PC-12","PC-13"].find(id=>contract(call,id))),["PC-11"]);
});

test("expanding A to A/B/C before A starts adds only the future verification tail", async t => {
  const f=await fixture(async()=>completed("clean"));
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"quick"});
  await f.store.updateState(f.projectRoot,task.taskId,state=>({...state,phase:"final-verification",cursor:{stepId:"step-1",verificationLayer:"A"},planSteps:state.planSteps.map(step=>({...step,status:"completed"}))}));

  await f.orchestrator.updateFutureSettings(f.projectRoot,task.taskId,{...task.settingsBaseline,preset:"custom",finalChecks:["spec","functional","safety","performance"]});
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);

  const calls=f.chatService.calls.filter(call=>["PC-11","PC-12","PC-13"].some(id=>contract(call,id)));
  assert.deepEqual(calls.map(call=>["PC-11","PC-12","PC-13"].find(id=>contract(call,id))),["PC-11","PC-12","PC-13"]);
  assert.equal((await f.store.getTask(f.projectRoot,task.taskId)).state.phase,"completed");
});

test("turning verification off before A starts completes without any checker turn", async t => {
  const f=await fixture(async()=>completed("clean"));
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"full"});
  await f.store.updateState(f.projectRoot,task.taskId,state=>({...state,phase:"final-verification",cursor:{stepId:"step-1",verificationLayer:"A"},planSteps:state.planSteps.map(step=>({...step,status:"completed"}))}));

  await f.orchestrator.updateFutureSettings(f.projectRoot,task.taskId,{...task.settingsBaseline,preset:"custom",verificationLevel:"none",finalChecks:[]});

  assert.equal((await f.store.getTask(f.projectRoot,task.taskId)).state.phase,"completed");
  assert.equal(f.chatService.calls.length,0);
});

test("reducing A/B/C while A is running lets A finish and removes unstarted B and C", async t => {
  let enteredA,releaseA;
  const aStarted=new Promise(resolve=>{enteredA=resolve;}),aGate=new Promise(resolve=>{releaseA=resolve;});
  const f=await fixture(async options=>{if(contract(options,"PC-11")){enteredA();await aGate;return completed("clean");}return completed("clean");});
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"full"});
  await f.store.updateState(f.projectRoot,task.taskId,state=>({...state,phase:"final-verification",cursor:{stepId:"step-1",verificationLayer:"A"},planSteps:state.planSteps.map(step=>({...step,status:"completed"}))}));

  const running=f.orchestrator.dispatch(f.projectRoot,task.taskId);
  await aStarted;
  await f.orchestrator.updateFutureSettings(f.projectRoot,task.taskId,{...task.settingsBaseline,preset:"custom",finalChecks:["functional"]});
  releaseA();
  await running;

  const current=await f.store.getTask(f.projectRoot,task.taskId),finalCalls=f.chatService.calls.filter(call=>["PC-11","PC-12","PC-13"].some(id=>contract(call,id)));
  assert.equal(current.state.phase,"completed");
  assert.deepEqual(finalCalls.map(call=>["PC-11","PC-12","PC-13"].find(id=>contract(call,id))),["PC-11"]);
  assert.equal(current.state.completedParts.find(part=>part.contractId==="PC-11").settings.verificationLevel,"full","the already started part keeps its immutable snapshot");
});

test("a disabled verification layer waiting for dispatch is skipped without a model call", async t => {
  const f=await fixture(async()=>completed("clean"));
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await stepsTask(f,["src/a.js"],{stepVerificationLevel:"none",verificationLevel:"full"});
  await f.store.updateState(f.projectRoot,task.taskId,state=>({...state,phase:"final-verification",cursor:{stepId:"step-1",verificationLayer:"B"},planSteps:state.planSteps.map(step=>({...step,status:"completed"}))}));

  await f.orchestrator.updateFutureSettings(f.projectRoot,task.taskId,{...task.settingsBaseline,preset:"custom",finalChecks:["functional"]});

  const current=await f.store.getTask(f.projectRoot,task.taskId);
  assert.equal(current.state.phase,"completed");
  assert.equal(f.chatService.calls.length,0);
});

test("human-check comment uses PC-16 but only the user can close the check", async t => {
  const f=await fixture(async options=>contract(options,"PC-16")?completed("awaiting-user"):completed("step-implemented",{changed:false}));
  f.orchestrator.humanCheck=new (require("./workflow-human-check").WorkflowHumanCheck)({plan:f.plan});
  t.after(()=>fs.rm(f.root,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const task=await stepsTask(f,["human.txt"],{verificationLevel:"none",stepVerificationLevel:"none",plannerChecksEnabled:true,verificationParticipation:"user_ai"});
  const current=await f.store.getTask(f.projectRoot,task.taskId),withCheck=(await f.plan.read(current.paths.plan))+`\n### Проверка пользователем: Открыть результат\nuserCheck: true\nДействие: открыть human.txt\nОжидаемый результат: виден готовый результат\n`;
  await f.plan.write(current.paths.plan,withCheck);
  await f.orchestrator.dispatch(f.projectRoot,task.taskId);
  let paused=await f.store.getTask(f.projectRoot,task.taskId);assert.equal(paused.state.phase,"paused");assert.ok(paused.state.activeHumanCheck);
  await f.orchestrator.commentOnHumanCheck(f.projectRoot,task.taskId,"результат отображается неверно");
  paused=await f.store.getTask(f.projectRoot,task.taskId);assert.equal(paused.state.phase,"paused");assert.ok(paused.state.activeHumanCheck,"PC-16 must not close a user-owned check");assert.ok(f.chatService.calls.some(call=>contract(call,"PC-16")));
  await f.orchestrator.resolveHumanCheck(f.projectRoot,task.taskId,"passed");
  assert.equal((await f.store.getTask(f.projectRoot,task.taskId)).state.phase,"completed");
});
