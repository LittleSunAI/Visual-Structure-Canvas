"use strict";

const RESULT_SCHEMAS = Object.freeze({
  projectThinker: Object.freeze({
    type:"object",additionalProperties:false,required:["outcome","summary","reason","question"],
    properties:{outcome:{enum:["complete","continue","ask"]},summary:{type:["string","null"]},reason:{type:["string","null"]},question:{anyOf:[{type:"null"},{type:"object",additionalProperties:false,required:["kind","prompt","options","recommendedOptionId","recommendationReason"],properties:{kind:{enum:["input","choice"]},prompt:{type:"string"},options:{type:"array",items:{type:"object",additionalProperties:false,required:["id","label","how","pros","cons","consequences"],properties:{id:{type:"string"},label:{type:"string"},how:{type:["string","null"]},pros:{type:"array",items:{type:"string"}},cons:{type:"array",items:{type:"string"}},consequences:{type:"array",items:{type:"string"}}}}},recommendedOptionId:{type:["string","null"]},recommendationReason:{type:["string","null"]}}}]}}
  }),
  executor: Object.freeze({
    type:"object", additionalProperties:false, required:["outcome","summary","reason"],
    properties:{outcome:{enum:["complete","continue"]},summary:{type:["string","null"]},reason:{type:["string","null"]}}
  }),
  workAuthor: Object.freeze({
    type:"object", additionalProperties:false, required:["outcome","summary","reason"],
    properties:{outcome:{enum:["complete","continue"]},summary:{type:["string","null"]},reason:{type:["string","null"]}}
  }),
  workCheck: Object.freeze({
    type:"object", additionalProperties:false, required:["verdict","issues","evidence","reason"],
    properties:{verdict:{enum:["pass","revise"],description:"pass only when there are no unresolved issues; otherwise revise"},issues:{type:"array",description:"Must be [] when verdict is pass. Every actual issue requires verdict revise.",items:{type:"object",additionalProperties:false,required:["problem","expected","evidence","scope"],properties:{problem:{type:"string"},expected:{type:["string","null"]},evidence:{type:["string","null"]},scope:{type:["string","null"]}}}},evidence:{type:["string","null"]},reason:{type:["string","null"]}}
  }),
  workCheckAndFix: Object.freeze({
    type:"object", additionalProperties:false, required:["outcome","summary","issues","evidence","reason"],
    properties:{outcome:{enum:["clean","fixed","revise"]},summary:{type:["string","null"]},issues:{type:"array",items:{type:"object",additionalProperties:false,required:["problem","expected","evidence","scope"],properties:{problem:{type:"string"},expected:{type:["string","null"]},evidence:{type:["string","null"]},scope:{type:["string","null"]}}}},evidence:{type:["string","null"]},reason:{type:["string","null"]}}
  }),
  author: Object.freeze({
    type:"object", additionalProperties:false,
    required:["outcome","summary","reason"],
    properties:{outcome:{enum:["complete","blocked"]},summary:{type:"string"},reason:{type:"string"}}
  }),
  thinker: Object.freeze({
    type:"object", additionalProperties:false,
    required:["outcome","summary","question","reason"],
    properties:{
      outcome:{enum:["complete","ask","blocked"]}, summary:{type:"string"}, reason:{type:"string"},
      question:{anyOf:[{type:"null"},{type:"object",additionalProperties:false,
        required:["kind","prompt","options","recommendedOptionId","recommendationReason"],
        properties:{kind:{enum:["input","choice"]},prompt:{type:"string",minLength:1},
          options:{type:"array",items:{type:"object",additionalProperties:false,
            required:["id","label","how","pros","cons","consequences"],
            properties:{id:{type:"string",minLength:1},label:{type:"string",minLength:1},how:{type:"string",minLength:1},
              pros:{type:"array",items:{type:"string"}},cons:{type:"array",items:{type:"string"}},consequences:{type:"array",items:{type:"string"}}}}},
          recommendedOptionId:{type:["string","null"]},recommendationReason:{type:"string"}}}]}
    }
  }),
  check: Object.freeze({
    type:"object", additionalProperties:false,
    required:["verdict","issues","evidence","reason"],
    properties:{verdict:{enum:["pass","revise","blocked"]},
      issues:{type:"array",items:{type:"object",additionalProperties:false,required:["problem","expected","evidence"],
        properties:{problem:{type:"string",minLength:1},expected:{type:"string",minLength:1},evidence:{type:"string",minLength:1}}}},
      evidence:{type:"string"},reason:{type:"string"}}
  }),
  checkAndFix: Object.freeze({
    type:"object", additionalProperties:false,
    required:["outcome","summary","evidence","reason"],
    properties:{outcome:{enum:["clean","fixed","blocked"]},summary:{type:"string"},evidence:{type:"string"},reason:{type:"string"}}
  })
});

const ADVISOR_DIALOGUE_SCHEMA=Object.freeze({
  type:"object",additionalProperties:false,
  required:["message","documentUpdates","attachmentUpdates"],
  properties:{
    message:{type:"string",minLength:1},
    documentUpdates:{type:"array",maxItems:3,items:{type:"object",additionalProperties:false,
      required:["document","content"],properties:{
        document:{enum:["USER_CONTEXT.md","AGREEMENTS.md","CURRENT_TASK.json"]},
        content:{type:"string"}
      }}}
    ,attachmentUpdates:{type:"array",maxItems:32,items:{type:"object",additionalProperties:false,
      required:["attachmentId","content"],properties:{attachmentId:{type:"string",minLength:1},content:{type:"string",minLength:1}}
    }}
  }
});

function resultError(message) {
  const error = new Error(message);
  error.code = "PROJECT_MODEL_RESULT_INVALID";
  return error;
}

function object(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw resultError(`${label} must be an object.`);
  const expected = [...fields].sort();
  const actual = Object.keys(value).sort();
  if (expected.length !== actual.length || expected.some((field,index) => field !== actual[index])) {
    throw resultError(`${label} must contain exactly ${fields.join(", ")}.`);
  }
}

function text(value, label, {required = false} = {}) {
  if (typeof value !== "string" || (required && !value.trim())) throw resultError(`${label} must be ${required ? "a non-empty" : "a"} string.`);
}

function validateQuestion(value) {
  object(value,["kind","prompt","options","recommendedOptionId","recommendationReason"],"question");
  if (!['input','choice'].includes(value.kind)) throw resultError("question.kind must be input or choice.");
  text(value.prompt,"question.prompt",{required:true});
  if (!Array.isArray(value.options)) throw resultError("question.options must be an array.");
  text(value.recommendationReason,"question.recommendationReason");
  if (value.kind === "input") {
    value.options=[];
    value.recommendedOptionId=null;
    value.recommendationReason="";
    return;
  }
  if (value.options.length < 2) throw resultError("A choice question requires at least two options.");
  const ids = new Set();
  for (const [index, option] of value.options.entries()) {
    object(option,["id","label","how","pros","cons","consequences"],`question.options[${index}]`);
    for (const field of ["id","label","how"]) text(option[field],`question.options[${index}].${field}`,{required:true});
    for (const field of ["pros","cons","consequences"]) {
      if (!Array.isArray(option[field]) || option[field].some(item => typeof item !== "string")) throw resultError(`question.options[${index}].${field} must be a string array.`);
    }
    if (ids.has(option.id)) throw resultError(`Duplicate question option ${option.id}.`);
    ids.add(option.id);
  }
  if (value.recommendedOptionId === null) {
    text(value.recommendationReason,"question.recommendationReason");
    return;
  }
  text(value.recommendedOptionId,"question.recommendedOptionId",{required:true});
  if (!ids.has(value.recommendedOptionId)) throw resultError("recommendedOptionId must reference an option.");
  text(value.recommendationReason,"question.recommendationReason",{required:true});
}

function validateModelResult(kind, value) {
  if (["projectThinker","executor","workAuthor","workCheck","workCheckAndFix"].includes(kind)) {
    if(!value||typeof value!=="object"||Array.isArray(value))throw resultError("Project role result must be an object.");
    const status=kind==="workCheck"?value.verdict:value.outcome;
    const allowed=kind==="projectThinker"?["complete","continue","ask"]:kind==="workCheck"?["pass","revise"]:kind==="workCheckAndFix"?["clean","fixed","revise"]:["complete","continue"];
    if(!allowed.includes(status))throw resultError(`Invalid ${kind} result.`);
    if(value.summary!=null)text(value.summary,`${kind}.summary`);
    if(value.reason!=null)text(value.reason,`${kind}.reason`);
    if(value.evidence!=null)text(value.evidence,`${kind}.evidence`);
    if(kind==="projectThinker"&&status==="ask"){
      if(!value.question||typeof value.question!=="object"||Array.isArray(value.question))throw resultError("A question is required.");
      if(!["input","choice"].includes(value.question.kind))throw resultError("Invalid question kind.");
      text(value.question.prompt,"question.prompt",{required:true});
      if(value.question.kind==="choice"&&(!Array.isArray(value.question.options)||value.question.options.length<2))throw resultError("A choice requires options.");
    }
    if(status==="revise"){
      if(!Array.isArray(value.issues)||!value.issues.length)throw resultError(`${kind} revise requires issues.`);
      for(const issue of value.issues){if(!issue||typeof issue!=="object"||Array.isArray(issue))throw resultError("Issue must be an object.");text(issue.problem,"issue.problem",{required:true});for(const field of ["expected","evidence","scope"])if(issue[field]!=null)text(issue[field],`issue.${field}`);}
    }
    if(kind==="workCheck"&&status==="pass"&&Array.isArray(value.issues)&&value.issues.length)throw resultError("A pass answer cannot contain issues. Return pass with issues=[] for observations, or revise for a required correction.");
    return JSON.parse(JSON.stringify(value));
  }
  if (kind === "author") {
    object(value,["outcome","summary","reason"],"AuthorResult");
    if (!['complete','blocked'].includes(value.outcome)) throw resultError("AuthorResult.outcome is invalid.");
    text(value.summary,"AuthorResult.summary",{required:value.outcome === "complete"});
    text(value.reason,"AuthorResult.reason",{required:value.outcome === "blocked"});
  } else if (kind === "thinker") {
    object(value,["outcome","summary","question","reason"],"ThinkerResult");
    if (!['complete','ask','blocked'].includes(value.outcome)) throw resultError("ThinkerResult.outcome is invalid.");
    text(value.summary,"ThinkerResult.summary",{required:value.outcome !== "blocked"});
    text(value.reason,"ThinkerResult.reason",{required:value.outcome === "blocked"});
    if (value.outcome === "ask") validateQuestion(value.question);
    else value.question=null;
  } else if (kind === "check") {
    object(value,["verdict","issues","evidence","reason"],"CheckResult");
    if (!['pass','revise','blocked'].includes(value.verdict)) throw resultError("CheckResult.verdict is invalid.");
    if (!Array.isArray(value.issues)) throw resultError("CheckResult.issues must be an array.");
    text(value.evidence,"CheckResult.evidence",{required:value.verdict === "pass"});
    text(value.reason,"CheckResult.reason",{required:value.verdict === "blocked"});
    if (value.verdict === "pass" && value.issues.length) throw resultError("CheckResult pass requires empty issues.");
    if (value.verdict === "revise" && !value.issues.length) throw resultError("CheckResult revise requires issues.");
    value.issues.forEach((issue,index) => {
      object(issue,["problem","expected","evidence"],`CheckResult.issues[${index}]`);
      for (const field of ["problem","expected","evidence"]) text(issue[field],`CheckResult.issues[${index}].${field}`,{required:true});
    });
  } else if (kind === "checkAndFix") {
    object(value,["outcome","summary","evidence","reason"],"CheckAndFixResult");
    if (!['clean','fixed','blocked'].includes(value.outcome)) throw resultError("CheckAndFixResult.outcome is invalid.");
    text(value.summary,"CheckAndFixResult.summary",{required:value.outcome !== "blocked"});
    text(value.evidence,"CheckAndFixResult.evidence",{required:value.outcome !== "blocked"});
    text(value.reason,"CheckAndFixResult.reason",{required:value.outcome === "blocked"});
  } else throw resultError(`Unknown model result kind ${kind}.`);
  return JSON.parse(JSON.stringify(value));
}

function validateAdvisorDialogue(value){
  object(value,["message","documentUpdates","attachmentUpdates"],"AdvisorDialogueResult");
  text(value.message,"AdvisorDialogueResult.message",{required:true});
  if(!Array.isArray(value.documentUpdates)||value.documentUpdates.length>3)throw resultError("AdvisorDialogueResult.documentUpdates must contain at most three updates.");
  const seen=new Set();
  for(const [index,update] of value.documentUpdates.entries()){
    object(update,["document","content"],`AdvisorDialogueResult.documentUpdates[${index}]`);
    if(!["USER_CONTEXT.md","AGREEMENTS.md","CURRENT_TASK.json"].includes(update.document))throw resultError(`AdvisorDialogueResult.documentUpdates[${index}].document is invalid.`);
    if(seen.has(update.document))throw resultError(`AdvisorDialogueResult contains duplicate update for ${update.document}.`);
    seen.add(update.document);text(update.content,`AdvisorDialogueResult.documentUpdates[${index}].content`);
    if(Buffer.byteLength(update.content,"utf8")>2*1024*1024)throw resultError(`AdvisorDialogueResult.documentUpdates[${index}].content is too large.`);
  }
  if(!Array.isArray(value.attachmentUpdates)||value.attachmentUpdates.length>32)throw resultError("AdvisorDialogueResult.attachmentUpdates must contain at most 32 updates.");
  const attachmentIds=new Set();
  for(const [index,update] of value.attachmentUpdates.entries()){
    object(update,["attachmentId","content"],`AdvisorDialogueResult.attachmentUpdates[${index}]`);
    text(update.attachmentId,`AdvisorDialogueResult.attachmentUpdates[${index}].attachmentId`,{required:true});text(update.content,`AdvisorDialogueResult.attachmentUpdates[${index}].content`,{required:true});
    if(attachmentIds.has(update.attachmentId))throw resultError(`AdvisorDialogueResult contains duplicate attachment update for ${update.attachmentId}.`);attachmentIds.add(update.attachmentId);
    if(Buffer.byteLength(update.content,"utf8")>8*1024*1024)throw resultError(`AdvisorDialogueResult.attachmentUpdates[${index}].content is too large.`);
  }
  return JSON.parse(JSON.stringify(value));
}

function reducerResult(kind, value, rawResultRef=null) {
  const valid = validateModelResult(kind,value);
  if(kind==="projectThinker"){
    let question=null;
    if(valid.outcome==="ask"){
      const source=valid.question,options=source.kind==="choice"?(source.options||[]).map(option=>({id:option.id,label:option.label,how:option.how||option.label,pros:option.pros||[],cons:option.cons||[],consequences:option.consequences||[]})):[];
      question={kind:source.kind,prompt:source.prompt,options,recommendedOptionId:source.kind==="choice"?(source.recommendedOptionId||null):null,recommendationReason:source.recommendationReason||""};
    }
    return {schemaVersion:"ThinkerResult.v1",status:valid.outcome,summary:valid.summary||valid.reason||"Работа продолжается.",question,reason:valid.reason||""};
  }
  if(kind==="executor")return {schemaVersion:"AuthorResult.v1",status:valid.outcome,summary:valid.summary||valid.reason||"Работа продолжается.",reason:valid.reason||""};
  if(kind==="workAuthor")return {schemaVersion:"ThinkerResult.v1",status:valid.outcome,summary:valid.summary||valid.reason||"Работа продолжается.",question:null,reason:valid.reason||""};
  if(kind==="workCheck"||kind==="workCheckAndFix"){
    const status=kind==="workCheck"?valid.verdict:valid.outcome;
    const evidence=rawResultRef||valid.evidence||"";
    const issues=(valid.issues||[]).map(issue=>({problem:issue.problem,expected:issue.expected||issue.problem,evidence:rawResultRef||issue.evidence||"",...(issue.scope?{scope:issue.scope}:{})}));
    if(kind==="workCheck")return {schemaVersion:"CheckResult.v1",status,issues,evidence:evidence?[evidence]:[],reason:valid.reason||""};
    return {schemaVersion:"CheckAndFixResult.v1",status,summary:valid.summary||valid.reason||"Проверка завершена.",issues,evidence:evidence?[evidence]:[],reason:valid.reason||""};
  }
  if (kind === "author") return {schemaVersion:"AuthorResult.v1",status:valid.outcome,summary:valid.summary,reason:valid.reason};
  if (kind === "thinker") return {schemaVersion:"ThinkerResult.v1",status:valid.outcome,summary:valid.summary,question:valid.question,reason:valid.reason};
  if (kind === "check") return {schemaVersion:"CheckResult.v1",status:valid.verdict,issues:valid.issues,evidence:valid.evidence ? [valid.evidence] : [],reason:valid.reason};
  return {schemaVersion:"CheckAndFixResult.v1",status:valid.outcome,summary:valid.summary,evidence:valid.evidence ? [valid.evidence] : [],reason:valid.reason};
}

module.exports = {RESULT_SCHEMAS,ADVISOR_DIALOGUE_SCHEMA,reducerResult,validateModelResult,validateAdvisorDialogue};
