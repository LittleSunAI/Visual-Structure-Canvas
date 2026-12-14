"use strict";
const crypto=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {failureState}=require("./turn-state");
const {ORDINARY_TURN_INSTRUCTIONS,assertPermissionProfile}=require("../codex/chat-service");
const {instructionDeliveryReceipt,INSTRUCTION_SCOPES}=require("../codex/instruction-scope");
const failure=(code,message)=>Object.assign(new Error(message),{code});
const DIRECT_INSTRUCTIONS=require("./instructions").roleText("analyst-direct",{ordinaryBase:ORDINARY_TURN_INSTRUCTIONS});
const DIRECT_TOOLS=[{type:"namespace",name:"advisor_direct",description:"Адресные вопросы и результат текущего прямого поручения.",tools:[
  {type:"function",name:"read_context",description:"Прочитать подтверждённый Canvas режим и разрешения этого чата. Ничего не запускает и не меняет.",inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {type:"function",name:"ask_question",description:"Сохранить блокирующий вопрос этого поручения и закончить ход в ожидании ответа.",inputSchema:{type:"object",additionalProperties:false,properties:{prompt:{type:"string"},options:{type:"array",items:{type:"string"}},recommendation:{type:"string"}},required:["prompt"]}},
  {type:"function",name:"complete",description:"Зарегистрировать фактический итог после выполнения и проверок. Пути файлов относительны выбранному проекту.",inputSchema:{type:"object",additionalProperties:false,properties:{summary:{type:"string"},files:{type:"array",items:{type:"string"}},checks:{type:"array",items:{type:"string"}}},required:["summary","files","checks"]}}
]}];
const validateDirectArguments=require("./tool-arguments").createToolArgumentValidator(DIRECT_TOOLS[0].tools,{unknownCode:"ADVISOR_DIRECT_TOOL_UNKNOWN"});
class AdvisorDirectService{
  constructor({runtime}){this.runtime=runtime;this.threads=new Map();}
  async initialize(){for(const item of (await this.runtime.documents.get("assignments")).entries)if(item.directToolsAvailable&&item.threadId){this.threads.set(item.threadId,item.id);if(item.mode==="direct"&&item.state==="waiting"&&item.pendingQuestion?.status==="open")await this.finishTurn(item,item.turnId,item.result||"");}}
  source(entry,question=entry.pendingQuestion){return `direct:${entry.id}:question:${question.questionId}:${question.questionRevision}`;}
  handleNotification(message){const params=message?.params||{},id=this.threads.get(params.threadId);if(message?.method!=="turn/completed"||!id||this.runtime.analysis.active.has(id))return;void this.runtime.analysis.entry(id).then(entry=>{if(entry.turnId===params.turn?.id||entry.turnId===params.turnId)return this.runtime.analysis.read(id);}).catch(()=>{});}
  async begin({assignmentId,request,questionMode="ask_user",approved=false,acceptOnly=false}={}){
    if(approved!==true)throw failure("ADVISOR_DIRECT_NOT_APPROVED","Нужно явное поручение выполнить работу напрямую через Аналитика.");
    if(!["ask_user","advisor_answers"].includes(questionMode)||!String(request||"").trim())throw failure("ADVISOR_DIRECT_INVALID","Нужны поручение и выбор отвечающего на вопросы.");
    return this.runtime.analysis.serialize(assignmentId,async()=>{
      const entry=await this.runtime.analysis.entry(assignmentId);if(!entry.projectId||!entry.threadId)throw failure("ADVISOR_DIRECT_PROJECT_REQUIRED","Нужен связанный чат Аналитика открытого проекта.");
      if(entry.diagnosticSource)throw failure("ADVISOR_DIRECT_DIAGNOSTIC_ONLY","Диагностическое поручение читает только снимок ошибки. Для изменения проекта подготовьте отдельное обычное поручение.");
      if(!entry.directToolsAvailable)throw failure("ADVISOR_DIRECT_CATALOG_MISSING","Этот старый чат создан без ручек прямого выполнения. Для прямого пути нужен новый Аналитик; старый чат сохраняется.");
      await this.runtime.analysis.project(entry.projectId);
      if(this.runtime.analysis.active.has(entry.id)||["starting","running","preparing","unconfirmed"].includes(entry.state))throw failure("ADVISOR_DIRECT_BUSY","Сначала дождитесь подтверждённого окончания текущего хода Аналитика.");
      if(entry.mode==="direct")throw failure("ADVISOR_DIRECT_ALREADY_STARTED","Прямое поручение уже создано. Продолжите его адресный чат.");
      const pending=await this.runtime.analysis.save({...entry,mode:"direct",questionMode,state:"preparing",turnId:null,directRequest:String(request).trim(),completionCandidate:null,pendingQuestion:null});this.threads.set(entry.threadId,entry.id);
      try{return this.runtime.analysis.receipt(await this.runtime.analysis.launch(pending,String(request).trim(),{newThread:false,acceptOnly}));}
      catch(error){await this.runtime.analysis.save({...await this.runtime.analysis.entry(entry.id),state:String(error.code||"").startsWith("managed_permission_")?"paused":failureState(error),error:error.message});throw error;}
    });
  }
  async confirmation(entry,policy,response,instructions){
    assertPermissionProfile(response,policy.permissionProfileId,policy.cwd,policy.permissionRuntimeWorkspaceRoots);
    return instructionDeliveryReceipt({scope:INSTRUCTION_SCOPES.ORDINARY_PROJECT,ownerKind:"advisor-direct",ownerId:entry.id,role:"advisor-analyst",mode:"direct",developerInstructions:instructions,requestedModelId:entry.modelId,resolvedModelId:response.model||entry.modelId,requestedReasoningEffort:entry.reasoningEffort,resolvedReasoningEffort:entry.reasoningEffort,accessMode:"workspaceWrite",workingRoot:entry.projectRoot,policy,permissionConfirmation:response});
  }
  handleServerRequest(request){
    if(request?.method!=="item/tool/call")return false;const params=request.params||{},id=this.threads.get(params.threadId);if(params.namespace!=="advisor_direct"||!id)return false;
    const rpc=this.runtime.connectionService.getRpc();void this.tool(id,params).then(value=>rpc.respond(request.id,{success:true,contentItems:[{type:"inputText",text:JSON.stringify(value)}]})).catch(error=>rpc.respond(request.id,{success:false,contentItems:[{type:"inputText",text:JSON.stringify({code:error.code||"ADVISOR_DIRECT_TOOL_FAILED",message:error.message})}]}));return true;
  }
  async tool(id,params){
    const entry=await this.runtime.analysis.entry(id),active=this.runtime.analysis.active.get(id);
    try{this.runtime.analysis.assertToolFrame(id,params,active);}catch{throw failure("ADVISOR_DIRECT_STALE","Инструмент не относится к текущему ходу прямого поручения.");}
    if(params.namespace!=="advisor_direct")throw failure("ADVISOR_DIRECT_TOOL_UNKNOWN","Неизвестный инструмент прямого поручения.");
    const args=validateDirectArguments(params.tool,params.arguments);
    if(params.tool==="read_context")return {mode:entry.mode==="direct"?"direct":"research",projectRoot:entry.projectRoot,request:entry.directRequest||entry.description,permissionConfirmation:entry.instructionDelivery||null};
    if(entry.mode!=="direct"||params.namespace!=="advisor_direct"||!active||active.threadId!==params.threadId||!params.turnId||active.turnId!==params.turnId)throw failure("ADVISOR_DIRECT_STALE","Инструмент не относится к текущему ходу прямого поручения.");
    await this.runtime.analysis.project(entry.projectId);this.runtime.analysis.assertToolFrame(id,params,active);
    if(params.tool==="ask_question"){
      const prompt=String(args.prompt||"").trim(),options=args.options||[];if(!prompt||prompt.length>6000||!Array.isArray(options)||options.length>8||options.some(value=>typeof value!=="string"||value.length>1000))throw failure("ADVISOR_DIRECT_QUESTION_INVALID","Нужен короткий понятный вопрос.");
      if(entry.pendingQuestion?.status==="open")return {saved:true,questionId:entry.pendingQuestion.questionId,questionRevision:entry.pendingQuestion.questionRevision};
      const question={questionId:crypto.randomUUID(),questionRevision:1,originTurnId:active.turnId,prompt,options:options.map((label,index)=>({id:String(index+1),label})),recommendation:String(args.recommendation||"").slice(0,2000),status:"open"};
      const saved=await this.runtime.analysis.updateTurn(id,active.threadId,active.turnId,current=>({...current,pendingQuestion:question,completionCandidate:null}),{assertCurrent:()=>this.runtime.analysis.assertToolFrame(id,params,active)});if(saved.turnId!==active.turnId)throw failure("ADVISOR_DIRECT_STALE","Инструмент не относится к текущему ходу прямого поручения.");return {saved:true,questionId:question.questionId,questionRevision:1,waitForAnswer:true};
    }
    if(params.tool==="complete"){
      if(entry.pendingQuestion?.status==="open")throw failure("ADVISOR_DIRECT_QUESTION_OPEN","Сначала получите ответ на открытый вопрос.");
      if(!String(args.summary||"").trim()||String(args.summary).length>6000||!Array.isArray(args.files)||args.files.length>100||!Array.isArray(args.checks)||args.checks.length>30||args.checks.some(value=>typeof value!=="string"||value.length>2000))throw failure("ADVISOR_DIRECT_RESULT_INVALID","Нужен краткий итог с файлами и проверками.");
      const artifacts=[];for(const relative of args.files){if(typeof relative!=="string"||path.isAbsolute(relative))throw failure("ADVISOR_DIRECT_FILE_INVALID","Путь результата должен быть относительным.");const file=path.resolve(entry.projectRoot,relative),back=path.relative(entry.projectRoot,file);if(!back||back.startsWith("..")||path.isAbsolute(back))throw failure("ADVISOR_DIRECT_FILE_INVALID","Файл результата находится вне проекта.");const real=await fs.realpath(file),realBack=path.relative(await fs.realpath(entry.projectRoot),real);if(realBack.startsWith("..")||path.isAbsolute(realBack))throw failure("ADVISOR_DIRECT_FILE_INVALID","Файл результата ссылается за пределы проекта.");const stat=await fs.stat(real);if(!stat.isFile())throw failure("ADVISOR_DIRECT_FILE_INVALID","Результат должен указывать файл.");artifacts.push({relativePath:back,size:stat.size,sha256:crypto.createHash("sha256").update(await fs.readFile(real)).digest("hex")});}
      const saved=await this.runtime.analysis.updateTurn(id,active.threadId,active.turnId,current=>({...current,completionCandidate:{turnId:active.turnId,summary:String(args.summary),artifacts,verificationReports:args.checks}}),{assertCurrent:()=>this.runtime.analysis.assertToolFrame(id,params,active)});if(saved.turnId!==active.turnId)throw failure("ADVISOR_DIRECT_STALE","Инструмент не относится к текущему ходу прямого поручения.");return {registered:true,completionAfterTurn:true};
    }
    throw failure("ADVISOR_DIRECT_TOOL_UNKNOWN","Неизвестный инструмент прямого поручения.");
  }
  async finishTurn(entry,turnId,result){
    let next={...entry,result,error:null};
    if(entry.pendingQuestion?.status==="open"){
      next.state="waiting";await this.runtime.analysis.save(next);await this.runtime.activityQueue.insert({sourceId:this.source(next),source:"advisor-direct",type:"question",priority:"high",assignmentId:entry.id,projectId:entry.projectId,workItemId:entry.workItemId||null,questionId:entry.pendingQuestion.questionId,questionRevision:entry.pendingQuestion.questionRevision,text:entry.pendingQuestion.prompt});
    }else if(entry.completionCandidate?.turnId===turnId){
      next.state="completed";next.directResult=entry.completionCandidate;await this.runtime.analysis.save(next);await this.runtime.activityQueue.insert({sourceId:`direct:${entry.id}:completed:${turnId}`,source:"advisor-direct",type:"completed",priority:"normal",assignmentId:entry.id,projectId:entry.projectId,text:entry.completionCandidate.summary});
    }else{next.state="needs-continuation";await this.runtime.analysis.save(next);}
    this.runtime.publish();return next;
  }
  async answer({assignmentId,questionId,questionRevision,answer,approved=false,acceptOnly=false}={}){
    if(typeof approved!=="boolean")throw failure("ADVISOR_ANSWER_INVALID","Подтверждение ответа должно быть логическим значением.");
    return this.runtime.analysis.serialize(assignmentId,async()=>{
      let entry=await this.runtime.analysis.entry(assignmentId),question=entry.pendingQuestion;const text=String(answer||"").trim();
      if(entry.mode!=="direct"||!question||question.questionId!==questionId||question.questionRevision!==questionRevision)throw failure("ADVISOR_QUESTION_STALE","Этот вопрос больше не ожидает ответа.");
      if(question.status==="answered"){if(question.answer!==text)throw failure("ADVISOR_ANSWER_CONFLICT","Этот вопрос уже получил другой ответ.");return {answered:true,reconciled:true,answerAuthor:question.answerAuthor||entry.answerReceipt?.answerAuthor||null,assignmentId:entry.id,turnId:question.answerTurnId};}
      if(question.status!=="open"||entry.answerReceipt?.phase==="unconfirmed")throw failure("ADVISOR_ANSWER_UNCONFIRMED","Сначала восстановите подтверждение прежнего ответа; повторный ход не запускается.");
      if(!approved&&entry.questionMode!=="advisor_answers")throw failure("ADVISOR_USER_ANSWER_REQUIRED","На этот вопрос отвечает пользователь.");
      if(!text||text.length>6000)throw failure("ADVISOR_ANSWER_INVALID","Нужен короткий ответ.");if(this.runtime.analysis.active.has(entry.id))throw failure("ADVISOR_DIRECT_BUSY","Аналитик ещё заканчивает ход с вопросом.");
      await this.runtime.analysis.project(entry.projectId);const sourceId=this.source(entry),answerAuthor=approved?"user":"assistant",receipt={questionId,questionRevision,text,answerAuthor,phase:"preparing"};
      await this.runtime.analysis.save({...entry,pendingQuestion:{...question,status:"answering",answer:text,answerAuthor},answerReceipt:receipt});
      try{const sent=await this.runtime.analysis._followup({assignmentId:entry.id,text:`${approved?"Ответ пользователя":"Самостоятельный ответ Ассистента"} на вопрос ${questionId}: ${text}`,acceptOnly});entry=await this.runtime.analysis.entry(entry.id);await this.runtime.analysis.save({...entry,pendingQuestion:entry.pendingQuestion?.questionId===questionId?{...entry.pendingQuestion,status:"answered",answerTurnId:sent.turnId}:entry.pendingQuestion,answerReceipt:{...receipt,phase:"accepted",turnId:sent.turnId}});await this.runtime.activityQueue.resolve(sourceId);return {answered:true,answerAuthor,assignmentId:entry.id,threadId:sent.threadId,turnId:sent.turnId,state:sent.state};}
      catch(error){entry=await this.runtime.analysis.entry(entry.id);await this.runtime.analysis.save({...entry,answerReceipt:{...receipt,phase:"unconfirmed"},error:error.message});throw error;}
    });
  }
}
module.exports={AdvisorDirectService,DIRECT_INSTRUCTIONS,DIRECT_TOOLS};
