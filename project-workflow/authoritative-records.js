"use strict";

const LEGACY_PROJECT_RECORD_VERSION = "ProjectRecord.v1";
const PROJECT_RECORD_VERSION = "ProjectRecord.v2";
const PROJECT_TASK_RECORD_VERSION = "ProjectTaskRecord.v1";
const LEGACY_PROJECT_RUN_STATE_VERSION = "ProjectRunState.v1";
const PROJECT_RUN_STATE_VERSION = "ProjectRunState.v2";
const RUN_EVENT_VERSION = "RunEvent.v1";

const BASE_ROLE_NAMES = Object.freeze([
  "thinker", "documentChecker", "executor", "stepVerifier", "finalSpec",
  "finalFunctional", "finalUiQuality", "finalSafety", "finalPerformance",
  "supervisor", "mapBuilder"
]);
const SPECIFICATION_ROLE_NAMES = Object.freeze(["specAuthor", "specAnalyzer", "specEditor"]);
const ROLE_NAMES = Object.freeze([...BASE_ROLE_NAMES, ...SPECIFICATION_ROLE_NAMES]);
const CHECK_TYPES = Object.freeze(["SPEC", "FUNCTIONAL", "UI_QUALITY", "SAFETY", "PERFORMANCE"]);
const FINAL_CHECK_BY_ROLE=Object.freeze({finalSpec:"SPEC",finalFunctional:"FUNCTIONAL",finalUiQuality:"UI_QUALITY",finalSafety:"SAFETY",finalPerformance:"PERFORMANCE"});
const RUN_STAGES = Object.freeze([
  "DISCUSSION", "SOURCE_IDEA_CHECK", "TECH", "PLAN", "DIRECT_ORDER",
  "EXECUTION", "FINAL_CHECKS", "VERIFICATION_PLAN_CHECKS", "COMPLETE"
]);
const RUN_STATUSES = Object.freeze(["RUNNING", "WAITING", "PAUSED", "STOPPED", "NEEDS_ATTENTION", "COMPLETED"]);
const WORK_ITEM_STATES = Object.freeze(["QUEUED", "RUNNING", "CHECKING", "REVISING", "DONE", "WAITING", "CANCELLED"]);
const RUN_EVENT_TYPES = Object.freeze([
  "TASK_SNAPSHOT_COMMITTED", "RUN_CREATED", "WORK_QUEUED", "DISPATCH_STARTED",
  "RESULT_RECEIVED", "RECEIPTS_CAPTURED", "WORK_DONE", "WORK_CONTINUE", "WORK_REVISE",
  "RUN_WAITING", "BASIS_ACTIVATED", "RUN_PAUSE_REQUESTED", "RUN_INTERRUPT_REQUESTED", "RUN_RESUME_REQUESTED", "WORK_INTERRUPTED", "RUN_PAUSED", "RUN_RESUMED",
  "QUESTION_ANSWERED", "USER_ACCEPTANCE_REGISTERED", "USER_ACCEPTANCE_OPENED", "USER_ACCEPTANCE_RECORDED", "USER_ACCEPTANCE_COMMENTED",
  "RUN_STOPPED", "RUN_COMPLETED", "ADMISSION_CLOSED"
  ,"SPEC_SET_INITIALIZED", "SPEC_ARTIFACT_BOUND", "SPEC_SET_ACCEPTED", "SPEC_SET_INVALIDATED"
]);

const id = {type: "string", minLength: 1, maxLength: 200, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]*$", "x-systemOwned": true};
const text = {type: "string"};
const nonEmptyText = {type: "string", minLength: 1};
const revision = {type: "integer", minimum: 0, "x-systemOwned": true};
const positiveRevision = {type: "integer", minimum: 1, "x-systemOwned": true};
const timestamp = {type: "string", minLength: 20, format: "date-time", "x-systemOwned": true};
const reference = {type: "string", minLength: 1, maxLength: 1024, "x-systemOwned": true};
const revisionBoundDocumentReference = {
  type: "string",
  minLength: 1,
  maxLength: 1024,
  pattern: "(?:^|/)(?:revisions/[1-9][0-9]*(?:/|$)|(?:snapshots|direct)/[1-9][0-9]*\\.json$)|[?#](?:[^#]*&)?revision=[1-9][0-9]*(?:&|$)",
  "x-systemOwned": true,
  "x-revisionBound": true
};
const hash = {type: "string", pattern: "^sha256:[a-f0-9]{64}$", "x-systemOwned": true};
const stringArray = {type: "array", items: {type: "string"}};
const idArray = {type: "array", items: id, uniqueItems: true};

function objectSchema(required, properties, extra = {}) {
  return {type: "object", additionalProperties: false, required, properties, ...extra};
}

const roleProfileSchema = objectSchema(
  ["modelId", "reasoningEffort"],
  {modelId: nonEmptyText, reasoningEffort: nonEmptyText}
);

const legacyRoleProfilesSchema = objectSchema(
  BASE_ROLE_NAMES,
  Object.fromEntries([...ROLE_NAMES,"advisor"].map(name => [name, roleProfileSchema]))
);
const roleProfilesSchema = objectSchema(
  [...BASE_ROLE_NAMES,"advisor"],
  Object.fromEntries([...ROLE_NAMES,"advisor"].map(name => [name, roleProfileSchema]))
);

const specRoleInstructionsSchema=objectSchema([],Object.fromEntries(
  ["specAuthor","specAnalyzer","specEditor","specCheck","specSetCheck"].map(name=>[name,text])
));

const checkPolicySchema = objectSchema(
  ["enabledChecks", "screenshotMode", "promptSelectionRevision", "finalCheckScope", "finalCheckBehavior", "maxCheckSweeps"],
  {
    enabledChecks: {type: "array", items: {enum: CHECK_TYPES}, uniqueItems: true},
    screenshotMode: {enum: ["off", "relevant", "required"]},
    screenshotInstructions: text,
    promptSelectionRevision: positiveRevision,
    finalCheckScope: {enum: ["whole", "items"]},
    finalCheckBehavior: {enum: ["independent_audit", "check_and_fix"]},
    maxCheckSweeps: {type: "integer", minimum: 1, maximum: 10}
  }
);

const mapSettingsSchema = objectSchema(["enabled", "runAfterComplete"], {
  enabled: {type: "boolean"}, runAfterComplete: {type: "boolean"}
});

const processPolicyProperties={
  checkAfterEachStep:{type:"boolean"},
  planningMode:{enum:["none","reuseAccepted","generate"]},
  planDetail:{enum:["standard","highGuidance"]},
  executionMode:{enum:["whole","steps"]},
  finalVerificationEnabled:{type:"boolean"},
  enabledFinalChecks:{type:"array",items:{enum:CHECK_TYPES},uniqueItems:true},
  finalCheckScope:{enum:["whole","items"]},
  finalCheckBehavior:{enum:["independent_audit","check_and_fix"]},
  verificationPlanMode:{enum:["none","reuseAccepted","generate"]},
  verificationPlanExecutionMode:{enum:["whole","items"]},
  maxCheckSweeps:{type:"integer",minimum:1,maximum:10},
  screenshotMode:{enum:["off","relevant","required"]}
  ,specConsistencyEnabled:{type:"boolean"}
};
const savedCustomPolicySchema=objectSchema(
  Object.keys(processPolicyProperties).filter(name=>!["specConsistencyEnabled","checkAfterEachStep"].includes(name)),
  processPolicyProperties
);

const mapStateSchema = objectSchema(["status", "updatedAt"], {
  status: {enum: ["IDLE", "PENDING", "RUNNING", "COMPLETE", "NEEDS_ATTENTION"]},
  operationId: id,
  canvasRevision: revision,
  sourceFingerprint: nonEmptyText,
  receiptRefs: {type:"array",items:reference,uniqueItems:true},
  failureReason: text,
  failureCode: nonEmptyText,
  resumeData: objectSchema(["runId","canvasStoreKey","sourceFingerprint"],{runId:id,canvasStoreKey:nonEmptyText,sourceFingerprint:nonEmptyText}),
  updatedAt: timestamp
});

const PROJECT_RECORD_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: PROJECT_RECORD_VERSION,
  ...objectSchema(
    [
      "schemaVersion", "projectId", "projectUuid", "thinkerWorkspaceId",
      "lineageRevision", "projectSettingsRevision", "projectPlanDetailProfile",
      "usePlan", "executionMode", "stepCheckEnabled", "verificationPlanEnabled",
      "projectRoleProfiles", "projectCheckPolicy", "projectMapSettings", "createdAt", "updatedAt"
    ],
    {
      schemaVersion: {const: PROJECT_RECORD_VERSION, "x-systemOwned": true},
      projectId: id,
      projectUuid: {type: "string", format: "uuid", "x-systemOwned": true},
      thinkerWorkspaceId: id,
      bootstrapProvenanceRef: reference,
      lineageRevision: positiveRevision,
      projectSettingsRevision: positiveRevision,
      parentProjectId: id,
      parentBaselineRevision: revision,
      projectAutonomyMode: {enum: ["USER_LEADS", "COLLABORATIVE", "AI_LEADS", "AUTONOMOUS"]},
      projectAutonomyModeRevision: positiveRevision,
      projectPlanDetailProfile: {enum: ["standard", "high_guidance"]},
      usePlan: {type: "boolean"},
      executionMode: {enum: ["whole", "steps"]},
      stepCheckEnabled: {type: "boolean"},
      verificationPlanEnabled: {type: "boolean"},
      projectRoleProfiles: roleProfilesSchema,
      projectCheckPolicy: checkPolicySchema,
      projectMapSettings: mapSettingsSchema,
      projectMapState: mapStateSchema,
      workflowExecutionContext:objectSchema(['revision','projectId','taskId','runId','firstConfirmedTurn'],{
        revision:positiveRevision,projectId:id,taskId:id,runId:id,
        firstConfirmedTurn:objectSchema(['workItemId','attemptNo','threadId','turnId'],{workItemId:id,attemptNo:positiveRevision,threadId:id,turnId:id})
      }),
      workflowProfile:{enum:["fast","balanced","deep","custom"]},
      planningMode:processPolicyProperties.planningMode,
      planDetail:processPolicyProperties.planDetail,
      checkAfterEachStep:{type:"boolean"},
      localStepCheck:{type:"boolean"},
      finalVerificationEnabled:{type:"boolean"},
      enabledFinalChecks:processPolicyProperties.enabledFinalChecks,
      finalCheckScope:processPolicyProperties.finalCheckScope,
      finalCheckBehavior:processPolicyProperties.finalCheckBehavior,
      verificationPlanMode:processPolicyProperties.verificationPlanMode,
      verificationPlanExecutionMode:processPolicyProperties.verificationPlanExecutionMode,
      maxCheckSweeps:processPolicyProperties.maxCheckSweeps,
      screenshotMode:processPolicyProperties.screenshotMode,
      screenshotInstructions:text,
      verificationParticipation:{enum:["ai","userAndAi"]},
      preparationInstructions:text,
      executionInstructions:text,
      verificationInstructions:text,
      helperAgents:{enum:["forbidden","allowed"]},
      accessMode:{enum:["projectWrite","fullComputer"]},
      applyProjectRules:{type:"boolean"},
      specConsistencyEnabled:{type:"boolean"},
      specRoleInstructions:specRoleInstructionsSchema,
      savedCustomPolicy:savedCustomPolicySchema,
      createdAt: timestamp,
      updatedAt: timestamp
    }
  )
};

// v1 remains readable verbatim. New records are written as v2; keeping the
// legacy schema under its original discriminator prevents an in-place version
// rename from making persisted projects unreadable.
const LEGACY_PROJECT_RECORD_SCHEMA = {
  ...PROJECT_RECORD_SCHEMA,
  title: LEGACY_PROJECT_RECORD_VERSION,
  properties: {
    ...PROJECT_RECORD_SCHEMA.properties,
    schemaVersion: {const: LEGACY_PROJECT_RECORD_VERSION, "x-systemOwned": true},
    projectRoleProfiles:legacyRoleProfilesSchema
  }
};

const PROJECT_TASK_RECORD_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: PROJECT_TASK_RECORD_VERSION,
  ...objectSchema(
    [
      "schemaVersion", "taskId", "projectId", "title", "intent",
      "currentTaskGeneration", "transferRevision", "dialogContextId", "runIds",
      "recordStatus", "waitingOrder", "accessMode", "createdAt", "updatedAt"
    ],
    {
      schemaVersion: {const: PROJECT_TASK_RECORD_VERSION, "x-systemOwned": true},
      taskId: id,
      projectId: id,
      title: nonEmptyText,
      intent: nonEmptyText,
      currentTaskGeneration: positiveRevision,
      currentTaskDraftRef: reference,
      latestTaskSnapshotRef: reference,
      transferRevision: revision,
      lifecycleRevision: revision,
      lifecycleCommand: objectSchema(["commandId", "type", "requestHash", "lifecycleRevision"], {
        commandId: id,
        type: {enum: ["ARCHIVE_TASK", "DELETE_TASK", "RESTORE_TASK"]},
        requestHash: {type: "string", pattern: "^[a-f0-9]{64}$"},
        lifecycleRevision: revision
      }),
      deletion: objectSchema(["commandId", "priorStatus", "requestedAt"], {
        commandId: id,
        priorStatus: {enum: ["ACTIVE", "ARCHIVED"]},
        requestedAt: timestamp,
        completedAt: timestamp
      }),
      dialogContextId: id,
      selectedRunId: id,
      preparation: objectSchema(["revision","creationCommandId","creationHash","baseProjectSettingsRevision","settings"], {
        revision: positiveRevision,
        creationCommandId: id,
        creationHash: {type:"string",pattern:"^[a-f0-9]{64}$"},
        baseProjectSettingsRevision: positiveRevision,
        settings: {type:"object"}
      }),
      runIds: idArray,
      recordStatus: {enum: ["ACTIVE", "ARCHIVED", "DELETING", "TOMBSTONED"]},
      waitingOrder: {type: "integer", minimum: 0},
      accessMode: nonEmptyText,
      createdAt: timestamp,
      updatedAt: timestamp
    },
    {
      allOf: [{
        if: {properties: {recordStatus: {const: "ACTIVE"}}, required: ["recordStatus"]},
        then: {required: ["currentTaskDraftRef"]}
      }]
    }
  )
};

const documentRefsSchema = objectSchema(["taskSnapshot"], {
  taskSnapshot: revisionBoundDocumentReference,
  advisorHandoff: revisionBoundDocumentReference,
  sourceIdea: revisionBoundDocumentReference,
  techManifest: revisionBoundDocumentReference,
  planManifest: revisionBoundDocumentReference,
  verificationPlan: revisionBoundDocumentReference,
  directOrder: revisionBoundDocumentReference
});

const settingsSnapshotSchema = objectSchema(
  [
    "usePlan", "executionMode", "stepCheckEnabled", "projectPlanDetailProfile",
    "verificationPlanEnabled", "enabledChecks", "finalCheckScope",
    "finalCheckBehavior", "maxCheckSweeps", "projectRoleProfiles",
    "promptSelectionRevision", "screenshotMode"
  ],
  {
    usePlan: {type: "boolean"},
    executionMode: {enum: ["whole", "steps"]},
    stepCheckEnabled: {type: "boolean"},
    projectPlanDetailProfile: {enum: ["standard", "high_guidance"]},
    verificationPlanEnabled: {type: "boolean"},
    enabledChecks: {type: "array", items: {enum: CHECK_TYPES}, uniqueItems: true},
    finalCheckScope: {enum: ["whole", "items"]},
    finalCheckBehavior: {enum: ["independent_audit", "check_and_fix"]},
    maxCheckSweeps: {type: "integer", minimum: 1, maximum: 10},
    projectRoleProfiles: legacyRoleProfilesSchema,
    promptSelectionRevision: positiveRevision,
    screenshotMode: {enum: ["off", "relevant", "required"]},
    projectAutonomyMode: {enum: ["USER_LEADS", "COLLABORATIVE", "AI_LEADS", "AUTONOMOUS"]},
    projectAutonomyModeRevision: positiveRevision,
    screenshotInstructions: text,
    planningMode:processPolicyProperties.planningMode,
    planDetail:processPolicyProperties.planDetail,
    localStepCheck:{type:"boolean"},
    finalVerificationEnabled:{type:"boolean"},
    enabledFinalChecks:processPolicyProperties.enabledFinalChecks,
    verificationPlanMode:processPolicyProperties.verificationPlanMode,
    verificationPlanExecutionMode:processPolicyProperties.verificationPlanExecutionMode,
    verificationParticipation:{enum:["ai","userAndAi"]},
    preparationInstructions:text,
    executionInstructions:text,
    verificationInstructions:text,
    helperAgents:{enum:["forbidden","allowed"]},
    accessMode:{enum:["projectWrite","fullComputer"]},
    applyProjectRules:{type:"boolean"}
    ,specificationWorkflowVersion:{const:1,"x-systemOwned":true}
    ,specConsistencyEnabled:{type:"boolean"}
    ,specRoleInstructions:specRoleInstructionsSchema
  }
);

const runPolicySnapshotSchema = objectSchema(
  [...settingsSnapshotSchema.required,"schemaVersion"],
  {...settingsSnapshotSchema.properties,projectRoleProfiles:roleProfilesSchema,schemaVersion:{const:"RunPolicySnapshot.v1","x-systemOwned":true}}
);

const planContractSnapshotSchema = objectSchema(
  ["profile", "buildPromptId", "coveragePromptId", "executionPromptId", "promptSetVersion", "createdAt"],
  {
    profile: {enum: ["standard", "high_guidance"]},
    buildPromptId: nonEmptyText,
    coveragePromptId: nonEmptyText,
    executionPromptId: nonEmptyText,
    promptSetVersion: nonEmptyText,
    createdAt: timestamp
  }
);

const baselineSchema = objectSchema(["revision", "fingerprint"], {
  revision,
  fingerprint: nonEmptyText,
  receiptRef: reference
});

const executionBasisSchema = objectSchema(
  ["basisRevision", "transferRevision", "route", "taskSnapshotHash", "baselineRevision", "createdAt"],
  {
    basisRevision: positiveRevision,
    transferRevision: positiveRevision,
    route: {enum: ["PROJECT", "DIRECT"]},
    taskSnapshotHash: hash,
    techManifestHash: hash,
    planManifestHash: hash,
    verificationPlanHash: hash,
    directOrderHash: hash,
    baselineRevision: revision,
    planStepIds: {type: "array", items: id, minItems: 1, uniqueItems: true},
    previousBasisHash: hash,
    createdAt: timestamp
  }
);

const pinnedSchema = objectSchema(
  ["transferRevision", "documentRevision", "baselineRevision"],
  {
    transferRevision: positiveRevision,
    documentRevision: revision,
    baselineRevision: revision,
    basisRevision: positiveRevision,
    candidateRevision: revision
  }
);

const modelProfileSnapshotSchema = objectSchema(
  ["role", "modelId", "reasoningEffort", "settingsRevision", "pinnedAt"],
  {
    role: nonEmptyText,
    modelId: nonEmptyText,
    reasoningEffort: nonEmptyText,
    settingsRevision: positiveRevision,
    pinnedAt: timestamp
  }
);

const specificationContextSchema=objectSchema(
  ["epoch","purpose"],
  {
    epoch:positiveRevision,
    purpose:{enum:["AUTHOR","CHECK","ANALYZE","EDIT","SET_CHECK","EXECUTE","RESULT_CHECK"]},
    unitId:id,
    inputRefs:{type:"array",items:reference,uniqueItems:true}
  }
);

const workItemSchema = objectSchema(
  [
    "workItemId", "kind", "role", "targetRef", "objective", "expectedOutcome",
    "dependsOn", "resourceKeys", "mutating", "contextKey", "state", "attemptNo",
    "pinned", "grantRef", "currentIssueIds", "createdAt", "updatedAt"
  ],
  {
    workItemId: id,
    kind: {enum: ["THINK", "EXECUTE", "CHECK", "FIX"]},
    role: nonEmptyText,
    targetRef: reference,
    objective: nonEmptyText,
    expectedOutcome: nonEmptyText,
    dependsOn: idArray,
    resourceKeys: {type: "array", items: nonEmptyText, uniqueItems: true},
    mutating: {type: "boolean"},
    contextKey: nonEmptyText,
    state: {enum: WORK_ITEM_STATES},
    attemptNo: {type: "integer", minimum: 0},
    waitReason: {enum: ["CAPACITY", "TRANSPORT", "BASELINE", "DEPENDENCY", "USER", "BLOCKED", "RECOVERY", "INTERRUPTED"]},
    pinned: pinnedSchema,
    modelProfileSnapshot: modelProfileSnapshotSchema,
    specificationContext:specificationContextSchema,
    grantRef: reference,
    currentIssueIds: idArray,
    createdAt: timestamp,
    updatedAt: timestamp
  }
);

const issueSchema = objectSchema(
  [
    "issueId", "taskId", "runId", "sourceWorkItemId", "criterionRef", "problem",
    "expected", "evidenceRef", "severity", "causeLevel", "status", "createdAt", "updatedAt"
  ],
  {
    issueId: id,
    taskId: id,
    runId: id,
    sourceWorkItemId: id,
    criterionRef: nonEmptyText,
    problem: nonEmptyText,
    expected: nonEmptyText,
    evidenceRef: reference,
    scope: text,
    severity: {enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW"]},
    causeLevel: {enum: ["INTENT", "IDEA", "TECH", "PLAN", "CANDIDATE", "RUNTIME", "UNKNOWN"]},
    status: {enum: ["OPEN", "RESOLVED", "STALE"]},
    candidateRevision: revision,
    createdAt: timestamp,
    updatedAt: timestamp
  }
);

const leaseSchema = objectSchema(["workItemId", "resourceKeys", "ownerEpoch", "acquiredAt"], {
  workItemId: id,
  resourceKeys: {type: "array", items: nonEmptyText, minItems: 1, uniqueItems: true},
  ownerEpoch: positiveRevision,
  acquiredAt: timestamp
});

const finalCheckItemSchema=objectSchema(["workItemId","targetRef","status","updatedAt"],{
  workItemId:id,targetRef:nonEmptyText,
  status:{enum:["PENDING","RUNNING","PASS","REVISE","BLOCKED","CLEAN","FIXED","STALE"]},
  evidenceRef:reference,updatedAt:timestamp
});

const finalCheckSchema = objectSchema(["workItemId", "status", "sweep", "candidateRevision", "updatedAt"], {
  workItemId: id,
  status: {enum: ["PENDING", "RUNNING", "PASS", "REVISE", "BLOCKED", "CLEAN", "FIXED", "STALE"]},
  sweep: positiveRevision,
  candidateRevision: revision,
  evidenceRef: reference,
  itemResults:{type:"array",items:finalCheckItemSchema,minItems:1},
  updatedAt: timestamp
});

const pendingQuestionOptionSchema=objectSchema(["id","label","how","pros","cons","consequences"],{
  id:nonEmptyText,label:nonEmptyText,how:nonEmptyText,pros:stringArray,cons:stringArray,consequences:stringArray
});
const pendingQuestionPayloadSchema=objectSchema(["kind","prompt","options"],{
  kind:{enum:["input","choice"]},prompt:nonEmptyText,
  options:{type:"array",items:pendingQuestionOptionSchema},
  recommendedOptionId:{anyOf:[nonEmptyText,{type:"null"}]},recommendationReason:{type:"string"}
});
const questionSchema = objectSchema(["questionId", "channel", "chatEntryRef", "revision"], {
  questionId: id,
  channel: nonEmptyText,
  chatEntryRef: reference,
  revision: positiveRevision,
  question:pendingQuestionPayloadSchema
});

const userAcceptanceHistorySchema=objectSchema(["action","evidenceRef","candidateRevision","at"],{
  action:{enum:["passed","skipped","commented"]},evidenceRef:reference,candidateRevision:revision,at:timestamp
});
const userAcceptanceItemSchema=objectSchema(["acceptanceId","checkNumber","action","expected","status","history","updatedAt"],{
  acceptanceId:id,checkNumber:positiveRevision,action:nonEmptyText,expected:nonEmptyText,
  status:{enum:["PENDING","PASSED","SKIPPED"]},history:{type:"array",items:userAcceptanceHistorySchema},updatedAt:timestamp
});
const userAcceptanceSchema=objectSchema(["verificationPlanRef","candidateRevision","items"],{
  verificationPlanRef:revisionBoundDocumentReference,candidateRevision:revision,
  items:{type:"array",items:userAcceptanceItemSchema,minItems:1},activeAcceptanceId:id
});

const incidentSchema = objectSchema(["incidentId", "kind", "evidenceRef", "status", "createdAt"], {
  incidentId: id,
  kind: nonEmptyText,
  evidenceRef: reference,
  status: {enum: ["OPEN", "RECONCILING", "RESOLVED"]},
  createdAt: timestamp,
  pauseOnResolve: {type:"boolean","x-systemOwned":true}
});
const controlIntentSchema = objectSchema(["action", "source", "requestedAt"], {
  action: {enum:["PAUSE","STOP"]},
  source: {enum:["USER","APP_CLOSE"]},
  requestedAt: timestamp
});

const specificationUnitSchema=objectSchema(
  ["unitId"],
  {unitId:id,draftRef:revisionBoundDocumentReference,acceptedRef:revisionBoundDocumentReference,checkWorkItemId:id}
);
const specificationSetSchema=objectSchema(
  ["epoch","basisRevision","techRef","planRef","preparationFingerprint","phase","units"],
  {
    epoch:positiveRevision,basisRevision:positiveRevision,techRef:revisionBoundDocumentReference,
    planRef:revisionBoundDocumentReference,preparationFingerprint:nonEmptyText,
    phase:{enum:["BUILDING","ANALYZING","EDITING","REVIEWING","READY","STALE"]},
    units:{type:"object",propertyNames:id,additionalProperties:specificationUnitSchema},
    analysisRef:revisionBoundDocumentReference,reviewWorkItemId:id
  }
);

const completeResultSchema = objectSchema(
  [
    "schemaVersion", "completedAt", "transferRevision", "basisRevision", "baselineRevision",
    "candidateRevision", "finalCheckRefs", "changeSummaryRef", "knownLimitations",
    "significantEventIds", "resultHash"
  ],
  {
    schemaVersion:{const:"CompleteResult.v2","x-systemOwned":true},
    completedAt: timestamp,
    transferRevision: positiveRevision,
    basisRevision: positiveRevision,
    baselineRevision: revision,
    candidateRevision: revision,
    finalCheckRefs: {type: "array", items: reference, uniqueItems: true},
    executionEvidenceRefs:{type:"array",items:reference,minItems:1,uniqueItems:true},
    verificationPlanRefs:{type:"array",items:reference,uniqueItems:true},
    changeSummaryRef: reference,
    knownLimitations: stringArray,
    significantEventIds: idArray,
    resultHash: hash
  }
);

const legacyCompleteResultSchema=objectSchema(
  completeResultSchema.required.filter(field=>field!=="schemaVersion"),
  Object.fromEntries(Object.entries(completeResultSchema.properties).filter(([field])=>field!=="schemaVersion"))
);

const acceptedInputSourceSchema=objectSchema(
  ["ideaWorkspaceId","sourceStage","sourceRevision","canonicalDocument","canonicalHash","manifestHash"],
  {ideaWorkspaceId:id,technicalWorkspaceId:id,planWorkspaceId:id,sourceStage:nonEmptyText,sourceRevision:positiveRevision,canonicalDocument:reference,canonicalHash:hash,manifestHash:hash}
);
const taskInputSnapshotDocumentSchema=objectSchema(
  ["attachmentId","relativePath","role","format","revision","contentHash","snapshotPath"],
  {attachmentId:id,relativePath:reference,role:{enum:["idea","tech","plan","verification","supplemental"]},format:{type:"string"},revision:positiveRevision,contentHash:hash,snapshotPath:{type:"string",minLength:1}}
);
const taskInputSnapshotSchema=objectSchema(
  ["schemaVersion","snapshotHash","generation","setRevision","taskRevised","documents"],
  {schemaVersion:{const:"ProjectTaskInputSnapshot.v1"},snapshotHash:hash,generation:positiveRevision,setRevision:positiveRevision,taskRevised:{type:"boolean"},documents:{type:"array",minItems:1,items:taskInputSnapshotDocumentSchema}}
);
const acceptedInputSetSchema=objectSchema(
  ["schemaVersion","packageId","source","hasTech","hasPlan","hasVerificationPlan","orderedStepIds","documentRefs","receiptHashes"],
  {
    schemaVersion:{const:"AcceptedInputSet.v1"},packageId:id,implementationSessionId:id,source:acceptedInputSourceSchema,
    hasTech:{type:"boolean"},hasPlan:{type:"boolean"},hasVerificationPlan:{type:"boolean"},orderedStepIds:idArray,
    documentRefs:objectSchema([],{
      techManifest:revisionBoundDocumentReference,planManifest:revisionBoundDocumentReference,verificationPlan:revisionBoundDocumentReference
    }),
    receiptHashes:objectSchema([],{techManifestHash:hash,planManifestHash:hash,verificationPlanHash:hash}),
    taskInputSnapshot:taskInputSnapshotSchema
  }
);

const PROJECT_RUN_STATE_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: PROJECT_RUN_STATE_VERSION,
  ...objectSchema(
    [
      "schemaVersion", "projectId", "runId", "taskId", "transferRevision", "route",
      "stage", "status", "stateRevision", "generation", "documentRefs",
      "settingsSnapshot", "baselineRef", "workItems", "activeWorkItemIds", "issues",
      "finalChecks", "createdAt", "updatedAt"
    ],
    {
      schemaVersion: {const: PROJECT_RUN_STATE_VERSION, "x-systemOwned": true},
      projectId: id,
      runId: id,
      taskId: id,
      transferRevision: positiveRevision,
      route: {enum: ["PROJECT", "DIRECT"]},
      stage: {enum: RUN_STAGES},
      status: {enum: RUN_STATUSES},
      stateRevision: positiveRevision,
      generation: positiveRevision,
      documentRefs: documentRefsSchema,
      settingsSnapshot: runPolicySnapshotSchema,
      planContractSnapshot: planContractSnapshotSchema,
      baselineRef: baselineSchema,
      candidateRef: baselineSchema,
      executionBasis: executionBasisSchema,
      acceptedInputSet:acceptedInputSetSchema,
      specificationSet:specificationSetSchema,
      workItems: {type: "object", propertyNames: id, additionalProperties: workItemSchema},
      activeWorkItemIds: idArray,
      issues: {type: "object", propertyNames: id, additionalProperties: issueSchema},
      mutationLease: leaseSchema,
      finalChecks: {type: "object", propertyNames: {enum: CHECK_TYPES}, additionalProperties: finalCheckSchema},
      pendingQuestion: questionSchema,
      userAcceptance:userAcceptanceSchema,
      predecessorRunId: id,
      executionParent: objectSchema(["ownerType", "ownerId", "handoffId"], {
        ownerType: {enum: ["project-content","ui-design"]}, ownerId: id, handoffId: id
      }, {"x-systemOwned": true}),
      admissionClosed: {type:"boolean","x-systemOwned":true},
      pauseRequested: {type:"boolean","x-systemOwned":true},
      interruptRequested: {type:"boolean","x-systemOwned":true},
      executionStopProofRequired: {type:"boolean","x-systemOwned":true},
      resumeRequestedAt: timestamp,
      controlError: {type:"string"},
      controlIntent: controlIntentSchema,
      executionControl: objectSchema(["revision","commandId","action","acceptedAt"], {
        revision:positiveRevision, commandId:id,
        action:{enum:["PAUSE_BOUNDARY","INTERRUPT_NOW","CONTINUE"]}, acceptedAt:timestamp
      }, {"x-systemOwned":true}),
      extraCheckSweeps: {type:"integer",minimum:0,"x-systemOwned":true},
      activeIncident: incidentSchema,
      result: completeResultSchema,
      createdAt: timestamp,
      updatedAt: timestamp
    }
  )
};

const LEGACY_PROJECT_RUN_STATE_SCHEMA = {
  ...PROJECT_RUN_STATE_SCHEMA,
  title: LEGACY_PROJECT_RUN_STATE_VERSION,
  properties: {
    ...PROJECT_RUN_STATE_SCHEMA.properties,
    schemaVersion:{const:LEGACY_PROJECT_RUN_STATE_VERSION,"x-systemOwned":true},
    settingsSnapshot:settingsSnapshotSchema,
    result:legacyCompleteResultSchema
  }
};

const eventPayloadSchema = objectSchema([], {
  operationId: id,
  documentKind: nonEmptyText,
  documentRef: revisionBoundDocumentReference,
  invokeKey: nonEmptyText,
  dispatchEventId: id,
  attemptNo: {type: "integer", minimum: 0},
  promptId: nonEmptyText,
  promptVersion: nonEmptyText,
  promptHash: nonEmptyText,
  modelId: nonEmptyText,
  reasoningEffort: nonEmptyText,
  outcome: {enum: ["complete", "continue", "ask", "blocked", "pass", "revise", "clean", "fixed"]},
  fileState:{enum:["EMPTY","CHANGED","UNCHANGED"]},
  summary: text,
  reason: text,
  rawResultRef: reference,
  receiptRefs: {type: "array", items: reference, minItems: 1, uniqueItems: true},
  evidenceRef: reference,
  issueIds: idArray,
  acceptanceId:id,
  acceptanceAction:{enum:["passed","skipped","commented"]},
  command: nonEmptyText,
  executionControl: objectSchema(["revision","commandId","action","acceptedAt"], {
    revision:positiveRevision,commandId:id,
    action:{enum:["PAUSE_BOUNDARY","INTERRUPT_NOW","CONTINUE"]},acceptedAt:timestamp
  }),
  fromStage: {enum: RUN_STAGES},
  toStage: {enum: RUN_STAGES},
  waitReason: {enum: ["CAPACITY", "TRANSPORT", "BASELINE", "DEPENDENCY", "USER", "BLOCKED", "RECOVERY"]},
  incidentKind: nonEmptyText,
  questionId: id,
  transition: nonEmptyText,
  retryIssue: objectSchema(["problem","expected","evidence"],{problem:nonEmptyText,expected:nonEmptyText,evidence:reference}),
  pauseOnResolve: {type:"boolean","x-systemOwned":true},
  stale: {type: "boolean"}
  ,specificationEpoch:positiveRevision
  ,specificationUnitId:id
  ,specificationPurpose:{enum:["AUTHOR","CHECK","ANALYZE","EDIT","SET_CHECK","EXECUTE","RESULT_CHECK"]}
});

const RUN_EVENT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: RUN_EVENT_VERSION,
  ...objectSchema(
    ["schemaVersion", "eventId", "projectId", "taskId", "runId", "type", "generation", "expectedStateRevision", "at"],
    {
      schemaVersion: {const: RUN_EVENT_VERSION, "x-systemOwned": true},
      eventId: id,
      projectId: id,
      taskId: id,
      runId: id,
      workItemId: id,
      type: {enum: RUN_EVENT_TYPES},
      generation: positiveRevision,
      expectedStateRevision: revision,
      payload: eventPayloadSchema,
      payloadRef: reference,
      at: timestamp
    },
    {
      allOf: [
        {
          if: {properties: {type: {const: "RESULT_RECEIVED"}}, required: ["type"]},
          then: {
            required: ["payload"],
            properties: {payload: {required: ["dispatchEventId", "invokeKey", "attemptNo", "outcome"]}},
            anyOf: [
              {required: ["payloadRef"]},
              {properties: {payload: {required: ["rawResultRef"]}}}
            ]
          }
        },
        {
          if: {properties: {type: {const: "RECEIPTS_CAPTURED"}}, required: ["type"]},
          then: {
            required: ["payload"],
            properties: {payload: {required: ["dispatchEventId", "invokeKey", "attemptNo"]}},
            anyOf: [
              {required: ["payloadRef"]},
              {properties: {payload: {required: ["receiptRefs"]}}}
            ]
          }
        }
      ]
    }
  )
};

const RECORD_SCHEMAS = deepFreeze({
  [LEGACY_PROJECT_RECORD_VERSION]: LEGACY_PROJECT_RECORD_SCHEMA,
  [PROJECT_RECORD_VERSION]: PROJECT_RECORD_SCHEMA,
  [PROJECT_TASK_RECORD_VERSION]: PROJECT_TASK_RECORD_SCHEMA,
  [LEGACY_PROJECT_RUN_STATE_VERSION]: LEGACY_PROJECT_RUN_STATE_SCHEMA,
  [PROJECT_RUN_STATE_VERSION]: PROJECT_RUN_STATE_SCHEMA,
  [RUN_EVENT_VERSION]: RUN_EVENT_SCHEMA
});

function protocolError(message) {
  const error = new Error(message);
  error.code = "PROJECT_RECORD_INVALID";
  return error;
}

function fail(path, message) {
  throw protocolError(`${path}: ${message}`);
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateSchema(value, schema, path = "$" ) {
  if (Object.prototype.hasOwnProperty.call(schema, "const") && value !== schema.const) fail(path, `expected ${JSON.stringify(schema.const)}.`);
  if (schema.enum && !schema.enum.includes(value)) fail(path, `unexpected value ${JSON.stringify(value)}.`);
  if (schema.type) {
    const valid = schema.type === "object" ? isPlainObject(value)
      : schema.type === "array" ? Array.isArray(value)
      : schema.type === "integer" ? Number.isSafeInteger(value)
      : schema.type === "string" ? typeof value === "string"
      : schema.type === "boolean" ? typeof value === "boolean"
      : false;
    if (!valid) fail(path, `expected ${schema.type}.`);
  }
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) fail(path, "value is too short.");
    if (schema.maxLength != null && value.length > schema.maxLength) fail(path, "value is too long.");
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) fail(path, "value has an invalid format.");
    if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) fail(path, "expected an ISO date-time.");
    if (schema.format === "uuid" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) fail(path, "expected a UUID.");
  }
  if (Number.isSafeInteger(value)) {
    if (schema.minimum != null && value < schema.minimum) fail(path, `must be at least ${schema.minimum}.`);
    if (schema.maximum != null && value > schema.maximum) fail(path, `must be at most ${schema.maximum}.`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) fail(path, `must contain at least ${schema.minItems} item(s).`);
    if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) fail(path, "items must be unique.");
    if (schema.items) value.forEach((item, index) => validateSchema(item, schema.items, `${path}[${index}]`));
  }
  if (isPlainObject(value)) {
    for (const key of schema.required || []) if (!Object.prototype.hasOwnProperty.call(value, key)) fail(`${path}.${key}`, "field is required.");
    for (const [key, item] of Object.entries(value)) {
      if (schema.propertyNames) validateSchema(key, schema.propertyNames, `${path}.{key}`);
      if (schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, key)) validateSchema(item, schema.properties[key], `${path}.${key}`);
      else if (schema.additionalProperties === false) fail(`${path}.${key}`, "unknown field.");
      else if (isPlainObject(schema.additionalProperties)) validateSchema(item, schema.additionalProperties, `${path}.${key}`);
    }
  }
  return value;
}

function validateReference(value, path) {
  if (/^[A-Za-z]:[\\/]/u.test(value) || /^[\\/]/u.test(value)) fail(path, "absolute references are forbidden.");
  if (value.split(/[\\/]/u).includes("..")) fail(path, "parent traversal is forbidden.");
  if (/\r|\n/u.test(value)) fail(path, "line breaks are forbidden.");
}

function documentReferenceRevision(value) {
  const normalized = String(value || "").replace(/\\/gu, "/");
  const match = normalized.match(/(?:^|\/)revisions\/([1-9][0-9]*)(?:\/|$)/u)
    || normalized.match(/(?:^|\/)(?:snapshots|direct)\/([1-9][0-9]*)\.json$/u)
    || normalized.match(/[?#](?:[^#]*&)?revision=([1-9][0-9]*)(?:&|$)/u);
  return match ? Number(match[1]) : null;
}

function validateReferences(value, schema, path = "$" ) {
  if (schema === reference || schema === revisionBoundDocumentReference) validateReference(value, path);
  if (Array.isArray(value) && schema.items) value.forEach((item, index) => validateReferences(item, schema.items, `${path}[${index}]`));
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const child = schema.properties?.[key] || (isPlainObject(schema.additionalProperties) ? schema.additionalProperties : null);
      if (child) validateReferences(item, child, `${path}.${key}`);
    }
  }
}

function validateSettings(settings, path) {
  const finalVerificationEnabled=settings.finalVerificationEnabled??settings.enabledChecks.length>0;
  if(finalVerificationEnabled){
    if(!settings.enabledChecks.includes("FUNCTIONAL"))fail(`${path}.enabledChecks`,"FUNCTIONAL is required when final verification is enabled.");
    if(settings.finalVerificationEnabled===true&&settings.enabledChecks.at(-1)!=="FUNCTIONAL")fail(`${path}.enabledChecks`,"FUNCTIONAL must be the last final check.");
  }else{
    if(settings.enabledChecks.length)fail(`${path}.enabledChecks`,"must be empty when final verification is disabled.");
    if(settings.verificationPlanEnabled)fail(`${path}.verificationPlanEnabled`,"must be false when final verification is disabled.");
  }
  if(settings.enabledFinalChecks&&JSON.stringify(settings.enabledFinalChecks)!==JSON.stringify(settings.enabledChecks))fail(`${path}.enabledFinalChecks`,"must match enabledChecks.");
  if(settings.verificationPlanMode&&settings.verificationPlanEnabled!==(settings.verificationPlanMode!=="none"))fail(`${path}.verificationPlanMode`,"must match verificationPlanEnabled.");
  if (!settings.usePlan) {
    if (settings.executionMode !== "whole") fail(`${path}.executionMode`, "must be whole when usePlan is false.");
    if (settings.stepCheckEnabled) fail(`${path}.stepCheckEnabled`, "must be false when usePlan is false.");
    if (settings.finalCheckScope !== "whole") fail(`${path}.finalCheckScope`, "must be whole when usePlan is false.");
  }

  if (settings.executionMode === "whole" && settings.stepCheckEnabled) fail(`${path}.stepCheckEnabled`, "must be false for whole execution.");
  if(settings.localStepCheck!=null&&settings.localStepCheck!==settings.stepCheckEnabled)fail(`${path}.localStepCheck`,"must match stepCheckEnabled.");
}

function validateProjectRecord(value) {
  const schema=value.schemaVersion===LEGACY_PROJECT_RECORD_VERSION?LEGACY_PROJECT_RECORD_SCHEMA:PROJECT_RECORD_SCHEMA;
  validateSchema(value, schema);
  validateReferences(value, schema);
  if(value.workflowExecutionContext&&value.workflowExecutionContext.projectId!==value.projectId)fail('$.workflowExecutionContext.projectId','must belong to this native project.');
  const hasParent = Object.prototype.hasOwnProperty.call(value, "parentProjectId");
  if (hasParent !== Object.prototype.hasOwnProperty.call(value, "parentBaselineRevision")) fail("$", "parentProjectId and parentBaselineRevision must appear together.");
  const hasAutonomyMode = Object.prototype.hasOwnProperty.call(value, "projectAutonomyMode");
  if (hasAutonomyMode !== Object.prototype.hasOwnProperty.call(value, "projectAutonomyModeRevision")) fail("$", "projectAutonomyMode and projectAutonomyModeRevision must appear together.");
  validateSettings({...value, enabledChecks: value.projectCheckPolicy.enabledChecks, finalCheckScope: value.projectCheckPolicy.finalCheckScope}, "$" );
  if(value.schemaVersion===LEGACY_PROJECT_RECORD_VERSION&&!value.projectCheckPolicy.enabledChecks.length)fail("$.projectCheckPolicy.enabledChecks","legacy v1 projects require at least one final check.");
  if (value.projectMapSettings.runAfterComplete && !value.projectMapSettings.enabled) fail("$.projectMapSettings.runAfterComplete", "requires enabled=true.");
  return value;
}

function validateProjectTaskRecord(value) {
  validateSchema(value, PROJECT_TASK_RECORD_SCHEMA);
  validateReferences(value, PROJECT_TASK_RECORD_SCHEMA);
  if (value.selectedRunId && !value.runIds.includes(value.selectedRunId)) fail("$.selectedRunId", "must be present in runIds.");
  if (value.recordStatus === "ACTIVE" && !value.currentTaskDraftRef) fail("$.currentTaskDraftRef", "is required for an active task generation.");
  if (value.transferRevision === 0 && value.latestTaskSnapshotRef) fail("$.latestTaskSnapshotRef", "requires a committed transfer.");
  if (value.transferRevision > 0 && !value.latestTaskSnapshotRef) fail("$.latestTaskSnapshotRef", "is required after a committed transfer.");
  return value;
}

function validateRunPolicySnapshot(value) {
  validateSchema(value, runPolicySnapshotSchema);
  validateSettings(value, "$");
  if (Object.hasOwn(value, "projectAutonomyMode") !== Object.hasOwn(value, "projectAutonomyModeRevision")) fail("$", "autonomy mode and revision must appear together.");
  return value;
}

function validateProjectRunState(value) {
  const legacy=value.schemaVersion===LEGACY_PROJECT_RUN_STATE_VERSION,schema=legacy?LEGACY_PROJECT_RUN_STATE_SCHEMA:PROJECT_RUN_STATE_SCHEMA;
  validateSchema(value, schema);
  validateReferences(value, schema);
  const hasAutonomyMode = Object.prototype.hasOwnProperty.call(value.settingsSnapshot, "projectAutonomyMode");
  if (hasAutonomyMode !== Object.prototype.hasOwnProperty.call(value.settingsSnapshot, "projectAutonomyModeRevision")) fail("$.settingsSnapshot", "projectAutonomyMode and projectAutonomyModeRevision must appear together.");
  validateSettings(value.settingsSnapshot, "$.settingsSnapshot");
  if(legacy&&value.acceptedInputSet)fail("$.acceptedInputSet","is not part of ProjectRunState.v1.");
  if(legacy&&value.executionParent)fail("$.executionParent","is not part of ProjectRunState.v1.");
  if(legacy&&value.userAcceptance)fail("$.userAcceptance","is not part of ProjectRunState.v1.");
  if(legacy&&!value.settingsSnapshot.enabledChecks.length)fail("$.settingsSnapshot.enabledChecks","legacy v1 runs require at least one final check.");
  if(value.acceptedInputSet){
    const accepted=value.acceptedInputSet,refs=accepted.documentRefs,hashes=accepted.receiptHashes;
    for(const [field,flag] of [["techManifest","hasTech"],["planManifest","hasPlan"],["verificationPlan","hasVerificationPlan"]]){
      if(Boolean(refs[field])!==accepted[flag]||Boolean(hashes[`${field}Hash`])!==accepted[flag])fail(`$.acceptedInputSet.${field}`,`must match ${flag}.`);
    }
    if(accepted.hasPlan&&(!accepted.hasTech||!accepted.orderedStepIds.length))fail("$.acceptedInputSet.hasPlan","requires TECH and ordered steps.");
    if(accepted.hasVerificationPlan&&!accepted.hasTech)fail("$.acceptedInputSet.hasVerificationPlan","requires TECH.");
    // AcceptedInputSet records immutable incoming provenance. A later checked
    // revision may replace an active reference only after a revision sweep
    // or with a newer execution basis.
    for(const field of ["techManifest","planManifest","verificationPlan"])if(value.documentRefs[field]&&refs[field]&&value.documentRefs[field]!==refs[field]&&!(value.generation>1||value.executionBasis?.basisRevision>1))fail(`$.documentRefs.${field}`,"requires a later revision sweep than AcceptedInputSet.");
  }
  if(value.pauseRequested===true&&!["RUNNING","WAITING"].includes(value.status))fail("$.pauseRequested","is only valid while a pause is waiting for a safe boundary.");
  if(value.interruptRequested===true&&(value.pauseRequested!==true||!["RUNNING","WAITING"].includes(value.status)))fail("$.interruptRequested","requires a pending pause of active work.");
  if(value.resumeRequestedAt&&["STOPPED"].includes(value.status))fail("$.resumeRequestedAt","cannot resume a terminal stopped run.");
  if(value.userAcceptance){
    const acceptance=value.userAcceptance;
    if(!value.settingsSnapshot.finalVerificationEnabled||!value.settingsSnapshot.verificationPlanEnabled||value.settingsSnapshot.verificationParticipation!=="userAndAi")fail("$.userAcceptance","requires enabled userAndAi VERIFICATION_PLAN checks.");
    if(acceptance.verificationPlanRef!==value.documentRefs.verificationPlan)fail("$.userAcceptance.verificationPlanRef","must match the active VERIFICATION_PLAN.");
    if(!value.candidateRef||acceptance.candidateRevision!==value.candidateRef.revision)fail("$.userAcceptance.candidateRevision","must match the active candidate revision.");
    const ids=new Set(),numbers=new Set();
    for(const item of acceptance.items){if(ids.has(item.acceptanceId))fail("$.userAcceptance.items","acceptance IDs must be unique.");if(numbers.has(item.checkNumber))fail("$.userAcceptance.items","check numbers must be unique.");ids.add(item.acceptanceId);numbers.add(item.checkNumber);}
    if(acceptance.activeAcceptanceId){const active=acceptance.items.find(item=>item.acceptanceId===acceptance.activeAcceptanceId);if(!active||active.status!=="PENDING")fail("$.userAcceptance.activeAcceptanceId","must name a pending acceptance item.");if(value.stage!=="VERIFICATION_PLAN_CHECKS"||!["WAITING","PAUSED"].includes(value.status))fail("$.userAcceptance.activeAcceptanceId","is only active while VERIFICATION_PLAN_CHECKS waits for the user or is paused.");}
    if(value.stage==="COMPLETE"&&acceptance.items.some(item=>item.status==="PENDING"))fail("$.userAcceptance.items","pending user acceptance is forbidden at COMPLETE.");
  }

  for (const [workItemId, item] of Object.entries(value.workItems)) {
    if (workItemId !== item.workItemId) fail(`$.workItems.${workItemId}.workItemId`, "must match its map key.");
    if (item.pinned.transferRevision !== value.transferRevision) fail(`$.workItems.${workItemId}.pinned.transferRevision`, "must match the run transferRevision.");
    if (item.pinned.baselineRevision !== value.baselineRef.revision) fail(`$.workItems.${workItemId}.pinned.baselineRevision`, "must match baselineRef.revision.");
    const isCurrent = value.activeWorkItemIds.includes(workItemId) || !["DONE", "CANCELLED"].includes(item.state);
    if (item.pinned.basisRevision != null) {
      if (!value.executionBasis) fail(`$.workItems.${workItemId}.pinned.basisRevision`, "requires an active executionBasis.");
      if (item.pinned.basisRevision > value.executionBasis.basisRevision) fail(`$.workItems.${workItemId}.pinned.basisRevision`, "cannot be newer than executionBasis.basisRevision.");
      if (isCurrent && item.pinned.basisRevision !== value.executionBasis.basisRevision) fail(`$.workItems.${workItemId}.pinned.basisRevision`, "must match the active executionBasis.basisRevision.");
    } else if (isCurrent && value.executionBasis && ["EXECUTION", "FINAL_CHECKS", "VERIFICATION_PLAN_CHECKS", "COMPLETE"].includes(value.stage)) {
      fail(`$.workItems.${workItemId}.pinned.basisRevision`, "is required for current work after basis activation.");
    }
    if (item.pinned.candidateRevision != null) {
      if (!value.candidateRef) fail(`$.workItems.${workItemId}.pinned.candidateRevision`, "requires candidateRef.");
      if (item.pinned.candidateRevision > value.candidateRef.revision) fail(`$.workItems.${workItemId}.pinned.candidateRevision`, "cannot be newer than candidateRef.revision.");
      if (isCurrent && item.pinned.candidateRevision !== value.candidateRef.revision) fail(`$.workItems.${workItemId}.pinned.candidateRevision`, "must match the active candidateRef.revision.");
    } else if (isCurrent && ((value.stage==="EXECUTION"&&item.role === "stepVerifier" && item.dependsOn.every(dependencyId=>value.workItems[dependencyId]?.state==="DONE")) || (["CHECK", "FIX"].includes(item.kind) && ["FINAL_CHECKS", "VERIFICATION_PLAN_CHECKS"].includes(value.stage)))) {
      fail(`$.workItems.${workItemId}.pinned.candidateRevision`, "is required for a current final check or fix.");
    }
    for (const dependencyId of item.dependsOn) if (!value.workItems[dependencyId]) fail(`$.workItems.${workItemId}.dependsOn`, `unknown WorkItem ${dependencyId}.`);
    for (const issueId of item.currentIssueIds) if (!value.issues[issueId]) fail(`$.workItems.${workItemId}.currentIssueIds`, `unknown Issue ${issueId}.`);
  }
  for (const workItemId of value.activeWorkItemIds) {
    const item = value.workItems[workItemId];
    if (!item) fail("$.activeWorkItemIds", `unknown WorkItem ${workItemId}.`);
    if (["DONE", "CANCELLED"].includes(item.state)) fail("$.activeWorkItemIds", `terminal WorkItem ${workItemId} cannot be active.`);
  }
  for (const [issueId, issue] of Object.entries(value.issues)) {
    if (issueId !== issue.issueId) fail(`$.issues.${issueId}.issueId`, "must match its map key.");
    if (issue.taskId !== value.taskId || issue.runId !== value.runId) fail(`$.issues.${issueId}`, "taskId and runId must match the containing run.");
    if (!value.workItems[issue.sourceWorkItemId]) fail(`$.issues.${issueId}.sourceWorkItemId`, "must reference a contained WorkItem.");
  }
  if (value.mutationLease) {
    const owner = value.workItems[value.mutationLease.workItemId];
    if (!owner || !owner.mutating || !value.activeWorkItemIds.includes(owner.workItemId)) fail("$.mutationLease.workItemId", "must name an active mutating WorkItem.");
    for (const key of value.mutationLease.resourceKeys) if (!owner.resourceKeys.includes(key)) fail("$.mutationLease.resourceKeys", `resource ${key} is outside the WorkItem grant.`);
  }
  for (const [check, state] of Object.entries(value.finalChecks)) {
    if (!value.settingsSnapshot.enabledChecks.includes(check)) fail(`$.finalChecks.${check}`, "check is not enabled by settingsSnapshot.");
    const checkWorkItem = value.workItems[state.workItemId];
    if (!checkWorkItem) fail(`$.finalChecks.${check}.workItemId`, "must reference a contained WorkItem.");
    if (!["CHECK", "FIX"].includes(checkWorkItem.kind)) fail(`$.finalChecks.${check}.workItemId`, "must reference a CHECK or FIX WorkItem.");
    if (["PASS", "CLEAN"].includes(state.status) && !state.evidenceRef) fail(`$.finalChecks.${check}.evidenceRef`, `is required for ${state.status}.`);
    if (!value.candidateRef) fail(`$.finalChecks.${check}.candidateRevision`, "requires candidateRef.");
    if (state.candidateRevision > value.candidateRef.revision) fail(`$.finalChecks.${check}.candidateRevision`, "cannot be newer than candidateRef.revision.");
    if (checkWorkItem.pinned.candidateRevision !== state.candidateRevision) fail(`$.finalChecks.${check}.candidateRevision`, "must match its WorkItem pinned candidate revision.");
    if(state.itemResults){
      const seen=new Set();
      for(const [index,item] of state.itemResults.entries()){
        if(seen.has(item.workItemId))fail(`$.finalChecks.${check}.itemResults[${index}].workItemId`,"must be unique.");seen.add(item.workItemId);
        const work=value.workItems[item.workItemId];
        if(!work||FINAL_CHECK_BY_ROLE[work.role]!==check)fail(`$.finalChecks.${check}.itemResults[${index}].workItemId`,"must reference a matching final-check WorkItem.");
        if(work.targetRef!==item.targetRef)fail(`$.finalChecks.${check}.itemResults[${index}].targetRef`,"must match its WorkItem targetRef.");
        if(["PASS","CLEAN"].includes(item.status)&&!item.evidenceRef)fail(`$.finalChecks.${check}.itemResults[${index}].evidenceRef`,`is required for ${item.status}.`);
      }
      const accepted=value.settingsSnapshot.finalCheckBehavior==="check_and_fix"?"CLEAN":"PASS";
      if(state.status===accepted&&state.itemResults.some(item=>item.status!==accepted))fail(`$.finalChecks.${check}.itemResults`,`all items must be ${accepted} when the aggregate is ${accepted}.`);
    }
  }

  const refs = value.documentRefs;
  for (const [field, documentRef] of Object.entries(refs)) {
    if (documentReferenceRevision(documentRef) === null) fail(`$.documentRefs.${field}`, "must be bound to an explicit positive revision.");
  }
  if (documentReferenceRevision(refs.taskSnapshot) !== value.transferRevision) {
    fail("$.documentRefs.taskSnapshot", "revision must match transferRevision.");
  }
  if (refs.advisorHandoff && documentReferenceRevision(refs.advisorHandoff) !== value.transferRevision) {
    fail("$.documentRefs.advisorHandoff", "revision must match transferRevision.");
  }
  if (value.route === "DIRECT") {
    if (!refs.directOrder) fail("$.documentRefs.directOrder", "is required for DIRECT route.");
    if (documentReferenceRevision(refs.directOrder) !== value.transferRevision) fail("$.documentRefs.directOrder", "revision must match transferRevision.");
    for (const field of ["techManifest", "planManifest", "verificationPlan"]) if (refs[field]) fail(`$.documentRefs.${field}`, "is forbidden for DIRECT route.");
    if (value.planContractSnapshot) fail("$.planContractSnapshot", "is forbidden for DIRECT route.");
    if (value.settingsSnapshot.usePlan || value.settingsSnapshot.verificationPlanEnabled) fail("$.settingsSnapshot", "DIRECT route cannot enable PLAN or verification plan.");
  } else if (refs.directOrder) fail("$.documentRefs.directOrder", "is forbidden for PROJECT route.");

  const directStages = ["DISCUSSION", "DIRECT_ORDER", "EXECUTION", "FINAL_CHECKS", "COMPLETE"];
  if (value.route === "DIRECT" && !directStages.includes(value.stage)) fail("$.stage", `${value.stage} is forbidden for DIRECT route.`);
  if (value.route === "PROJECT" && value.stage === "DIRECT_ORDER") fail("$.stage", "DIRECT_ORDER is forbidden for PROJECT route.");
  if (value.stage === "PLAN" && !value.settingsSnapshot.usePlan) fail("$.stage", "PLAN requires usePlan=true.");
  if (value.stage === "VERIFICATION_PLAN_CHECKS" && !value.settingsSnapshot.verificationPlanEnabled) fail("$.stage", "VERIFICATION_PLAN_CHECKS requires verificationPlanEnabled=true.");

  if (value.executionBasis) {
    const basis = value.executionBasis;
    if (basis.route !== value.route || basis.transferRevision !== value.transferRevision) fail("$.executionBasis", "route and transferRevision must match the run.");
    if (basis.baselineRevision !== value.baselineRef.revision) fail("$.executionBasis.baselineRevision", "must match baselineRef.revision.");
    if (value.route === "PROJECT") {
      if (!refs.techManifest || !basis.techManifestHash) fail("$.executionBasis.techManifestHash", "PROJECT basis requires task and TECH bindings.");
      if (basis.directOrderHash) fail("$.executionBasis.directOrderHash", "is forbidden for PROJECT basis.");
      if (value.settingsSnapshot.usePlan) {
        if (!refs.planManifest || !basis.planManifestHash || !basis.planStepIds) fail("$.executionBasis", "planned PROJECT basis requires plan manifest hash and step IDs.");
      } else if (refs.planManifest || basis.planManifestHash || basis.planStepIds) fail("$.executionBasis", "no-plan PROJECT basis cannot contain PLAN bindings.");
      if (value.settingsSnapshot.verificationPlanEnabled !== Boolean(refs.verificationPlan && basis.verificationPlanHash)) fail("$.executionBasis.verificationPlanHash", "must match verificationPlanEnabled and documentRefs.");
    } else {
      if (!basis.directOrderHash) fail("$.executionBasis.directOrderHash", "is required for DIRECT basis.");
      for (const field of ["techManifestHash", "planManifestHash", "verificationPlanHash", "planStepIds"]) if (basis[field]) fail(`$.executionBasis.${field}`, "is forbidden for DIRECT basis.");
    }
  }

  if (value.stage === "COMPLETE" || value.status === "COMPLETED") {
    if (value.stage !== "COMPLETE" || value.status !== "COMPLETED" || !value.result) fail("$", "COMPLETE stage, COMPLETED status and result must appear together.");
    if (value.activeWorkItemIds.length || value.mutationLease) fail("$", "a completed run cannot have active work or a mutation lease.");
  } else if (value.result) fail("$.result", "is only valid for a completed run.");
  if (value.result) {
    if (!value.executionBasis || !value.candidateRef) fail("$.result", "requires executionBasis and candidateRef.");
    if (value.result.transferRevision !== value.transferRevision || value.result.basisRevision !== value.executionBasis.basisRevision) fail("$.result", "transfer and basis revisions must match the run.");
    if (value.result.baselineRevision !== value.baselineRef.revision || value.result.candidateRevision !== value.candidateRef.revision) fail("$.result", "baseline and candidate revisions must match the run refs.");
    if (value.pendingQuestion) fail("$.pendingQuestion", "must be resolved before COMPLETE.");
    if (value.activeIncident && value.activeIncident.status !== "RESOLVED") fail("$.activeIncident", "must be resolved before COMPLETE.");
    const openIssueId = Object.values(value.issues).find(issue => issue.status === "OPEN")?.issueId;
    if (openIssueId) fail(`$.issues.${openIssueId}.status`, "open issues are forbidden at COMPLETE; record accepted limitations in result.knownLimitations.");

    const finalVerificationEnabled=value.settingsSnapshot.finalVerificationEnabled??value.settingsSnapshot.enabledChecks.length>0;
    if(!finalVerificationEnabled){
      if(Object.keys(value.finalChecks).length)fail("$.finalChecks","must be empty when final verification is disabled.");
      if(value.result.finalCheckRefs.length)fail("$.result.finalCheckRefs","must be empty when final verification is disabled.");
      if(!value.result.executionEvidenceRefs?.length)fail("$.result.executionEvidenceRefs","is required when a run completes without final checks.");
      if(!value.result.executionEvidenceRefs.includes(value.result.changeSummaryRef))fail("$.result.changeSummaryRef","must reference execution evidence when final verification is disabled.");
    }else{
      const acceptedStatus = value.settingsSnapshot.finalCheckBehavior === "check_and_fix" ? "CLEAN" : "PASS";
      const completedChecks = value.settingsSnapshot.enabledChecks.map(check => {
        const state = value.finalChecks[check];
        if (!state) fail(`$.finalChecks.${check}`, "is required at COMPLETE.");
        if (state.status !== acceptedStatus) fail(`$.finalChecks.${check}.status`, `must be ${acceptedStatus} at COMPLETE.`);
        if (state.candidateRevision !== value.candidateRef.revision) fail(`$.finalChecks.${check}.candidateRevision`, "must match the completed candidate revision.");
        if (!state.evidenceRef) fail(`$.finalChecks.${check}.evidenceRef`, "is required at COMPLETE.");
        return state;
      });
      if (new Set(completedChecks.map(state => state.sweep)).size !== 1) fail("$.finalChecks", "all enabled checks must belong to one no-change sweep at COMPLETE.");
      for (const state of completedChecks) {
        if (!value.result.finalCheckRefs.includes(state.evidenceRef)) fail("$.result.finalCheckRefs", `must include ${state.evidenceRef}.`);
      }
      if(value.settingsSnapshot.finalVerificationEnabled===true&&value.settingsSnapshot.enabledChecks.at(-1)!=="FUNCTIONAL")fail("$.settingsSnapshot.enabledChecks","FUNCTIONAL must close the final contour.");
    }
  }
  if(value.activeIncident?.status==="OPEN"&&value.status!=="NEEDS_ATTENTION")fail("$.activeIncident","an open incident requires NEEDS_ATTENTION status.");
  if(value.activeIncident?.status==="RECONCILING"&&(value.status!=="RUNNING"||value.activeWorkItemIds.length!==1))fail("$.activeIncident","a reconciling incident requires exactly one active RUNNING recovery result.");
  return value;
}

function validateRunEvent(value) {
  validateSchema(value, RUN_EVENT_SCHEMA);
  validateReferences(value, RUN_EVENT_SCHEMA);
  const workEvent = ["WORK_QUEUED", "DISPATCH_STARTED", "RESULT_RECEIVED", "RECEIPTS_CAPTURED", "WORK_DONE", "WORK_CONTINUE", "WORK_REVISE"].includes(value.type);
  if (workEvent && !value.workItemId) fail("$.workItemId", `is required for ${value.type}.`);
  if (value.type === "DISPATCH_STARTED") {
    for (const field of ["invokeKey", "promptId", "promptVersion", "promptHash", "modelId", "reasoningEffort"]) if (!value.payload?.[field]) fail(`$.payload.${field}`, "is required for DISPATCH_STARTED.");
  }
  if (value.type === "RESULT_RECEIVED") {
    for (const field of ["dispatchEventId", "invokeKey", "attemptNo", "outcome"]) if (value.payload?.[field] == null || value.payload[field] === "") fail(`$.payload.${field}`, "is required for RESULT_RECEIVED.");
    if (!value.payload.rawResultRef && !value.payloadRef) fail("$.payload.rawResultRef", "RESULT_RECEIVED requires a raw result reference.");
  }
  if (value.type === "RECEIPTS_CAPTURED") {
    for (const field of ["dispatchEventId", "invokeKey", "attemptNo"]) if (value.payload?.[field] == null || value.payload[field] === "") fail(`$.payload.${field}`, "is required for RECEIPTS_CAPTURED.");
    if (!value.payload.receiptRefs?.length && !value.payloadRef) fail("$.payload.receiptRefs", "RECEIPTS_CAPTURED requires non-empty receiptRefs or payloadRef.");
  }
  return value;
}

const validators = Object.freeze({
  [LEGACY_PROJECT_RECORD_VERSION]: validateProjectRecord,
  [PROJECT_RECORD_VERSION]: validateProjectRecord,
  [PROJECT_TASK_RECORD_VERSION]: validateProjectTaskRecord,
  [LEGACY_PROJECT_RUN_STATE_VERSION]: validateProjectRunState,
  [PROJECT_RUN_STATE_VERSION]: validateProjectRunState,
  [RUN_EVENT_VERSION]: validateRunEvent
});

function validateAuthoritativeRecord(value, expectedVersion) {
  if (!isPlainObject(value)) throw protocolError("$: expected object.");
  const version = expectedVersion || value.schemaVersion;
  if (!validators[version]) throw protocolError(`$.schemaVersion: unsupported authoritative record ${JSON.stringify(version)}.`);
  if (expectedVersion && value.schemaVersion !== expectedVersion) throw protocolError(`$.schemaVersion: expected ${expectedVersion}.`);
  return validators[version](value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
}

function serializeAuthoritativeRecord(value, expectedVersion) {
  validateAuthoritativeRecord(value, expectedVersion);
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function deserializeAuthoritativeRecord(serialized, expectedVersion) {
  if (typeof serialized !== "string") throw protocolError("Serialized record must be a string.");
  let value;
  try { value = JSON.parse(serialized); }
  catch (error) { throw protocolError(`Serialized record is not valid JSON: ${error.message}`); }
  validateAuthoritativeRecord(value, expectedVersion);
  return canonicalize(value);
}

function serializer(version) {
  return Object.freeze({
    schema: RECORD_SCHEMAS[version],
    validate: value => validateAuthoritativeRecord(value, version),
    serialize: value => serializeAuthoritativeRecord(value, version),
    deserialize: value => deserializeAuthoritativeRecord(value, version)
  });
}

function dualSerializer(currentVersion){
  return Object.freeze({
    schema:RECORD_SCHEMAS[currentVersion],
    validate:value=>validateAuthoritativeRecord(value),
    serialize:value=>serializeAuthoritativeRecord(value,value?.schemaVersion),
    deserialize:value=>deserializeAuthoritativeRecord(value)
  });
}

const authoritativeRecordSerializers = Object.freeze({
  project: dualSerializer(PROJECT_RECORD_VERSION),
  task: serializer(PROJECT_TASK_RECORD_VERSION),
  run: dualSerializer(PROJECT_RUN_STATE_VERSION),
  event: serializer(RUN_EVENT_VERSION)
});

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) deepFreeze(item);
  return value;
}

module.exports = {
  PROJECT_RECORD_VERSION,
  LEGACY_PROJECT_RECORD_VERSION,
  PROJECT_TASK_RECORD_VERSION,
  PROJECT_RUN_STATE_VERSION,
  LEGACY_PROJECT_RUN_STATE_VERSION,
  RUN_EVENT_VERSION,
  ROLE_NAMES,
  BASE_ROLE_NAMES,
  SPECIFICATION_ROLE_NAMES,
  CHECK_TYPES,
  RUN_STAGES,
  RUN_STATUSES,
  WORK_ITEM_STATES,
  RUN_EVENT_TYPES,
  RECORD_SCHEMAS,
  authoritativeRecordSerializers,
  validateProjectRecord,
  validateProjectTaskRecord,
  validateProjectRunState,
  validateRunPolicySnapshot,
  validateRunEvent,
  validateAuthoritativeRecord,
  serializeAuthoritativeRecord,
  deserializeAuthoritativeRecord,
  serializeProjectRecord: value=>serializeAuthoritativeRecord(value,value?.schemaVersion),
  deserializeProjectRecord: value=>deserializeAuthoritativeRecord(value),
  serializeProjectTaskRecord: authoritativeRecordSerializers.task.serialize,
  deserializeProjectTaskRecord: authoritativeRecordSerializers.task.deserialize,
  serializeProjectRunState: value=>serializeAuthoritativeRecord(value,value?.schemaVersion),
  deserializeProjectRunState: value=>deserializeAuthoritativeRecord(value),
  serializeRunEvent: authoritativeRecordSerializers.event.serialize,
  deserializeRunEvent: authoritativeRecordSerializers.event.deserialize
};
