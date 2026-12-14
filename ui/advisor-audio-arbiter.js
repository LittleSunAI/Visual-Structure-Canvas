"use strict";
(()=>{
 let context=null;const playing=new Set();
 function ensure(){
  if(!context||context.state==='closed'){
   context=new AudioContext();const limiter=context.createDynamicsCompressor();limiter.threshold.value=-3;limiter.knee.value=4;limiter.ratio.value=20;limiter.attack.value=.003;limiter.release.value=.1;const ceiling=context.createWaveShaper(),curve=new Float32Array(8192);for(let i=0;i<curve.length;i++){const x=2*i/(curve.length-1)-1,a=Math.abs(x);curve[i]=Math.sign(x)*(a<=.95?a:.95+.03*Math.tanh((a-.95)/.03));}ceiling.curve=curve;ceiling.oversample='4x';limiter.connect(ceiling).connect(context.destination);context.advisorDestination=limiter;context.advisorOutput=ceiling;
  }return context;
 }
 async function play(bytes,{volume=100,weight=1,isCurrent=()=>true}={}){
  const ctx=ensure();await ctx.resume();const buffer=await ctx.decodeAudioData(bytes.slice(0));if(!isCurrent())return null;
  const source=ctx.createBufferSource(),gain=ctx.createGain();source.buffer=buffer;gain.gain.value=Math.max(0,Math.min(200,volume))/100*weight;source.connect(gain).connect(ctx.advisorDestination);
  let finish,timer,finished=false;const done=new Promise((resolve,reject)=>{finish=error=>{if(finished)return;finished=true;clearTimeout(timer);playing.delete(handle);source.disconnect();gain.disconnect();if(error)reject(error);else resolve({played:true,playbackMs:buffer.duration*1000});};source.onended=()=>finish();timer=setTimeout(()=>{try{source.stop();}catch(_){}finish(Error('Воспроизведение не завершилось вовремя.'));},Math.max(10000,buffer.duration*1000+5000));});
  const handle={stop(){try{source.stop();}catch(_){}finish();}};playing.add(handle);source.start();return {done,stop:handle.stop};
 }
 async function earcon(volume=100){
  const ctx=ensure();await ctx.resume();for(const offset of [0,.15]){const tone=ctx.createOscillator(),gain=ctx.createGain(),at=ctx.currentTime+offset;tone.type='sine';tone.frequency.value=offset?520:660;gain.gain.setValueAtTime(0,at);gain.gain.linearRampToValueAtTime(.045*Math.max(0,Math.min(200,volume))/100,at+.012);gain.gain.exponentialRampToValueAtTime(.001,at+.09);tone.connect(gain).connect(ctx.advisorDestination);tone.onended=()=>{tone.disconnect();gain.disconnect();};tone.start(at);tone.stop(at+.1);}
 }
 window.AdvisorAudioArbiter={context:ensure,play,earcon,stop(){for(const item of [...playing])item.stop();}};
})();
