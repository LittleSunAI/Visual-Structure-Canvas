/* Read-only worker observations. Never opens/resumes a Codex thread or sends a turn. */
(function(){
  'use strict';
  const bindings=new WeakMap();
  function localize(scope){const i18n=window.CanvasI18n;if(!scope||!i18n?.getState().applied)return;for(const node of scope.querySelectorAll('[data-workflow-worker-text]')){if(node.closest?.('.workflow-worker-response-body'))continue;const key=node.dataset.workflowWorkerText,args=JSON.parse(node.dataset.workflowWorkerArgs||'{}');let previous=bindings.get(node);if(previous?.key!==key){previous?.dispose();previous={key,args};bindings.set(node,previous);previous.dispose=i18n.bind(node,key,{args:()=>previous.args});}else{previous.args=args;node.textContent=i18n.t(key,args);}}for(const node of scope.querySelectorAll('[data-workflow-worker-refresh]')){i18n.bind(node,'workflow.worker.refresh',{attribute:'title'});i18n.bind(node,'workflow.worker.refresh',{attribute:'aria-label'});}}
  function create({api,getContext,onChange,roleLabel,stateLabel=value=>value,markdown,escapeHtml}){
    const esc=escapeHtml,selections=new Map();let serial=0,active=null;
    const caption=(id,fallback,args={})=>'<span data-workflow-worker-text="workflow.worker.'+id+'" data-workflow-worker-args="'+esc(JSON.stringify(args))+'">'+esc(fallback)+'</span>';
    const stateCaption=value=>window.ProjectUILabels?.valueKey?.(value)?'<span data-workflow-worker-text="'+esc(window.ProjectUILabels.valueKey(value))+'">'+esc(stateLabel(value))+'</span>':esc(stateLabel(value));
    const scope=c=>JSON.stringify([c.projectId,c.nativeProjectId,c.taskId,c.runId]);
    function selection(c){
      const key=scope(c);let value=selections.get(key);if(!value){value={role:null,workItemId:null,threadId:null};selections.set(key,value);if(selections.size>8)selections.delete(selections.keys().next().value);}
      const works=c.workItems||[];if(!works.some(item=>item.role===value.role))value.role=works[0]?.role||null;
      if(!works.some(item=>item.role===value.role&&item.workItemId===value.workItemId)){value.workItemId=works.find(item=>item.role===value.role)?.workItemId||null;value.threadId=null;}
      return value;
    }
    const identity=(c,value)=>scope(c)+':'+value.workItemId+':'+(value.threadId||'');
    const signature=(c,value)=>{const item=c.workItems.find(item=>item.workItemId===value.workItemId);return JSON.stringify([value.workItemId,item?.state,item?.attemptNo,item?.updatedAt]);};
    function current(c,value,ticket){const now=getContext();return Boolean(now&&now.owner===c.owner&&now.contextEpoch===c.contextEpoch&&scope(now)===scope(c)&&selection(now).workItemId===value.workItemId&&ticket===serial);}
    function close(){serial++;const old=active;active=null;if(old?.sessionId)void Promise.resolve(api.close(old.sessionId)).catch(()=>{});}
    function notify(){onChange?.();}
    async function open({force=false,more=false}={}){
      const context=getContext();if(!context?.runId||!context.workItems?.length){close();notify();return;}
      const chosen=selection(context),key=identity(context,chosen),sig=signature(context,chosen);
      if(active?.identity!==key){const threads=active?.workItemId===chosen.workItemId&&active?.scope===scope(context)?active.conversations:[];close();active={identity:key,scope:scope(context),workItemId:chosen.workItemId,conversations:threads||[],items:[],cursor:null,assignment:null,loaded:false,pending:null,error:'',sessionId:null,signature:null,viewingOlder:false};}
      const entry=active;if(entry.viewingOlder&&!force&&!more)return;if(entry.pending){entry.again=entry.again||sig!==entry.signature;return entry.pending;}
      if(!force&&!more&&entry.loaded&&entry.signature===sig)return;
      if(more&&!entry.cursor)return;
      const ticket=++serial,selected={...chosen},oldCursor=more?entry.cursor:null;entry.error='';entry.errorKey=null;entry.signature=sig;
      const task=(async()=>{
        if(!entry.sessionId){const session=await api.open(context.projectId);if(!current(context,selected,ticket)){void Promise.resolve(api.close(session.centerSessionId)).catch(()=>{});return;}entry.sessionId=session.centerSessionId;}
        const target={projectId:context.projectId,ownerType:'project-workflow',ownerId:context.taskId,nativeKind:'workflow-task',nativeProjectId:context.nativeProjectId,taskId:context.taskId,runId:context.runId,workItemId:selected.workItemId,section:'chats',channel:'execution',newestFirst:true,latestThread:!selected.threadId,...(selected.threadId?{threadId:selected.threadId}:{}),limit:20,cursor:oldCursor};
        const result=await api.section(entry.sessionId,target);if(!current(context,selected,ticket))return;
        for(const key of ['projectId','ownerType','ownerId','nativeKind','nativeProjectId','taskId','runId','workItemId','section'])if(result[key]!==target[key])throw Object.assign(Error('Запись относится к другому назначению.'),{workflowMessageKey:'foreignAssignment'});
        const items=result.data?.items;if(!Array.isArray(items)||items.some(item=>item.workItemId!==selected.workItemId||item.role!==context.workItems.find(work=>work.workItemId===selected.workItemId)?.role))throw Object.assign(Error('Источник вернул другой разговор.'),{workflowMessageKey:'foreignConversation'});
        entry.items=items;entry.conversations=result.data.conversations||[];entry.viewingOlder=more;
        if(!selected.threadId&&result.data.selectedThreadId){selection(context).threadId=result.data.selectedThreadId;entry.identity=identity(context,selection(context));}
        entry.cursor=result.data.cursor;entry.assignment=result.data.assignment;entry.loaded=true;
      })();
      let timer;
      entry.pending=Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('Чтение разговора не завершилось. Можно повторить.'),{workflowMessageKey:'timeout'})),8000);})]).catch(error=>{if(current(context,selected,ticket)){entry.errorKey=['CENTER_READ_CHANGED','STALE_REVISION'].includes(error?.code)?'changed':error?.workflowMessageKey||null;entry.error=['CENTER_READ_CHANGED','STALE_REVISION'].includes(error?.code)?'Разговор обновился. Нажмите ↻, чтобы прочитать свежую запись.':String(error?.message||error);entry.signature=null;if(entry.sessionId){void Promise.resolve(api.close(entry.sessionId)).catch(()=>{});entry.sessionId=null;}serial++;}}).finally(()=>{clearTimeout(timer);if(active!==entry)return;entry.pending=null;notify();if(entry.again){entry.again=false;void open();}});
      notify();return entry.pending;
    }
    function markup(){
      const context=getContext();if(!context?.runId)return '<p class="project-mode-empty">'+caption('notStarted','Внутренние разговоры появятся после запуска задачи.')+'</p>';
      const works=context.workItems||[],chosen=selection(context),roles=[...new Set(works.map(item=>item.role))],roleWorks=works.filter(item=>item.role===chosen.role),entry=active?.identity===identity(context,chosen)?active:null;
      const tabs=(values,attribute)=>'<nav class="workflow-worker-tabs" role="tablist">'+values.map(([id,title,selected])=>'<button type="button" role="tab" '+attribute+'="'+esc(id)+'" aria-selected="'+selected+'" tabindex="'+(selected?'0':'-1')+'" title="'+esc(id)+'">'+(attribute==='data-workflow-worker-role'&&window.ProjectUILabels?.roles?.[id]?'<span data-workflow-worker-text="project.roles.'+esc(id)+'">'+esc(title)+'</span>':attribute==='data-workflow-worker-item'?caption('assignmentNumber',title,{count:values.findIndex(v=>v[0]===id)+1}):attribute==='data-workflow-worker-thread'?caption('threadNumber',title,{count:values.findIndex(v=>v[0]===id)+1}):esc(title))+'</button>').join('')+'</nav>';
      const threads=(entry?.conversations||[]).map(item=>item.threadId);
      const rows=(entry?.items||[]).filter(item=>!chosen.threadId||item.threadId===chosen.threadId).slice().reverse(),work=works.find(item=>item.workItemId===chosen.workItemId),waiting=['RUNNING','QUEUED','WAITING'].includes(work?.state);
      const text=rows.map(item=>{
        if(!item.response)return '<p class="project-mode-empty">'+(waiting?caption('waitingResponse','Ход выполняется, ответ ещё не сохранён.'):caption('unavailable','Сохранённая запись недоступна.'))+'</p>';
        const activities=Array.isArray(item.response.activities)&&item.response.activities.length?'<details><summary>'+caption('activities','Действия · '+item.response.activities.length,{count:item.response.activities.length})+'</summary><pre>'+esc(JSON.stringify(item.response.activities,null,2))+'</pre></details>':'';
        const raw=typeof item.response.rawResponse==='string'&&item.response.rawResponse,body=raw||JSON.stringify(item.response.structuredOutput??{},null,2),profile=item.receiptReportedProfile||item.configuredProfile||{},preview=body.length>16000?'<details class="workflow-worker-full"><summary>'+caption('full','Показать полный ответ')+'</summary><div class="workflow-worker-response-body">'+markdown(body)+'</div></details>':'<div class="workflow-worker-response-body">'+markdown(body)+'</div>';
        return '<article class="workflow-worker-message"><header><strong>'+(raw?caption('response','Сохранённый ответ'):caption('result','Сохранённый итог'))+'</strong><small>'+(profile.modelId?caption(item.receiptReportedProfile?'reported':'configured',(item.receiptReportedProfile?'В записи: ':'Назначено: ')+profile.modelId+(profile.reasoningEffort?' · '+profile.reasoningEffort:''),{profile:profile.modelId+(profile.reasoningEffort?' · '+profile.reasoningEffort:'')}):caption(item.receiptReportedProfile?'reportedWithoutModel':'configuredWithoutModel',(item.receiptReportedProfile?'В записи: ':'Назначено: ')+'модель не указана'+(profile.reasoningEffort?' · '+profile.reasoningEffort:''),{effort:profile.reasoningEffort?' · '+profile.reasoningEffort:''}))+'</small></header>'+preview+activities+'</article>';
      }).join('');
      const assignment=entry?.assignment;
      return '<div data-workflow-worker-scope="'+esc(scope(context))+'">'+tabs(roles.map(role=>[role,roleLabel(role),role===chosen.role]),'data-workflow-worker-role')+(roleWorks.length>1?tabs(roleWorks.map((item,index)=>[item.workItemId,'Назначение '+(index+1),item.workItemId===chosen.workItemId]),'data-workflow-worker-item'):'')+(threads.length>1?tabs(threads.map((id,index)=>[id,'Разговор '+(index+1),id===chosen.threadId]),'data-workflow-worker-thread'):'')+'<div class="workflow-worker-toolbar"><small>'+(entry?.pending?caption('loading','Загрузка…'):stateCaption(work?.state||''))+'</small><button type="button" data-workflow-worker-refresh title="Обновить разговор" aria-label="Обновить разговор">↻</button></div>'+(entry?.error?'<p class="project-mode-error" role="alert">'+(entry.errorKey?caption(entry.errorKey,entry.error):esc(entry.error))+'</p>':'')+(assignment?'<details class="workflow-worker-assignment"><summary>'+caption('assignment','Назначение')+'</summary><pre>'+esc(assignment.objective||assignment.expectedOutcome||'')+'</pre></details>':'')+(entry?.viewingOlder?'<button type="button" class="workflow-worker-more" data-workflow-worker-refresh>' +caption('latest','К последним ответам')+'</button>':'')+(entry?.cursor?'<button type="button" class="workflow-worker-more" data-workflow-worker-more'+(entry.pending?' disabled':'')+'>' +caption('previous','Предыдущие ответы')+'</button>':'')+(text||'<p class="project-mode-empty">'+(entry?.pending?caption('reading','Читаем сохранённые ответы…'):waiting?caption('noWorkerResponse','Работник ещё не сохранил ответ.'):caption('empty','Сохранённых ответов пока нет.'))+'</p>')+'<small class="workflow-worker-provenance">' +caption('provenance','Просмотр сохранённых ответов. Полная исходная переписка не записывалась.')+'</small></div>';
    }
    function action(target){
      const context=getContext();if(!context)return false;const chosen=selection(context);if(target.closest('[data-workflow-worker-scope]')?.getAttribute('data-workflow-worker-scope')!==scope(context))return false;
      if(target.hasAttribute('data-workflow-worker-role')){if(!context.workItems.some(item=>item.role===target.dataset.workflowWorkerRole))return false;chosen.role=target.dataset.workflowWorkerRole;chosen.workItemId=null;chosen.threadId=null;selection(context);void open();notify();return true;}
      if(target.hasAttribute('data-workflow-worker-item')){if(!context.workItems.some(item=>item.workItemId===target.dataset.workflowWorkerItem&&item.role===chosen.role))return false;chosen.workItemId=target.dataset.workflowWorkerItem;chosen.threadId=null;void open();notify();return true;}
      if(target.hasAttribute('data-workflow-worker-thread')){if(!active?.conversations.some(item=>item.threadId===target.dataset.workflowWorkerThread))return false;chosen.threadId=target.dataset.workflowWorkerThread;void open();notify();return true;}
      if(target.hasAttribute('data-workflow-worker-refresh')){void open({force:true});return true;}
      if(target.hasAttribute('data-workflow-worker-more')){void open({more:true});return true;}
      return false;
    }
    return Object.freeze({markup,open,close,action});
  }
  window.WorkflowWorkerView=Object.freeze({create,localize});
})();
