'use strict';
// Draft selection only. Native tool owners capture and validate bytes when a
// message is accepted; this view never reads files or owns execution state.
(()=>{
  const drafts=new Map(),prefix='vsc-shared-chat-materials-draft-v1:';
  function bindCaption(node,part,args={},attribute=null){
    return window.CanvasI18n?.bind(node,'chat.material.'+part,{args,attribute});
  }
  function previewError(part,message){
    return Object.assign(new Error(message),{previewCaption:part});
  }
  function read(key){
    if(!drafts.has(key)){let saved=[];try{saved=JSON.parse(localStorage.getItem(prefix+key)||'[]');}catch(_){}drafts.set(key,Array.isArray(saved)?saved.filter(item=>typeof item?.sourcePath==='string'&&item.sourcePath.length<=4096&&typeof item.name==='string'&&item.name.length<=255).slice(0,12):[]);}
    return drafts.get(key).map(item=>({...item}));
  }
  function save(key,items){drafts.set(key,items);try{localStorage.setItem(prefix+key,JSON.stringify(items));}catch(_){}}
  function accepted(key,submitted){const sent=new Set(submitted.map(item=>item.sourcePath));save(key,read(key).filter(item=>!sent.has(item.sourcePath)));}
  function controls({key,delivered=[],disabled=false,valid=()=>true,onChange=()=>{},onError=()=>{}}){
    const attach=document.createElement('button');attach.type='button';attach.title='Прикрепить файл';attach.setAttribute('aria-label',attach.title);attach.disabled=disabled;
    for(const attribute of ['title','aria-label'])window.CanvasI18n?.bind(attach,'chat.attachFile',{attribute});
    attach.onclick=async()=>{attach.disabled=true;try{const files=await window.desktopAPI.chooseFiles();if(!valid())return;const pending=read(key);for(const item of files||[])if(!pending.some(value=>value.sourcePath===item.sourcePath))pending.push({name:item.name,sourcePath:item.sourcePath});if(pending.length>12){
      const i18n=window.CanvasI18n;
      throw Error(i18n?.getState().applied?i18n.t('chat.material.limit',{count:12}):'Можно прикрепить не более 12 файлов.');
    }save(key,pending);onChange();}catch(error){if(valid())onError(error);}finally{if(valid())attach.disabled=disabled;}};
    const materials=document.createElement('div');materials.className='shared-chat-material-list';
    for(const item of read(key)){const row=document.createElement('div'),name=document.createElement('span'),remove=document.createElement('button');name.textContent=item.name+' · к отправке';remove.type='button';remove.textContent='×';remove.title='Убрать файл '+item.name;remove.setAttribute('aria-label',remove.title);remove.disabled=disabled;
      bindCaption(name,'pending',{name:item.name});
      for(const attribute of ['title','aria-label'])bindCaption(remove,'remove',{name:item.name},attribute);
      remove.onclick=()=>{if(!valid())return;save(key,read(key).filter(value=>value.sourcePath!==item.sourcePath));onChange();};row.append(name,remove);materials.append(row);}
    const seen=new Set();for(const item of delivered){if(!item?.snapshotPath||seen.has(item.snapshotPath))continue;seen.add(item.snapshotPath);const row=document.createElement('div');row.textContent=item.name+' · передан';bindCaption(row,'delivered',{name:item.name});materials.append(row);}
    return {attach,materials:materials.childElementCount?materials:null};
  }
  function preview({title,displayTitle=null,caption=null,readPage,valid=()=>true}){
    const modal=document.createElement('dialog'),header=document.createElement('header'),name=document.createElement('strong'),close=document.createElement('button'),body=document.createElement('div'),footer=document.createElement('footer'),back=document.createElement('button'),next=document.createElement('button'),status=document.createElement('small');
    modal.className='shared-chat-material-preview';modal.setAttribute('aria-label','Просмотр материала');modal.dataset.sharedMaterialPreview='';name.textContent=displayTitle||title;close.type=back.type=next.type='button';close.textContent='×';close.title='Закрыть просмотр';close.setAttribute('aria-label',close.title);back.textContent='← Назад';next.textContent='Далее →';header.append(name,close);footer.append(back,status,next);modal.append(header,body,footer);document.body.append(modal);let disposed=false,sequence=0,offset=0,nextOffset=null,expectedHash=null,trail=[];
    bindCaption(modal,'preview',{},'aria-label');
    for(const attribute of ['title','aria-label'])bindCaption(close,'close',{},attribute);
    bindCaption(back,'back');bindCaption(next,'next');
    if(caption)bindCaption(name,caption);
    function setStatus(part,fallback,args={}){
      status.textContent=fallback;
      bindCaption(status,part,args);
    }
    const dismiss=()=>{if(disposed)return;disposed=true;sequence++;if(modal.open)modal.close();modal.remove();};close.onclick=dismiss;modal.addEventListener('close',dismiss);
    async function load(wanted=0){
      if(disposed||!valid()){dismiss();return;}const serial=++sequence;back.disabled=next.disabled=true;setStatus('loading','Загрузка…');
      try{const page=await readPage(wanted);if(disposed||serial!==sequence)return;if(!valid()){dismiss();return;}if(!page||page.name!==title||!/^sha256:[a-f0-9]{64}$/.test(page.contentHash||'')||expectedHash&&expectedHash!==page.contentHash)throw previewError('changed','Материал изменился во время просмотра.');expectedHash=page.contentHash;body.replaceChildren();offset=wanted;nextOffset=null;
        if(page.kind==='text'){if(typeof page.text!=='string'||page.text.length>65536||page.offset!==wanted||page.nextOffset!==null&&(!Number.isSafeInteger(page.nextOffset)||page.nextOffset<=wanted))throw previewError('unconfirmedPage','Не подтверждена страница текста.');const text=document.createElement('pre');text.textContent=page.text;body.append(text);nextOffset=page.nextOffset;if(wanted===0&&nextOffset===null)setStatus('whole','Документ целиком');
          else {
            const page=trail.length+1;
            setStatus(nextOffset===null?'page':'pageMore',`Страница ${page}${nextOffset!==null?' · есть продолжение':''}`,{page});
          }}
        else if(page.kind==='image'){if(typeof page.dataUrl!=='string'||page.dataUrl.length>12*1024*1024||!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]*$/.test(page.dataUrl))throw previewError('unconfirmedImage','Не подтверждено изображение.');const img=document.createElement('img');img.alt=title;img.onerror=()=>{if(disposed||serial!==sequence)return;body.replaceChildren();const note=document.createElement('p');note.setAttribute('role','alert');note.textContent='Изображение не удалось отобразить.';body.append(note);bindCaption(note,'decodeFailed');setStatus('readFailed','Не удалось прочитать');};img.src=page.dataUrl;body.append(img);setStatus('image','Изображение');}
        else if(page.kind==='unsupported'){const note=document.createElement('p');note.textContent=page.message||'Предпросмотр этого формата недоступен.';if(page.message)note.title=page.message;body.append(note);bindCaption(note,'formatUnavailable');setStatus('unavailable','Без предпросмотра');}
        else throw previewError('unconfirmedPreview','Предпросмотр материала не подтверждён.');body.scrollTop=0;back.disabled=trail.length===0;next.disabled=nextOffset===null;
      }catch(error){if(disposed||serial!==sequence)return;if(!valid()){dismiss();return;}body.replaceChildren();const note=document.createElement('p');note.setAttribute('role','alert');note.textContent=error?.message||'Не удалось прочитать материал.';if(error?.message)note.title=error.message;body.append(note);bindCaption(note,error?.previewCaption||'readMaterialFailed');setStatus('readFailed','Не удалось прочитать');back.disabled=trail.length===0;next.disabled=true;}
    }
    back.onclick=()=>{if(!trail.length)return;const wanted=trail.pop();void load(wanted);};next.onclick=()=>{if(nextOffset===null)return;trail.push(offset);void load(nextOffset);};modal.showModal();void load();return {close:dismiss};
  }
  window.SharedChatMaterials={read,accepted,controls,preview};
})();
