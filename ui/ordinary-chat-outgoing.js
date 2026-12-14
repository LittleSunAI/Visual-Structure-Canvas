(() => {
  'use strict';
  const scopeKey=origin=>JSON.stringify([origin.binding.projectId,origin.binding.contextEpoch,origin.binding.accountGeneration,origin.conversationTarget,origin.draftId]);
  function create({api,capture,isCurrent,onChange=()=>{},commandIdFor=async origin=>{
    const bytes=new TextEncoder().encode(JSON.stringify([origin.binding.projectId,origin.conversationTarget,origin.draftId]));
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    return 'ordinary-workspace-'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  }}){
    let serial=0,revision=0,current=null;
    const changed=()=>{revision++;onChange();};
    function state(origin){return current?.key===scopeKey(origin)?current:{value:null,busy:false,error:''};}
    async function act(kind){
      const origin=capture(),key=scopeKey(origin),id=++serial,previous=state(origin);
      current={key,value:previous.value,busy:true,error:''};changed();
      try{
        const request={conversationTarget:origin.conversationTarget,draftId:origin.draftId};
        if(kind==='create')request.commandId=await commandIdFor(origin);
        if(!isCurrent(origin)||serial!==id)return;
        const value=await (kind==='create'?api.ensureOutgoingWorkspace:kind==='open'?api.openOutgoingWorkspace:api.outgoingWorkspaceReadonly)(request,origin.binding);
        if(!isCurrent(origin)||serial!==id)return;
        if(kind!=='open'){
          if(!value||!Array.isArray(value.items)||value.exists&&value.coverage?.complete!==true)throw Error('Состав папки не подтверждён.');
          current.value=value;
        }
      }catch(error){if(isCurrent(origin)&&serial===id){current.value=null;current.error=String(error?.message||'Папка разговора недоступна.').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0,1000);}}
      finally{if(serial===id){current.busy=false;changed();}}
    }
    function render(host,{idle=true}={}){
      let origin;try{origin=capture();}catch{return;}
      const saved=state(origin),value=saved.value,header=document.createElement('div'),copy=document.createElement('small');
      header.className='codex-outgoing-toolbar';
      const button=(label,kind,disabled=false)=>{const node=document.createElement('button');node.type='button';node.textContent=label;node.disabled=saved.busy||disabled;node.dataset.outgoingAction=kind;node.onclick=()=>act(kind);return node;};
      copy.textContent=saved.busy?'Читаю папку…':value?.exists?`Файлы: ${value.items.length} · ${value.coverage.totalBytes} байт`:'Папка этого разговора';
      header.append(copy,button('Обновить','read'));
      if(value?.exists||saved.error)header.append(button('Папка','open'));
      else if(value&&!saved.error)header.append(button('Создать папку','create',!idle));
      host.append(header);
      const note=document.createElement('small');note.textContent='Подготовленные здесь документы добавляются при передаче. Вложения следующего сообщения — в разделе «К отправке».';host.append(note);
      if(saved.error){const error=document.createElement('div');error.setAttribute('role','alert');error.textContent=saved.error;host.append(error);}
      else if(value?.exists){
        const list=document.createElement('div');list.className='codex-material-section-body';
        for(const item of value.items){const row=document.createElement('div'),title=document.createElement('span'),size=document.createElement('small');row.className='codex-outgoing-file';title.textContent=item.relativePath;size.textContent=`${item.size} байт`;row.append(title,size);list.append(row);}
        if(!value.items.length){const empty=document.createElement('small');empty.textContent='Папка пока пуста.';list.append(empty);}host.append(list);
        const details=document.createElement('details'),summary=document.createElement('summary'),folder=document.createElement('small');summary.textContent='Путь папки';folder.className='codex-outgoing-path';folder.textContent=value.folder;details.append(summary,folder);host.append(details);
      }
      else if(!saved.busy){const empty=document.createElement('small');empty.textContent=value?'Для этого прежнего разговора папка ещё не создана.':'Нажмите «Обновить», чтобы прочитать состав папки.';host.append(empty);}
    }
    return {read:()=>act('read'),render,state,revision:()=>revision};
  }
  window.OrdinaryChatOutgoing={create};
})();
