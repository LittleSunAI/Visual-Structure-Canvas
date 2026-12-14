"use strict";

function connectAdvisorOutput(context,source,volume=100){
  const gain=context.createGain(),limiter=context.createDynamicsCompressor();
  limiter.threshold.value=-3;limiter.knee.value=6;limiter.ratio.value=12;limiter.attack.value=0.003;limiter.release.value=0.1;
  gain.gain.value=volume/100;source.connect(gain).connect(limiter).connect(context.advisorDestination||context.destination);
  return {setVolume(value){gain.gain.setTargetAtTime(value/100,context.currentTime,0.02);},disconnect(){source.disconnect();gain.disconnect();limiter.disconnect();}};
}
function connectAdvisorRemoteOutput(context,stream,volume=100,{monitorContext=context}={}){
  // Chromium needs a playing media element to pull incoming WebRTC audio.
  // Keep it muted: the stream source below is the only audible output.
  const audio=document.createElement("audio");
  audio.autoplay=true;audio.muted=true;audio.hidden=true;audio.dataset.advisorRemoteAudio="true";
  document.body.append(audio);
  let output,analyser,monitorSource,monitorSink,elementSource,elementSink,disconnected=false;
  function disconnect(){
    if(disconnected)return;disconnected=true;
    output?.disconnect();monitorSource?.disconnect();analyser?.disconnect();monitorSink?.disconnect();elementSource?.disconnect();elementSink?.disconnect();audio.pause();audio.srcObject=null;audio.remove();
  }
  try{
    const source=context.createMediaStreamSource(stream);output=connectAdvisorOutput(context,source,volume);
    analyser=monitorContext.createAnalyser();analyser.fftSize=512;
    if(monitorContext===context)source.connect(analyser);
    else{monitorSource=monitorContext.createMediaStreamSource(stream);monitorSink=monitorContext.createGain();monitorSink.gain.value=0;monitorSource.connect(analyser).connect(monitorSink).connect(monitorContext.destination);}
    const samples=new Float32Array(analyser.fftSize);
    audio.srcObject=stream;
    // Pull the muted player's clock through the monitor's sink, independently
    // of the hardware speaker context. Only the output graph is audible.
    if(monitorContext!==context){elementSource=monitorContext.createMediaElementSource(audio);elementSink=monitorContext.createGain();elementSink.gain.value=0;elementSource.connect(elementSink).connect(monitorContext.destination);}
    const ready=Promise.all([context.resume(),monitorContext===context?Promise.resolve():monitorContext.resume(),audio.play()]);
    return {ready,setVolume:output.setVolume,disconnect,sampleLevel(){if(disconnected)return 0;analyser.getFloatTimeDomainData(samples);let energy=0;for(const sample of samples)energy+=sample*sample;return Math.sqrt(energy/samples.length);}};
  }catch(error){disconnect();throw error;}
}
function playAdvisorReadyChime(context,volume=100,offset=0){
  if(!context||volume===0)return;
  const tone=context.createOscillator(),gain=context.createGain(),start=context.currentTime+offset;
  tone.type="sine";tone.frequency.setValueAtTime(660,start);tone.frequency.setValueAtTime(880,start+0.11);
  gain.gain.setValueAtTime(0,start);gain.gain.linearRampToValueAtTime(0.07*volume/100,start+0.015);gain.gain.exponentialRampToValueAtTime(0.001,start+0.28);
  tone.connect(gain).connect(context.advisorDestination||context.destination);tone.onended=()=>{tone.disconnect();gain.disconnect();};
  tone.start(start);tone.stop(start+0.28);
}
const advisorAudioOutput={connectAdvisorOutput,connectAdvisorRemoteOutput,playAdvisorReadyChime};
if(typeof module!=="undefined")module.exports=advisorAudioOutput;
else window.AdvisorAudioOutput=advisorAudioOutput;
