(function(global){
 "use strict";
 class WakeTrainingDialog{
  constructor({api,voiceApi,stopVoice,onModel,onClose=()=>{}}){
   Object.assign(this,{api,voiceApi,stopVoice,onModel,onClose});this.samples=[];this.urls=[];this.serial=0;this.busy=false;this.labelRequest=null;
   this.dialog=document.createElement("dialog");this.dialog.className="wake-training-dialog";
   this.dialog.innerHTML=`<header><strong>Своё обращение · OpenWakeWord</strong><button type="button" data-action="close" aria-label="Закрыть">×</button></header>
   <p>Произнесите фразу ровно 5 раз, делая паузы около секунды. Говорите своим обычным голосом.</p>
   <label><span>Фраза обращения</span><input maxlength="48" autocomplete="off" placeholder="Например: Друг, проснись" aria-label="Фраза обращения"></label>
   <div class="wake-training-actions"><button type="button" data-action="record">Записать 5 повторов</button><button type="button" data-action="stop" hidden>Закончить запись</button><span data-count>0 / 5</span></div>
   <ol></ol><div role="status" aria-live="polite" data-status></div><progress max="100" value="0" hidden></progress>
   <footer><button type="button" data-action="cancel" hidden>Отменить обучение</button><button type="button" data-action="train" disabled>Обучить модель</button></footer>`;
   document.body.append(this.dialog);this.status=this.dialog.querySelector("[data-status]");this.progress=this.dialog.querySelector("progress");this.phrase=this.dialog.querySelector("input");
   this.dialog.addEventListener("click",event=>{const button=event.target.closest("button[data-action]");if(!button)return;const action=button.dataset.action;if(action==="close")void this.close();if(action==="record")void this.record();if(action==="stop")void this.stopRecording();if(action==="train")void this.train();if(action==="cancel")void this.api.cancelWakeTraining();if(action==="rerecord")void this.record(Number(button.dataset.index));});
   this.dialog.addEventListener("cancel",event=>{event.preventDefault();void this.close();});this.phrase.addEventListener("input",()=>this.render());
   api.subscribeWakeTraining(value=>this.accept(value));
   const i18n=global.CanvasI18n;
   for(const [selector,key] of [
    ['header > strong','title'],['p','instructions'],['label > span','phrase'],
    ['[data-action="stop"]','stop'],['[data-action="cancel"]','cancel'],['[data-action="train"]','train']
   ])i18n?.bind(this.dialog.querySelector(selector),'voice.wakeTraining.'+key);
   i18n?.bind(this.button('close'),'action.close',{attribute:'aria-label'});
   i18n?.bind(this.phrase,'voice.wakeTraining.phrase',{attribute:'aria-label'});
   i18n?.bind(this.phrase,'voice.wakeTraining.placeholder',{attribute:'placeholder'});
  }
  button(action){return this.dialog.querySelector(`[data-action="${action}"]`);}
  setStatus(key,fallback,args={},detail=''){
   this.unbindStatus?.();
   const i18n=global.CanvasI18n;
   if(!i18n?.getState().applied)this.status.textContent=fallback;
   this.status.title=detail;
   this.unbindStatus=i18n?.bind(this.status,'voice.wakeTraining.'+key,{args});
  }
  setReviewStatus(){
   this.setStatus('review','Прослушайте примеры, проверьте фразу и нажмите «Обучить модель».');
  }
  async open(){const lease=await this.stopVoice();this.leaseId=lease?.leaseId;this.setStatus('tip','Короткое обращение из нескольких слогов обычно различается лучше одного короткого слова.');this.dialog.showModal();this.render();this.phrase.focus();}
  pausePreviews(){for(const audio of this.dialog.querySelectorAll("audio")){audio.pause();audio.removeAttribute("src");audio.load();}}
  async cancelSuggestion(){const request=this.labelRequest;this.labelRequest=null;if(request)await this.voiceApi?.cancelTranscription(request).catch(()=>{});}
  async close(){++this.serial;this.pausePreviews();await this.cancelSuggestion();await this.recorder?.cancel();this.recorder=null;if(this.busy)await this.api.cancelWakeTraining();this.busy=false;for(const url of this.urls)URL.revokeObjectURL(url);this.urls=[];this.samples=[];this.phrase.value="";this.dialog.close();if(this.leaseId){const leaseId=this.leaseId;this.leaseId=null;await this.api.voiceCommand({action:"end-lease",leaseId});}this.onClose();}
  render(){
   this.dialog.querySelector("[data-count]").textContent=`${this.samples.filter(Boolean).length} / 5`;
   this.button("record").hidden=Boolean(this.recorder);this.button("record").disabled=this.busy;
   const record=this.button("record"),i18n=global.CanvasI18n;
   if(!i18n?.getState().applied)record.textContent=this.samples.length?"Записать заново":"Записать 5 повторов";
   i18n?.bind(record,'voice.wakeTraining.'+(this.samples.length?'recordAgain':'record'));
   this.button("stop").hidden=!this.recorder;this.button("train").disabled=this.busy||Boolean(this.recorder)||this.samples.filter(Boolean).length!==5||!this.phrase.value.trim();this.phrase.disabled=this.busy;
   this.button("cancel").hidden=!this.busy;this.progress.hidden=!this.busy;
   const list=this.dialog.querySelector("ol");this.pausePreviews();list.replaceChildren();
   this.samples.forEach((sample,index)=>{if(!sample)return;const row=document.createElement("li"),label=document.createElement("span");label.textContent=`${index+1}`;const audio=document.createElement("audio");audio.controls=true;audio.preload="none";audio.src=this.urls[index];const again=document.createElement("button");again.type="button";again.textContent="Перезаписать";again.dataset.action="rerecord";again.dataset.index=index;again.disabled=this.busy||Boolean(this.recorder);row.append(label,audio,again);list.append(row);i18n?.bind(again,'voice.wakeTraining.rerecord');});
  }
  async record(index=null){
   if(this.recorder||this.busy||!this.leaseId)return;const serial=++this.serial;await this.cancelSuggestion();if(serial!==this.serial||!this.dialog.open)return;
   if(index===null){for(const url of this.urls)URL.revokeObjectURL(url);this.samples=[];this.urls=[];}
   const leaseId=this.leaseId;this.recorder={cancel:()=>this.api.voiceCommand({action:'stop-training',leaseId})};
   if(index===null)this.setStatus('sayFive','Произнесите фразу ровно 5 раз с паузами около секунды.');
   else this.setStatus('sayOnce','Произнесите фразу один раз.');
   this.render();
   try{const result=await this.api.voiceCommand({action:'record-training',leaseId,limit:index===null?5:1});if(serial!==this.serial||!this.dialog.open)return;
     for(const bytes of result.samples||[]){const at=index===null?this.samples.length:index;this.samples[at]=bytes;if(this.urls[at])URL.revokeObjectURL(this.urls[at]);this.urls[at]=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));}
     const count=this.samples.filter(Boolean).length;
     if(count===5){
      this.setReviewStatus();
      if(!this.phrase.value.trim())void this.suggestPhrase(serial);
     }else this.setStatus('sampleCount',`Записано ${count} из 5. Можно записать ещё раз.`,{count});
   }catch(error){if(serial===this.serial)this.setStatus('recordFailed','Не удалось записать примеры обращения.',{},error?.message);}
   finally{if(serial===this.serial){this.recorder=null;this.render();}}
  }
  async stopRecording(){const recorder=this.recorder;if(!recorder)return;this.recorder=null;this.segmenter?.stop();this.segmenter=null;await recorder.cancel();this.render();if(this.samples.filter(Boolean).length===5){this.setReviewStatus();if(!this.phrase.value.trim())void this.suggestPhrase(this.serial);}}
  async suggestPhrase(serial){
   if(!this.voiceApi||!this.dialog.open)return;
   const requestId=`voice-${crypto.randomUUID()}`;this.labelRequest=requestId;
   this.setStatus('recognizing','Распознаю текст обращения… Его можно ввести вручную.');
   let timer;
   try{
    const result=await Promise.race([this.voiceApi.transcribe({requestId,audio:this.samples[0],allowEmpty:true}),new Promise((_,reject)=>{timer=setTimeout(()=>{void this.voiceApi.cancelTranscription(requestId).catch(()=>{});reject(Error("Текст можно ввести вручную."));},16000);})]);
    if(this.labelRequest!==requestId||this.serial!==serial||!this.dialog.open)return;
    if(!this.phrase.value.trim())this.phrase.value=String(result.text||"").trim().slice(0,48);
    if(this.phrase.value.trim())this.setStatus('reviewPhrase','Проверьте распознанную фразу. При необходимости исправьте её перед обучением.');
    else this.setStatus('noPhrase','Текст не распознан. Введите фразу вручную; все пять записей сохранены.');
   }catch(error){if(this.labelRequest===requestId&&this.serial===serial&&this.dialog.open)this.setStatus('recognitionFailed','Не удалось распознать текст. Введите фразу вручную; все пять записей сохранены.',{},error?.message);}
   finally{clearTimeout(timer);if(this.labelRequest===requestId)this.labelRequest=null;this.render();}
  }
  async train(){if(this.busy||this.samples.filter(Boolean).length!==5)return;const serial=this.serial;this.busy=true;await this.cancelSuggestion();if(serial!==this.serial||!this.dialog.open)return;this.setStatus('preparing','Подготовка примеров…');this.render();try{const result=await this.api.trainWakeModel({phrase:this.phrase.value,samples:this.samples,leaseId:this.leaseId});if(serial===this.serial)this.accept(result);}catch(error){if(serial!==this.serial)return;this.busy=false;this.setStatus('trainingFailed','Не удалось обучить модель обращения.',{},error?.message);this.render();}}
  accept(value){
   if(!this.dialog.open)return;
   this.busy=["preparing","training"].includes(value.state);this.progress.value=value.percent||0;
   const percent=value.percent||0;
   if(value.state==='preparing')this.setStatus('preparing','Подготовка примеров…');
   if(value.state==='training')this.setStatus('progress',`Обучение · ${percent}%`,{percent});
   if(value.state==='failed')this.setStatus('trainingFailed','Не удалось обучить модель обращения.',{},value.message);
   if(value.state==='cancelled')this.setStatus('cancelled','Обучение отменено. Предыдущая модель сохранена.');
   if(value.state==='interrupted')this.setStatus('interrupted','Предыдущее обучение прервано. Запишите пять примеров заново. Выбранная модель сохранена.');
   if(value.state==='complete')this.setStatus('complete','Обучение завершено. Проверьте распознавание перед сохранением.');
   this.render();
   if(value.state==="complete"&&value.model){this.onModel(value.model);void this.close();}
  }
 }
 global.WakeTrainingDialog=WakeTrainingDialog;
})(window);
