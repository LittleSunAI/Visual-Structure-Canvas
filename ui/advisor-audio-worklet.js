"use strict";

// Hold only the start of a new utterance; ordinary speech then flows at audio rate.
class AdvisorCommandGate{
  constructor(rate){
    // Up to five configured words may take longer than 2.5 seconds. Ordinary
    // speech is released as soon as it is ruled out; this is only a safety cap.
    this.maxHold=Math.ceil(rate*8);this.hold=new Float32Array(this.maxHold);this.holdLength=0;
    this.queue=new Float32Array(Math.ceil(rate*9));this.read=0;this.write=0;this.queued=0;
    this.enabled=false;this.mode="bypass";this.quiet=0;this.silenceLimit=Math.ceil(rate*.8);
    this.utteranceId=0;this.speaking=false;this.onEvent=null;
    this.preRoll=new Float32Array(Math.ceil(rate*.2));this.preRollAt=0;this.preRollLength=0;
  }
  configure(enabled){this.enabled=Boolean(enabled);this.mode=this.enabled?"idle":"bypass";this.holdLength=0;this.read=0;this.write=0;this.queued=0;this.quiet=0;this.speaking=false;this.utteranceId++;this.preRollAt=0;this.preRollLength=0;}
  emit(type){this.onEvent?.({type,utteranceId:this.utteranceId});}
  decide(value,utteranceId=this.utteranceId){
    if(utteranceId!==this.utteranceId||this.mode!=="hold")return false;
    if(value==="suppress"){this.holdLength=0;this.mode="suppress";return true;}
    if(value==="pass"){this.release();return true;}
    return false;
  }
  enqueue(value){
    if(this.queued===this.queue.length){this.read=(this.read+1)%this.queue.length;this.queued--;}
    this.queue[this.write]=value;this.write=(this.write+1)%this.queue.length;this.queued++;
  }
  release(){for(let i=0;i<this.holdLength;i++)this.enqueue(this.hold[i]);this.holdLength=0;this.mode="pass";this.emit("utterance-pass");}
  process(input,output){
    if(!input){output.fill(0);return;}
    let energy=0;for(let i=0;i<input.length;i++)energy+=input[i]*input[i];
    const speech=Math.sqrt(energy/input.length)>.0015;
    this.quiet=speech?0:this.quiet+input.length;
    if(speech&&!this.speaking){
      if(this.mode==="hold")this.release();
      this.speaking=true;this.utteranceId++;this.mode=this.enabled?"hold":"bypass";this.emit("utterance-start");
      if(this.enabled)for(let i=0;i<this.preRollLength;i++)this.hold[this.holdLength++]=this.preRoll[(this.preRollAt-this.preRollLength+i+this.preRoll.length)%this.preRoll.length];
    }
    if(this.speaking&&this.quiet>=this.silenceLimit){this.speaking=false;this.emit("utterance-end");}
    for(const sample of input){this.preRoll[this.preRollAt]=sample;this.preRollAt=(this.preRollAt+1)%this.preRoll.length;this.preRollLength=Math.min(this.preRoll.length,this.preRollLength+1);}
    if(!this.enabled){output.set(input);return;}
    if(this.mode==="hold"){
      if(this.holdLength+input.length>this.maxHold)this.release();
      if(this.mode==="hold")this.hold.set(input,this.holdLength),this.holdLength+=input.length;
      else for(let i=0;i<input.length;i++)this.enqueue(input[i]);
    }else if(this.mode==="pass"){
      for(let i=0;i<input.length;i++)this.enqueue(input[i]);
      if(!this.speaking)this.mode="idle";
    }else if(this.mode==="suppress"&&!this.speaking)this.mode="idle";
    for(let i=0;i<output.length;i++){
      output[i]=this.queued?this.queue[this.read]:0;
      if(this.queued){this.read=(this.read+1)%this.queue.length;this.queued--;}
    }
  }
}

class AdvisorAudioTap extends AudioWorkletProcessor{
  constructor(){
    super();this.previous=0;this.position=0;this.next=0;this.chunk=new Int16Array(1600);this.count=0;
    this.gate=new AdvisorCommandGate(sampleRate);
    this.events=[];this.chunkId=0;this.chunkPassed=false;this.gate.onEvent=value=>this.events.push(value);
    this.preRoll=new Int16Array(3200);this.preRollAt=0;this.preRollLength=0;
    this.port.onmessage=event=>{
      if(event.data?.type==="gate"){this.gate.configure(event.data.enabled);this.count=0;this.events=[];this.preRollAt=0;this.preRollLength=0;}
      else if(event.data?.type==="decision")this.gate.decide(event.data.value,event.data.utteranceId);
      else if(event.data?.type==="command"){
        const command=event.data.event;
        const accepted=command.utteranceId===this.gate.utteranceId&&(!this.gate.enabled||this.gate.decide("suppress",command.utteranceId));
        this.port.postMessage({type:"command-decision",accepted,event:command});
      }
    };
  }
  flushAudio(){
    if(!this.count)return;
    const chunk=this.chunk.subarray(0,this.count);let energy=0;for(const sample of chunk)energy+=(sample/32768)**2;
    this.port.postMessage({type:"level",rms:Math.sqrt(energy/chunk.length)});
    const data=chunk.buffer.slice(0,this.count*2);
    this.port.postMessage({type:"audio",data,utteranceId:this.chunkId,gateOpen:this.chunkPassed},[data]);
    this.chunk=new Int16Array(1600);this.count=0;this.chunkPassed=false;
  }
  process(inputs,outputs){
    const input=inputs[0]?.[0],output=outputs[0]?.[0];
    if(output)this.gate.process(input,output);
    if(!input)return true;
    const events=this.events;this.events=[];
    for(const event of events)if(event.type!=="utterance-end"){
      if(event.type==="utterance-start")this.flushAudio();
      this.port.postMessage(event);
      if(event.type==="utterance-start"&&this.preRollLength){
        const prefix=new Int16Array(this.preRollLength);
        for(let i=0;i<prefix.length;i++)prefix[i]=this.preRoll[(this.preRollAt-this.preRollLength+i+this.preRoll.length)%this.preRoll.length];
        this.port.postMessage({type:"audio",data:prefix.buffer,preRoll:true,utteranceId:event.utteranceId,gateOpen:false},[prefix.buffer]);
      }
    }
    const step=sampleRate/16000;
    for(let i=0;i<input.length;i++){
      const value=input[i];
      while(this.next<=this.position){
        const fraction=Math.max(0,Math.min(1,this.next-(this.position-1)));
        const sample=this.previous+(value-this.previous)*fraction;
        if(!this.count)this.chunkId=this.gate.utteranceId;
        this.chunkPassed||=this.gate.enabled&&this.gate.mode==="pass";
        const value16=Math.max(-32768,Math.min(32767,Math.round(sample*(sample<0?32768:32767))));
        this.chunk[this.count++]=value16;
        this.preRoll[this.preRollAt]=value16;this.preRollAt=(this.preRollAt+1)%this.preRoll.length;this.preRollLength=Math.min(this.preRoll.length,this.preRollLength+1);
        this.next+=step;
        if(this.count===this.chunk.length)this.flushAudio();
      }
      this.previous=value;this.position++;
    }
    for(const event of events)if(event.type==="utterance-end"){this.flushAudio();this.port.postMessage(event);}
    return true;
  }
}
registerProcessor("advisor-audio-tap",AdvisorAudioTap);
if(typeof module!=="undefined")module.exports={AdvisorCommandGate};
