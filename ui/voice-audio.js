(function(global){
  "use strict";
  const TARGET_RATE=16000;

  class StreamingDownsampler{
    constructor(inputRate,targetRate=TARGET_RATE){if(!(inputRate>=targetRate))throw new Error("Частота микрофона ниже 16 кГц.");this.ratio=inputRate/targetRate;this.pending=new Float32Array(0);this.position=0;}
    push(input){
      const chunk=input instanceof Float32Array?input:new Float32Array(input),combined=new Float32Array(this.pending.length+chunk.length);combined.set(this.pending);combined.set(chunk,this.pending.length);
      const result=[];while(this.position+1<combined.length){const index=Math.floor(this.position),fraction=this.position-index;result.push(combined[index]+(combined[index+1]-combined[index])*fraction);this.position+=this.ratio;}
      const consumed=Math.floor(this.position);this.pending=combined.slice(Math.min(consumed,combined.length));this.position-=consumed;return Float32Array.from(result);
    }
  }

  function encodePcm16Wav(chunks,sampleRate=TARGET_RATE){
    const samples=chunks.reduce((sum,chunk)=>sum+chunk.length,0),buffer=new ArrayBuffer(44+samples*2),view=new DataView(buffer),bytes=new Uint8Array(buffer);let offset=0;
    const text=value=>{for(let index=0;index<value.length;index+=1)bytes[offset++]=value.charCodeAt(index);};
    text("RIFF");view.setUint32(offset,36+samples*2,true);offset+=4;text("WAVE");text("fmt ");view.setUint32(offset,16,true);offset+=4;view.setUint16(offset,1,true);offset+=2;view.setUint16(offset,1,true);offset+=2;view.setUint32(offset,sampleRate,true);offset+=4;view.setUint32(offset,sampleRate*2,true);offset+=4;view.setUint16(offset,2,true);offset+=2;view.setUint16(offset,16,true);offset+=2;text("data");view.setUint32(offset,samples*2,true);offset+=4;
    for(const chunk of chunks)for(let index=0;index<chunk.length;index+=1){const sample=Math.max(-1,Math.min(1,chunk[index]));view.setInt16(offset,sample<0?sample*0x8000:sample*0x7fff,true);offset+=2;}
    return buffer;
  }

  class WavRecorder{
    constructor({maxDurationSeconds=590,microphoneTimeoutMs=12000,onDuration=()=>{},onLimit=()=>{},onAudioChunk=()=>{}}={}){this.maxSamples=TARGET_RATE*maxDurationSeconds;this.microphoneTimeoutMs=microphoneTimeoutMs;this.onDuration=onDuration;this.onLimit=onLimit;this.onAudioChunk=onAudioChunk;this.state="idle";this.chunks=[];this.samples=0;this.generation=0;}
    async start(deviceId="default"){
      if(this.state!=="idle")throw new Error("Запись уже активна.");this.state="requesting";const generation=++this.generation;
      const audio={channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true};if(deviceId&&deviceId!=="default")audio.deviceId={exact:deviceId};
      try{
        this.stream=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{if(generation===this.generation){this.generation++;this.cancelAcquire=null;reject(new Error("Микрофон не ответил за 12 секунд. Можно повторить запись."));}},this.microphoneTimeoutMs);this.cancelAcquire=()=>{clearTimeout(timer);reject(Object.assign(new Error("Запись отменена."),{name:"AbortError"}));};Promise.resolve().then(()=>navigator.mediaDevices.getUserMedia({audio,video:false})).then(stream=>{clearTimeout(timer);if(generation!==this.generation){for(const track of stream.getTracks())track.stop();return;}this.cancelAcquire=null;resolve(stream);},error=>{clearTimeout(timer);if(generation===this.generation){this.cancelAcquire=null;reject(error);}});});
        const AudioContextClass=global.AudioContext||global.webkitAudioContext;this.context=new AudioContextClass({latencyHint:"interactive"});await this.context.resume();
        if(generation!==this.generation)throw Object.assign(new Error("Запись отменена."),{name:"AbortError"});
        this.resampler=new StreamingDownsampler(this.context.sampleRate,TARGET_RATE);this.source=this.context.createMediaStreamSource(this.stream);this.processor=this.context.createScriptProcessor(4096,1,1);this.mute=this.context.createGain();this.mute.gain.value=0;
        this.processor.onaudioprocess=event=>{if(this.state!=="recording")return;const output=this.resampler.push(event.inputBuffer.getChannelData(0));if(!output.length)return;const remaining=this.maxSamples-this.samples,taken=remaining<output.length?output.slice(0,remaining):output;if(taken.length){this.onAudioChunk(taken);this.chunks.push(taken);this.samples+=taken.length;this.onDuration(this.samples/TARGET_RATE);}if(this.samples>=this.maxSamples)this.onLimit();};
        this.source.connect(this.processor);this.processor.connect(this.mute);this.mute.connect(this.context.destination);this.state="recording";return {sampleRate:this.context.sampleRate};
      }catch(error){await this.cleanup();this.state="idle";throw error;}
    }
    async stop(){
      if(this.stopPromise)return this.stopPromise;if(this.state!=="recording")throw new Error("Запись не активна.");this.state="stopping";
      this.stopPromise=(async()=>{await this.cleanup();const result=encodePcm16Wav(this.chunks,TARGET_RATE);this.chunks=[];this.samples=0;this.state="idle";this.stopPromise=null;return result;})();return this.stopPromise;
    }
    async cancel(){if(this.state==="idle")return;++this.generation;this.cancelAcquire?.();this.cancelAcquire=null;this.state="stopping";await this.cleanup();this.chunks=[];this.samples=0;this.state="idle";this.stopPromise=null;}
    async cleanup(){
      if(this.processor){this.processor.onaudioprocess=null;try{this.processor.disconnect();}catch(_){}this.processor=null;}if(this.source){try{this.source.disconnect();}catch(_){}this.source=null;}if(this.mute){try{this.mute.disconnect();}catch(_){}this.mute=null;}
      for(const track of this.stream?.getTracks?.()||[])track.stop();this.stream=null;if(this.context&&this.context.state!=="closed")await this.context.close().catch(()=>{});this.context=null;
    }
  }

  async function microphoneDevices(){
    const devices=await navigator.mediaDevices.enumerateDevices();
    return devices.filter(device=>device.kind==="audioinput").map((device,index)=>({
      deviceId:device.deviceId,label:device.label,number:index+1
    }));
  }
  global.VoiceAudio={TARGET_RATE,StreamingDownsampler,encodePcm16Wav,WavRecorder,microphoneDevices};
})(window);
