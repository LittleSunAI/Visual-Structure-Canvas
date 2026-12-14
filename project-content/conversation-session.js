(function(root,factory){const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;else root.ContentConversationSession=api;})(typeof globalThis==="undefined"?this:globalThis,function(){
  "use strict";
  const roles=["advisor","analyst","editor","material-reviewer","implementation-reviewer","executor"];
  const copy=value=>JSON.parse(JSON.stringify(value));

  function receiveDraftPayload(draft){
    const method=draft.method??'file';if(!['file','link'].includes(method))throw Error('Выберите получение файла или сохранение ссылки.');
    const source=draft.source??'url';if(!['url','search'].includes(source))throw Error('Выберите ссылку или поиск.');
    if(!["text","image","audio","video"].includes(draft.type))throw Error("Выберите тип материала.");
    let scope;if(draft.target){const [kind,value,...extra]=draft.target.split(":");if(extra.length||!["task","material","group","new"].includes(kind)||kind==="task"&&value||kind!=="task"&&(!value||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(value)))throw Error("Назначение относится к другой области.");scope=kind==="task"?{kind}:kind==="group"?{kind,groupId:value}:kind==="material"?{kind,materialId:value}:{kind,instructionId:value};}
    if(source==='search'){
      if(typeof draft.query!=='string'||!draft.query.trim()||draft.query.length>4000||draft.query.includes('\0'))throw Error('Укажите поисковый запрос длиной до 4000 символов.');
      return {method,searches:[{query:draft.query,type:draft.type,scope:scope||{kind:'task'}}]};
    }
    if(typeof draft.url!=="string"||draft.url.length>8192||/[\u0000-\u0020\u007f]/u.test(draft.url))throw Error("Укажите HTTP(S) ссылку и тип материала.");
    let url;try{url=new URL(draft.url);}catch{throw Error("Укажите корректную HTTP(S) ссылку.");}
    if(!["http:","https:"].includes(url.protocol)||!url.hostname||url.username||url.password)throw Error("Нужна HTTP(S) ссылка без учётных данных.");
    return {method,items:[{url:url.href,type:draft.type,...(scope?{scope}:{})}]};
  }
  class ConversationSession {
    constructor({api,storage,createId,onChange=()=>{}}) {Object.assign(this,{api,storage,createId,onChange});this.current=null;this.generation=0;this.owners=new Map();}
    key(binding,taskId,role){return `vsc-content-chat-draft:${binding.projectId}:${taskId}:${role}`;}
    valid(owner){return this.current===owner && owner.generation===this.generation;}
    detach(){this.generation++;this.current=null;}
    persist(owner){try{this.storage.setItem(owner.key,JSON.stringify({draft:owner.draft,pending:owner.pendingRequest,discoveryPending:owner.pendingDiscoveryRequest||null,evaluationPending:owner.pendingEvaluationRequest||null,preparationPending:owner.pendingPreparationRequest||null,applicationPending:owner.pendingApplicationRequest||null,acceptancePending:owner.pendingAcceptanceRequest||null,importPending:owner.pendingImportRequest||null,importDraft:owner.importDraft||[],receivePending:owner.pendingReceiveRequest||null,receiveDraft:owner.receiveDraft||{url:"",type:"image",target:""},preparationText:owner.preparationText||"",acceptanceConfirmation:owner.acceptanceConfirmation||null}));}catch{}}
    open(binding,taskId,role="advisor") {
      if(!roles.includes(role))throw new TypeError("Unknown Content conversation role");
      const key=this.key(binding,taskId,role);let owner=this.owners.get(key);
      if(!owner){let saved;try{saved=JSON.parse(this.storage.getItem(key)||"null");}catch{};owner={key,taskId,role,draft:saved?.draft||saved||{text:"",attachments:[]},pendingRequest:saved?.pending||null,pendingDiscoveryRequest:saved?.discoveryPending||null,pendingEvaluationRequest:saved?.evaluationPending||null,pendingPreparationRequest:saved?.preparationPending||null,pendingApplicationRequest:saved?.applicationPending||null,pendingAcceptanceRequest:saved?.acceptancePending||null,pendingImportRequest:saved?.importPending||null,importDraft:saved?.importDraft||[],pendingReceiveRequest:saved?.receivePending||null,receiveDraft:saved?.receiveDraft||{url:"",type:"image",target:""},preparationText:saved?.preparationText||"",acceptanceConfirmation:saved?.acceptanceConfirmation||null,history:null,execution:null,error:null,scrollTop:0};this.owners.set(key,owner);}
      owner.binding={...binding};owner.generation=++this.generation;this.current=owner;this.onChange(owner);void this.refresh(owner);return owner;
    }
    edit(patch,owner=this.current){if(!owner)return;Object.assign(owner.draft,copy(patch));this.persist(owner);}
    refresh(owner=this.current) {
      if(!owner||!this.valid(owner))return Promise.resolve();
      if(owner.reading)return owner.reading;
      const generation=owner.generation,binding={...owner.binding};
      let changed=false;
      owner.reading=Promise.all([this.api.read({type:"conversation",taskId:owner.taskId,role:owner.role,options:{limit:100}},binding),this.api.read({type:"execution",taskId:owner.taskId},binding)]).then(([history,execution])=>{
        if(!this.valid(owner)||owner.generation!==generation)return;
        if(owner.history?.messages.length && history.messages.length){const first=owner.history.messages.findIndex(m=>m.id===history.messages[0].id);if(first>0)history={...history,messages:[...owner.history.messages.slice(0,first),...history.messages],beforeId:owner.history.beforeId};}
        // An unchanged poll must not rebuild the selected task's controls.
        changed=Boolean(owner.error)||JSON.stringify(owner.history)!==JSON.stringify(history)||
          JSON.stringify(owner.execution)!==JSON.stringify(execution);
        owner.history=history;owner.execution=execution;owner.error=null;
      }).catch(error=>{
        if(!this.valid(owner)||owner.generation!==generation)return;
        changed=owner.error?.message!==error.message||owner.error?.code!==error.code;
        owner.error=error;
      }).finally(()=>{
        owner.reading=null;
        if(!this.valid(owner))return;
        if(owner.generation!==generation)void this.refresh(owner);
        else if(changed)this.onChange(owner);
      });return owner.reading;
    }
    async older(owner=this.current){
      if(!owner?.history?.beforeId||!this.valid(owner)||owner.loadingOlder)return;
      const generation=owner.generation,binding={...owner.binding},beforeId=owner.history.beforeId;owner.loadingOlder=true;
      try{const page=await this.api.read({type:"conversation",taskId:owner.taskId,role:owner.role,options:{limit:100,beforeId}},binding);
        if(!this.valid(owner)||owner.generation!==generation)return;
        const seen=new Set(owner.history.messages.map(m=>m.id));owner.history={...owner.history,beforeId:page.beforeId,messages:[...page.messages.filter(m=>!seen.has(m.id)),...owner.history.messages]};
      }catch(error){if(this.valid(owner)&&owner.generation===generation)owner.error=error;}finally{owner.loadingOlder=false;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);}
    }
    analyze(owner=this.current){
      if(!owner||!this.valid(owner)||owner.role!=="analyst")return Promise.reject(Error("Анализ относится к каналу аналитика."));
      if(owner.analyzing)return owner.analyzing;
      const binding={...owner.binding},generation=owner.generation;
      owner.analyzing=(async()=>{
        if(!owner.pendingDiscoveryRequest){
          const detail=await this.api.read({type:"task",taskId:owner.taskId},binding);
          if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или задача изменились; анализ не отправлен.");
          if(!owner.execution?.operations?.discover)throw Error("Анализатор ещё не подключён.");
          if(!detail.task.settings?.analysisTypes?.length)throw Error("Выберите виды содержимого слева.");
          if(detail.operation&&!['completed','cancelled','failed'].includes(detail.operation.status))throw Error("Дождитесь завершения текущей операции или отмените её.");
          owner.pendingDiscoveryRequest={type:"discover",taskId:owner.taskId,commandId:this.createId(),expectedTaskRevision:detail.task.revision,payload:{text:"Найди существующее содержимое выбранных типов. Опиши фактические ограничения анализа; не оценивай качество или баланс и не меняй проект."}};this.persist(owner);
        }
        const request=copy(owner.pendingDiscoveryRequest);
        if(request.type!=="discover"||request.taskId!==owner.taskId||!request.commandId||typeof request.payload?.text!=="string")throw Error("Сохранённый анализ относится к другой задаче. Команда не отправлена.");
        const ack=await this.api.command(request,binding);owner.lastAnalysisAck=ack;
        if(owner.pendingDiscoveryRequest?.commandId===request.commandId)owner.pendingDiscoveryRequest=null;owner.error=null;this.persist(owner);
        // Discussion text/references are independent; Analyze never consumes them.
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.analyzing=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});this.onChange(owner);return owner.analyzing;
    }
    evaluate(payload,owner=this.current){
      if(!owner||!this.valid(owner)||owner.role!=="analyst")return Promise.reject(Error("Оценка относится к каналу аналитика."));
      if(owner.evaluating)return owner.evaluating;
      const binding={...owner.binding},generation=owner.generation;
      owner.evaluating=(async()=>{
        if(!owner.pendingEvaluationRequest){
          if(!["errors","quality","balance"].includes(payload?.kind)||typeof payload?.criteria!=="string")throw Error("Выберите вид оценки и текст критериев.");
          const detail=await this.api.read({type:"task",taskId:owner.taskId},binding);
          if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или задача изменились; оценка не отправлена.");
          if(!owner.execution?.operations?.evaluate)throw Error("Оценка ещё не подключена.");
          if(!detail.task.settings?.analysisTypes?.length)throw Error("Выберите виды содержимого слева.");
          if(detail.operation&&!['completed','cancelled','failed'].includes(detail.operation.status))throw Error("Дождитесь завершения текущей операции или отмените её.");
          const scope=payload.scope||"project";if(!["project","materials"].includes(scope)||payload.materialIds!==undefined||payload.catalogRevision!==undefined)throw Error("Область оценки должна ссылаться на подтверждённый отбор, а не внешние адреса.");
          let selection={};
          if(scope==="materials"){
            const materialIds=detail.task.selectedMaterialIds;
            if(!Array.isArray(materialIds)||!materialIds.length)throw Error("Сначала добавьте материалы в Отобранное.");
            const catalog=await this.api.read({type:"catalog-page",options:{limit:1}},binding);
            if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или задача изменились; оценка не отправлена.");
            if(!Number.isSafeInteger(catalog.revision)||catalog.revision<1)throw Error("Каталог отобранных материалов недоступен.");
            selection={materialIds:[...materialIds],catalogRevision:catalog.revision};
          }
          owner.pendingEvaluationRequest={type:"evaluate",taskId:owner.taskId,commandId:this.createId(),expectedTaskRevision:detail.task.revision,payload:copy({...payload,scope,...selection})};this.persist(owner);
        }
        const request=copy(owner.pendingEvaluationRequest);
        const p=request.payload,selected=p?.scope==="materials"&&Array.isArray(p.materialIds)&&p.materialIds.length&&p.materialIds.every(id=>typeof id==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(id)&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/iu.test(id))&&new Set(p.materialIds).size===p.materialIds.length&&Number.isSafeInteger(p.catalogRevision)&&p.catalogRevision>0,project=p?.scope==="project"&&p.materialIds===undefined&&p.catalogRevision===undefined;
        if(request.type!=="evaluate"||request.taskId!==owner.taskId||!request.commandId||!["errors","quality","balance"].includes(p?.kind)||typeof p.criteria!=="string"||!selected&&!project)throw Error("Сохранённая оценка относится к другой задаче или области. Команда не отправлена.");
        const ack=await this.api.command(request,binding);owner.lastEvaluationAck=ack;
        if(owner.pendingEvaluationRequest?.commandId===request.commandId)owner.pendingEvaluationRequest=null;owner.error=null;this.persist(owner);
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.evaluating=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});this.onChange(owner);return owner.evaluating;
    }

    importMaterials(owner=this.current){
      if(!owner||!this.valid(owner)||owner.role!=="advisor")return Promise.reject(Error("Импорт относится к текущей задаче Советника."));
      if(owner.importing)return owner.importing;
      const binding={...owner.binding},generation=owner.generation;
      owner.importing=(async()=>{
        if(!owner.pendingImportRequest){
          const files=copy(owner.importDraft||[]);
          if(!files.length||files.length>100)throw Error("Выберите от 1 до 100 своих файлов.");
          const detail=await this.api.read({type:'task',taskId:owner.taskId},binding);
          if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или задача изменились; импорт не отправлен.");
          if(!owner.execution?.operations?.import)throw Error("Локальный импорт ещё не подключён.");
          if(detail.operation&&!['completed','cancelled','failed'].includes(detail.operation.status))throw Error("Дождитесь завершения текущей операции или отмените её.");
          owner.pendingImportRequest={type:'import',taskId:owner.taskId,commandId:this.createId(),expectedTaskRevision:detail.task.revision,payload:{files}};this.persist(owner);
        }
        const request=copy(owner.pendingImportRequest);
        if(request.type!=='import'||request.taskId!==owner.taskId||!request.commandId||!Array.isArray(request.payload?.files)||!request.payload.files.length||request.payload.files.length>100||!request.payload.files.every(file=>typeof file.sourcePath==='string'&&['text','image','audio','video'].includes(file.type)))throw Error("Сохранённый импорт относится к другой задаче. Команда не отправлена.");
        const ack=await this.api.command(request,binding);owner.lastImportAck=ack;
        if(JSON.stringify(owner.importDraft)===JSON.stringify(request.payload.files))owner.importDraft=[];
        if(owner.pendingImportRequest?.commandId===request.commandId)owner.pendingImportRequest=null;owner.error=null;this.persist(owner);
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.importing=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});this.onChange(owner);return owner.importing;
    }

    receiveMaterials(owner=this.current){
      if(!owner||!this.valid(owner)||owner.role!=="advisor")return Promise.reject(Error("Получение относится к текущей задаче Советника."));
      if(owner.receiving)return owner.receiving;
      const binding={...owner.binding},generation=owner.generation;
      owner.receiving=(async()=>{
        if(!owner.pendingReceiveRequest){
          const draft=owner.receiveDraft||{},payload=receiveDraftPayload(draft),detail=await this.api.read({type:"task",taskId:owner.taskId},binding);
          if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или задача изменились; получение не отправлено.");
          const capability=payload.searches?owner.execution?.operations?.receive?.search:owner.execution?.operations?.receive;
          if(capability?.[payload.method]!==true)throw Error("Выбранное получение ещё не подключено.");
          if(detail.operation&&!["completed","cancelled","failed"].includes(detail.operation.status))throw Error("Дождитесь завершения текущей операции или отмените её.");
          owner.pendingReceiveRequest={type:"receive",taskId:owner.taskId,commandId:this.createId(),expectedTaskRevision:detail.task.revision,payload};this.persist(owner);
        }
        const request=copy(owner.pendingReceiveRequest);
        const search=Object.hasOwn(request.payload||{},'searches'),items=search?request.payload.searches:request.payload?.items;
        if(request.type!=="receive"||request.taskId!==owner.taskId||!request.commandId||!['file','link'].includes(request.payload?.method)||!Array.isArray(items)||items.length!==1)throw Error("Сохранённое получение относится к другой задаче. Команда не отправлена.");
        const item=items[0],checked=receiveDraftPayload({method:request.payload.method,...(search?{source:'search',query:item.query}:{url:item.url}),type:item.type,target:item.scope?item.scope.kind==="task"?"task":item.scope.kind+":"+(item.scope.materialId||item.scope.groupId||item.scope.instructionId):""});
        if(JSON.stringify(checked)!==JSON.stringify(request.payload))throw Error("Сохранённое получение содержит неподдержанные поля. Команда не отправлена.");
        const ack=await this.api.command(request,binding);owner.lastReceiveAck=ack;
        try{if(JSON.stringify(receiveDraftPayload(owner.receiveDraft||{}))===JSON.stringify(request.payload))owner.receiveDraft={...owner.receiveDraft,...(search?{query:''}:{url:''}),type:item.type,target:'',method:request.payload.method};}catch{}
        if(owner.pendingReceiveRequest?.commandId===request.commandId)owner.pendingReceiveRequest=null;owner.error=null;this.persist(owner);
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.receiving=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});this.onChange(owner);return owner.receiving;
    }
    prepare(text,owner=this.current,{apply=false}={}){
      if(!owner||!this.valid(owner)||owner.role!=="editor")return Promise.reject(Error("Подготовка относится к каналу Редактора."));
      if(owner.preparing)return owner.preparing;
      const binding={...owner.binding},generation=owner.generation;
      owner.preparing=(async()=>{
        if(!owner.pendingPreparationRequest){
          if(typeof text!=="string")throw Error("Поручение подготовки должно быть текстом.");
          const detail=await this.api.read({type:"task",taskId:owner.taskId},binding);
          if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или задача изменились; подготовка не отправлена.");
          const type=apply?"prepare-and-apply":"prepare";if(!owner.execution?.operations?.[type])throw Error("Подготовка ещё не подключена.");
          if(detail.operation&&!['completed','cancelled','failed'].includes(detail.operation.status))throw Error("Дождитесь завершения текущей операции или отмените её.");
          if(!text.trim()&&!detail.instructions?.length&&!detail.task.selectedMaterialIds?.length)throw Error("Добавьте поручение или отберите материалы.");
          owner.pendingPreparationRequest={type,taskId:owner.taskId,commandId:this.createId(),expectedTaskRevision:detail.task.revision,payload:{text}};this.persist(owner);
        }
        const request=copy(owner.pendingPreparationRequest);
        if(!["prepare","prepare-and-apply"].includes(request.type)||request.taskId!==owner.taskId||!request.commandId||typeof request.payload?.text!=="string")throw Error("Сохранённая подготовка относится к другой задаче. Команда не отправлена.");
        const ack=await this.api.command(request,binding);owner.lastPreparationAck=ack;
        if(owner.pendingPreparationRequest?.commandId===request.commandId)owner.pendingPreparationRequest=null;owner.error=null;this.persist(owner);
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.preparing=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});this.onChange(owner);return owner.preparing;
    }
    acceptPrepared(jobIds,owner=this.current){
      if(!owner||!this.valid(owner)||owner.role!=="editor")return Promise.reject(Error("Принятие относится к каналу Редактора."));
      if(owner.accepting)return owner.accepting;
      const binding={...owner.binding},generation=owner.generation;
      owner.accepting=(async()=>{
        if(!owner.pendingAcceptanceRequest){
          const op=owner.execution?.operation;
          const link=op?.type==="prepare-and-apply"?op.preparationBoundaryRef:op?.resultRef;
          if(!link||!(op.type==="prepare"&&op.status==="completed"||op.type==="prepare-and-apply"&&!["cancelled","failed"].includes(op.status)&&!op.pairedAcceptanceRef))throw Error("Сначала завершите подготовку и независимую проверку всего комплекта.");
          if(!Array.isArray(jobIds)||!jobIds.length||new Set(jobIds).size!==jobIds.length||!jobIds.every(id=>typeof id==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(id)))throw Error("Выберите подготовленные материалы.");
          owner.pendingAcceptanceRequest={type:"acceptance",taskId:owner.taskId,operationId:op.id,commandId:this.createId(),resultHash:link.hash,jobIds:copy(jobIds)};this.persist(owner);
        }
        const request=copy(owner.pendingAcceptanceRequest);
        if(request.type!=="acceptance"||request.taskId!==owner.taskId||!request.commandId||typeof request.operationId!=="string"||!/^sha256:[a-f0-9]{64}$/u.test(request.resultHash)||!Array.isArray(request.jobIds)||!request.jobIds.length)throw Error("Сохранённое принятие относится к другой задаче. Команда не отправлена.");
        const ack=await this.api.save(request,binding);owner.lastAcceptanceAck=ack;owner.acceptanceConfirmation={ack,operationId:request.operationId,resultHash:request.resultHash,jobIds:copy(request.jobIds)};
        if(owner.pendingAcceptanceRequest?.commandId===request.commandId)owner.pendingAcceptanceRequest=null;owner.error=null;this.persist(owner);
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.accepting=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});this.onChange(owner);return owner.accepting;
    }
    applyAccepted(owner=this.current){
      if(!owner||!this.valid(owner)||owner.role!=="editor")return Promise.reject(Error("Применение принятого комплекта относится к каналу Редактора."));
      if(owner.applying)return owner.applying;
      const binding={...owner.binding},generation=owner.generation;
      owner.applying=(async()=>{
        if(!owner.pendingApplicationRequest){
          const confirmation=owner.acceptanceConfirmation,ack=confirmation?.ack;
          if(!ack?.recordRef||ack.recordRef.kind!=="accepted"||!/^sha256:[a-f0-9]{64}$/u.test(ack.acceptedSetHash))throw Error("Сначала примите подготовленную версию.");
          const detail=await this.api.read({type:"task",taskId:owner.taskId},binding);
          if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или задача изменились; применение не отправлено.");
          if(!owner.execution?.operations?.apply)throw Error("Применение ещё не подключено.");
          if(detail.operation&&!['completed','cancelled','failed'].includes(detail.operation.status))throw Error("Дождитесь завершения текущей операции или отмените её.");
          owner.pendingApplicationRequest={type:"apply",taskId:owner.taskId,commandId:this.createId(),expectedTaskRevision:detail.task.revision,payload:{acceptedSetRef:copy(ack.recordRef),acceptedSetHash:ack.acceptedSetHash}};this.persist(owner);
        }
        const request=copy(owner.pendingApplicationRequest);
        if(request.type!=="apply"||request.taskId!==owner.taskId||!request.commandId||request.payload?.acceptedSetRef?.kind!=="accepted"||!/^sha256:[a-f0-9]{64}$/u.test(request.payload?.acceptedSetHash))throw Error("Сохранённое применение относится к другой задаче. Команда не отправлена.");
        const ack=await this.api.command(request,binding);owner.lastApplicationAck=ack;
        if(owner.pendingApplicationRequest?.commandId===request.commandId)owner.pendingApplicationRequest=null;owner.error=null;this.persist(owner);
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.applying=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});this.onChange(owner);return owner.applying;
    }
    send(owner=this.current){
      // An evaluation has a separate durable command; chat drafts are kept.
      if(!owner || !this.valid(owner) || !roles.includes(owner.role))return Promise.reject(Error("Отправка этого канала ещё не подключена."));
      if(owner.role==='executor')return Promise.reject(Error('Это просмотр собственных ходов дочернего Внедрения. Поручения применяются через принятый комплект, без отдельного запуска исполнителя.'));
      if(owner.sending)return owner.sending;
      const binding={...owner.binding},generation=owner.generation;
      owner.sending=(async()=>{
        if(!owner.pendingRequest){
          const detail=await this.api.read({type:"task",taskId:owner.taskId},binding);
          if(!this.valid(owner)||owner.generation!==generation)throw Error("Проект или канал изменился; сообщение осталось в черновике.");
          if(!owner.draft.text?.trim())throw Error("Напишите сообщение.");
          owner.pendingRequest={type:"discuss",taskId:owner.taskId,commandId:this.createId(),expectedTaskRevision:detail.task.revision,payload:{...(owner.role!=="advisor"?{role:owner.role}:{}),text:owner.draft.text,attachments:copy(owner.draft.attachments||[])}};this.persist(owner);
        }
        const request=copy(owner.pendingRequest),sent={text:request.payload.text,attachments:request.payload.attachments||[]};
        if(request.taskId!==owner.taskId || request.type!=="discuss" || (request.payload.role||"advisor")!==owner.role || !request.commandId || typeof request.payload.text!=="string")throw Error("Сохранённая отправка относится к другой задаче. Черновик сохранён.");
        const ack=await this.api.command(request,binding);owner.lastAck=ack;
        // Exact retry ACK removes only the matching submitted draft. New edits,
        // attachments and another visible owner remain intact.
        if(JSON.stringify({text:owner.draft.text,attachments:owner.draft.attachments||[]})===JSON.stringify(sent)){owner.draft.text="";owner.draft.attachments=[];}
        if(owner.pendingRequest?.commandId===request.commandId)owner.pendingRequest=null;owner.error=null;this.persist(owner);
        if(this.valid(owner)&&owner.generation===generation)await this.refresh(owner);return ack;
      })().catch(error=>{owner.error=error;this.persist(owner);throw error;}).finally(()=>{owner.sending=null;if(this.valid(owner)&&owner.generation===generation)this.onChange(owner);});
      this.onChange(owner);return owner.sending;
    }
  }
  return {ConversationSession,roles};
});
