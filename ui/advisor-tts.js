(function(global){
  "use strict";
  const api=global.desktopAPI.voice;
  let generation=0, audio=null, objectUrl=null, pending=false, finishAudio=null;
  let running=false, current=null, speaking=false, speechTimer=null;
  let cueLocale='ru';
  const queue=[], seen=new Set();
  const setCueLocale=locale=>{cueLocale=locale==='en'?'en':'ru';};

  function clearAudio(){
    audio?.pause();
    audio=null;
    finishAudio?.();
    finishAudio=null;
    if(objectUrl)URL.revokeObjectURL(objectUrl);
    objectUrl=null;
  }

  async function stop(){
    generation++;
    clearAudio();
    for(const item of queue.splice(0))item.resolve();
    current?.resolve();
    if(pending){
      pending=false;
      await api.stopSynthesis().catch(()=>{});
    }
  }

  async function cancelPreview(){
    for(let i=queue.length-1;i>=0;i--)if(queue[i].payload.sample){queue[i].cancelled=true;queue.splice(i,1)[0].resolve({cancelled:true});}
    const item=current;if(!item?.payload.sample)return {cancelled:true};item.cancelled=true;
    if(pending)await api.stopSynthesis().catch(()=>{});if(current===item)clearAudio();return {cancelled:true};
  }

  function setInputSpeaking(value){
    if(speechTimer)clearTimeout(speechTimer);
    if(value)speaking=true;
    speechTimer=setTimeout(()=>{speaking=false;speechTimer=null;void drain();},400);
  }

  function play(payload,{volume=100,isCurrent=()=>true,key=null}={}){
    const text=payload.sample?"":readableText(payload.text);
    if(!payload.sample&&!payload.cue&&!text||!isCurrent()||key&&seen.has(key))return Promise.resolve();
    if(key){seen.add(key);if(seen.size>1000)seen.delete(seen.values().next().value);}
    const priority=payload.kind!=="notification"?3:payload.notificationType==="question"?2:1;
    return new Promise((resolve,reject)=>{
      queue.push({payload,volume,isCurrent,priority,resolve,reject,generation,cueLocale,synthesisMs:0,playbackMs:0,
        requests:payload.sample||payload.cue?[payload]:[...(payload.cuePrefix?[{cue:payload.cuePrefix}]:[]),...speechChunks(text).map(text=>({...payload,text}))],index:0});
      void drain();
    });
  }

  async function drain(){
    if(running||speaking)return;
    running=true;
    try{
      while(queue.length&&!speaking){
        // Apply priority between whole utterances. Once started, a reply can
        // finish even while another utterance is arriving from the microphone.
        queue.sort((a,b)=>b.priority-a.priority);
        const item=queue.shift();current=item;
        try{
          for(;item.index<item.requests.length;item.index++){
            if(item.cancelled||item.generation!==generation||!item.isCurrent())break;
            pending=true;
            const request=item.requests[item.index];let result=item.synthesized;
            if(!result){
              if(request.cue){
                if(!['listening','answer','completed','question','attention'].includes(request.cue))throw Error('Неизвестный голосовой сигнал.');
                const directory=item.cueLocale==='en'?'assets/advisor-cues/en/':'assets/advisor-cues/';
                const response=await fetch(directory+request.cue+'.wav');
                if(!response.ok)throw Error('Голосовой сигнал недоступен.');
                const bytes=new Uint8Array(await response.arrayBuffer());
                let binary='';
                for(const value of bytes)binary+=String.fromCharCode(value);
                result={wavBase64:btoa(binary),synthesisMs:0};
              }else result=await api.synthesize(request);
            }
            pending=false;
            if(item.cancelled||item.generation!==generation||!item.isCurrent()||!result)break;
            if(speaking&&item.index===0){
              if(item.payload.kind!=="notification")item.synthesized=result;
              queue.unshift(item);break;
            }
            item.synthesized=null;
            item.synthesisMs=(item.synthesisMs||0)+(result.synthesisMs||0);const started=global.performance?.now?.()??Date.now();await playClip(result.wavBase64,item.volume,()=>!item.cancelled&&item.isCurrent());item.playbackMs=(item.playbackMs||0)+(global.performance?.now?.()??Date.now())-started;
          }
          if(queue[0]!==item)item.resolve(item.index===item.requests.length?{played:true,synthesisMs:item.synthesisMs||0,playbackMs:item.playbackMs||0}:undefined);
        }catch(error){
          pending=false;clearAudio();
          if(item.generation===generation)item.reject(error);else item.resolve();
        }finally{current=null;}
      }
    }finally{running=false;}
  }

  async function playClip(base64,volume,isCurrent){
    const bytes=Uint8Array.from(atob(base64),char=>char.charCodeAt(0));
    if(global.AdvisorAudioArbiter){const clipGeneration=generation,playback=await global.AdvisorAudioArbiter.play(bytes.buffer,{volume,isCurrent:()=>clipGeneration===generation&&isCurrent()});if(!playback)return;audio={pause:()=>playback.stop()};try{return await playback.done;}finally{audio=null;}}
    objectUrl=URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));
    const playback=audio=new Audio(objectUrl);
    playback.volume=Math.min(1,Math.max(0,volume/100));
    let timer;
    const ended=new Promise((resolve,reject)=>{
      finishAudio=resolve;playback.onended=resolve;
      playback.onerror=()=>reject(new Error("Не удалось воспроизвести голосовую запись."));
      timer=setTimeout(()=>reject(new Error("Воспроизведение не завершилось вовремя.")),60000);
    });
    void ended.catch(()=>{});
    try{await Promise.race([ended,playback.play().then(()=>ended)]);}
    finally{clearTimeout(timer);clearAudio();}
  }


  function readableText(text){
    return String(text||"")
      .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm,"\n")
      .replace(/!\[[^\]]*\]\([^\n)]*\)/g,"")
      .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g,"$1")
      .replace(/<\/?[a-z][^>\n]*>/gi,"")
      .replace(/https?:\/\/[^\s<>()]+/gi,"")
      .replace(/^\s{0,3}(?:#{1,6}|[-*+>])\s+/gm,"")
      .replace(/([*_]{1,3})(\S(?:[^\n]*?\S)?)\1/g,"$2")
      .replace(/`([^`\n]+)`/g,"$1")
      .trim();
  }

  function speechChunks(text){
    const segments=new Intl.Segmenter("ru",{granularity:"sentence"}).segment(text);
    const chunks=[],limit=350;
    let current="";
    for(const {segment} of segments){
      if(current.length+segment.length>limit&&current){chunks.push(current);current="";}
      if(segment.length<=limit){current+=segment;continue;}
      let tail=segment;
      while(tail.length>limit){
        const blank=tail.lastIndexOf(" ",limit);
        const end=blank>0?blank+1:limit-Number(/[\ud800-\udbff]/u.test(tail[limit-1]));
        chunks.push(tail.slice(0,end));
        tail=tail.slice(end);
      }
      current=tail;
    }
    if(current)chunks.push(current);
    return chunks.filter(chunk=>chunk.trim());
  }

  global.AdvisorTts={play,stop,cancelPreview,setInputSpeaking,setCueLocale};
})(window);
