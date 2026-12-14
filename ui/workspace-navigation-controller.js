"use strict";

(()=>{
  if(window.WorkspaceNavigationController)return;
  let sequence=0,pending=null,current=null,commitTail=Promise.resolve();
  const same=(left,right)=>left?.key===right?.key&&left?.projectId===right?.projectId&&left?.contextEpoch===right?.contextEpoch;
  function request(route,{open,prepare=async()=>({}),commit,discard=()=>{},onPending=()=>{},onSettled=()=>{},onError=()=>{},timeoutMs=30000}={}){
    if(typeof open!=="function"&&typeof commit!=="function")throw new TypeError("A workspace navigation open or commit is required.");
    if(pending&&same(pending.route,route))return pending.promise;
    if(current&&same(current,route)){
      if(pending){const retired=pending;retired.retired=true;pending=null;retired.onSettled?.({status:"superseded",route:retired.route});}
      return Promise.resolve({status:"already-open"});
    }
    if(pending)pending.retired=true;
    const entry={id:++sequence,route,retired:false,expired:false,promise:null,onSettled};pending=entry;
    const isCurrent=()=>pending===entry&&!entry.retired&&!entry.expired;
    onPending(route);
    // Shell selection is synchronous; its data loader owns its own lifetime.
    // A slow read from the previous screen never holds this transition open.
    if(typeof open==="function"){
      let result;
      try{
        const value=open(isCurrent);
        if(value?.then)throw new TypeError("The workspace shell must open synchronously.");
        if(value===false)throw new Error("Раздел не открылся.");
        if(isCurrent()){current=route;result={status:"committed",value};}
        else result={status:"superseded"};
      }catch(error){onError(error,route);result={status:"failed",error};}
      finally{if(pending===entry){pending=null;onSettled({status:"settled",route});}}
      entry.promise=Promise.resolve(result);
      return entry.promise;
    }
    entry.promise=(async()=>{
      let timer=null,prepared=null;
      try{
        const timed=new Promise((_,reject)=>{timer=setTimeout(()=>{entry.expired=true;reject(new Error("Переход между разделами превысил допустимое время."));},timeoutMs);});
        prepared=await Promise.race([Promise.resolve().then(()=>prepare(isCurrent)),timed]);
        if(!isCurrent()||prepared===null){discard(prepared);return {status:"superseded"};}
        let releaseCommit;
        const turn=new Promise(resolve=>{releaseCommit=resolve;});
        const previous=commitTail;commitTail=turn;
        try{return await Promise.race([(async()=>{
          await previous;
          if(!isCurrent()){discard(prepared);return {status:"superseded"};}
          const value=await commit(prepared,isCurrent);
          if(value===false){discard(prepared);return {status:"superseded"};}
          if(!isCurrent())return {status:"superseded"};
          current=route;
          return {status:"committed",value};
        })(),timed]);}finally{releaseCommit();}
      }catch(error){const relevant=pending===entry&&!entry.retired;if(relevant){discard(prepared);onError(error,route);}return {status:relevant?"failed":"superseded",error};}
      finally{if(timer)clearTimeout(timer);if(pending===entry){pending=null;onSettled({status:entry.expired?"timeout":"settled",route});}}
    })();
    return entry.promise;
  }
  function invalidate(){sequence+=1;if(pending)pending.retired=true;pending=null;current=null;}
  function setCurrent(route){current=route;}
  window.WorkspaceNavigationController={request,invalidate,setCurrent,get current(){return current;},get pending(){return pending?.route||null;}};
})();
