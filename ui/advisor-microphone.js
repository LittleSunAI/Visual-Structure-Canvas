"use strict";

class AdvisorMicrophone {
  constructor({getUserMedia,timeoutMs=12000}={}){
    this.getUserMedia=getUserMedia;this.timeoutMs=timeoutMs;this.pending=null;this.attempt=null;
  }
  acquire(){
    if(this.attempt)return this.attempt.promise;
    const attempt={};
    attempt.promise=new Promise((resolve,reject)=>{attempt.resolve=resolve;attempt.reject=reject;});
    this.attempt=attempt;
    attempt.timer=setTimeout(()=>{
      if(this.attempt!==attempt)return;
      this.attempt=null;
      attempt.reject(Object.assign(new Error("Подключение микрофона не завершилось за 12 секунд. Live выключен. Можно повторить подключение."),{code:"MICROPHONE_TIMEOUT"}));
    },this.timeoutMs);
    if(!this.pending){
      const request={};this.pending=request;
      // getUserMedia has no abort parameter. A retry waits for this same native
      // request until it settles, rather than opening another microphone owner.
      Promise.resolve().then(()=>this.getUserMedia()).then(
        stream=>this.finish(request,null,stream),error=>this.finish(request,error)
      );
    }
    return attempt.promise;
  }
  finish(request,error,stream){
    if(this.pending!==request){this.stopStream(stream);return;}
    this.pending=null;
    const attempt=this.attempt;this.attempt=null;
    if(!attempt){this.stopStream(stream);return;}
    clearTimeout(attempt.timer);
    if(error)attempt.reject(error);else attempt.resolve(stream);
  }
  cancel(){
    const attempt=this.attempt;this.attempt=null;
    if(attempt){clearTimeout(attempt.timer);attempt.reject(Object.assign(new Error("Подключение микрофона отменено."),{code:"MICROPHONE_CANCELLED"}));}
  }
  stopStream(stream){for(const track of stream?.getTracks?.()||[])track.stop();}
}

if(typeof module!=="undefined")module.exports={AdvisorMicrophone};
else window.AdvisorMicrophone=AdvisorMicrophone;
