"use strict";

// Vosk appends its library directory after other toolchains on Windows.
// Prefer its own matching DLLs inside this speech worker only.
if(process.platform==='win32'){
  const path=require('node:path');
  const dlls=path.join(path.dirname(require.resolve('vosk')),'lib','win-x86_64');
  process.env.Path=dlls+path.delimiter+(process.env.Path||'');
}
const vosk=require("vosk");
const {normalizeVoicePhrase:normalize,supportedVoiceCommand,dictationWakePartial,dictationWakeResult,wakeGrammar}=require("./voice-commands");

const SAMPLE_RATE=16000;
vosk.setLogLevel(-1);

let model=null,recognizer=null,commandRecognizer=null,phrase="",pausePhrase="",mode="activity",generation=0,lastActivityAt=0,lastWakeAt=0,lastPartial="",mismatchCount=0,ordinary=false,utteranceId=null,utteranceEnded=false,hintedParts=[],completeParts=[];
const notify=value=>process.send?.({...value,generation,mode,configuredPhrase:phrase,...(utteranceId===null?{}:{utteranceId})});
const phrases=()=>({pausePhrase:mode==="activity"?pausePhrase:"",wakePhrase:phrase});
function replaceRecognizer(){
  recognizer?.free();commandRecognizer?.free();
  lastPartial="";mismatchCount=0;ordinary=false;hintedParts=[];completeParts=[];
  recognizer=new vosk.Recognizer({model,sampleRate:SAMPLE_RATE});
  recognizer.setWords(true);recognizer.setMaxAlternatives(5);
  if(mode==="dictation")recognizer.setPartialWords(true);
  commandRecognizer=new vosk.Recognizer({model,sampleRate:SAMPLE_RATE,grammar:wakeGrammar(phrases(),mode)});
  commandRecognizer.setWords(true);
  if(mode==="dictation"&&phrase==="друг")commandRecognizer.setMaxAlternatives(3);
  if(mode==="dictation")commandRecognizer.setPartialWords(true);
}
function passSpeech(){
  if(ordinary)return;ordinary=true;
  if(mode==="activity")notify({type:"gate-pass"});
}
function activity(){
  if(mode!=="activity")return;
  const now=Date.now();if(now-lastActivityAt>600){lastActivityAt=now;notify({type:"activity"});}
}
function reportPartial(){
  const partial=recognizer.partialResult(),hintedPartial=commandRecognizer.partialResult(),text=normalize(partial?.partial),hinted=normalize(hintedPartial?.partial);
  if(mode==="dictation"&&process.env?.VSC_ADVISOR_VOICE_DIAGNOSTICS==="1")notify({type:"partial-diagnostic",text,hinted,ordinary});
  if(!text&&!hinted)return;
  if(mode==="dictation"){if(!ordinary&&dictationWakePartial(partial,hintedPartial,phrase)){ordinary=true;lastWakeAt=Date.now();notify({type:"detected",phrase});}return;}
  const plausible=Object.values(phrases()).filter(Boolean).some(value=>(text&&value.startsWith(text))||(hinted&&value.startsWith(hinted)));
  mismatchCount=plausible?0:text===lastPartial?mismatchCount+1:1;lastPartial=text;
  if(mismatchCount>=2)passSpeech();activity();
}
function finishUtterance(complete){
  let alternatives=[{text:"",result:[],confidence:0}];
  for(const part of [...completeParts,complete]){
    const options=part?.alternatives||[part||{text:""}];
    alternatives=alternatives.flatMap(prefix=>options.map(option=>({text:[prefix.text,option.text].filter(Boolean).join(" "),result:[...prefix.result,...option.result||[]],confidence:prefix.confidence+(option.confidence||0)}))).sort((a,b)=>b.confidence-a.confidence).slice(0,5);
  }
  complete={alternatives};
  const tail=commandRecognizer.finalResult();
  const hintedSegments=[...hintedParts,tail];
  const hinted=hintedSegments.map(value=>value?.alternatives?.[0]||value);
  const hint={text:hinted.map(value=>value?.text||"").filter(Boolean).join(" "),result:hinted.flatMap(value=>value?.result||[]),alternatives:hintedSegments[0]?.alternatives};
  const command=!ordinary&&(mode==="dictation"?dictationWakeResult(complete,phrase,hint):supportedVoiceCommand(complete,hint,phrases()));
  if(process.env?.VSC_ADVISOR_VOICE_DIAGNOSTICS==="1")notify({type:"recognition-diagnostic",complete,hinted:hint,ordinary,command});
  if(command){
    if(mode==="activity"){
      if(command==="pause-requested")notify({type:"gate-suppress"});
      notify({type:command});
    }else if(Date.now()-lastWakeAt>1500){lastWakeAt=Date.now();notify({type:mode==="test"?"test-match":"detected",phrase});}
  }else{
    passSpeech();activity();
    if(mode==="test")notify({type:"test-heard",text:complete?.alternatives?.[0]?.text||complete?.text||"",hinted:hint.text});
  }
}
process.on("message",message=>{
  try{
    if(message.type==="init"){
      generation=message.generation||0;
      model=new vosk.Model(message.modelName);
      phrase=normalize(message.phrase);pausePhrase=normalize(message.pausePhrase);mode=message.mode||"activity";
      utteranceId=null;replaceRecognizer();notify({type:"ready"});
    }else if(!model)return;
    else if(message.type==="mode"){
      generation=message.generation||0;
      mode=message.mode;
      phrase=normalize(message.phrase??phrase);
      pausePhrase=normalize(message.pausePhrase??pausePhrase);
      utteranceId=null;replaceRecognizer();notify({type:"mode-ready"});
    }else{
      if((message.generation||0)!==generation)return;
      if(message.type==="utterance-start"){
        if(utteranceId!==null&&message.utteranceId<=utteranceId)return;
        utteranceId=message.utteranceId;utteranceEnded=false;replaceRecognizer();return;
      }
      if(message.type==="utterance-pass"){
        if(message.utteranceId===utteranceId)passSpeech();return;
      }
      if(message.type==="utterance-end"){
        if(message.utteranceId!==utteranceId||utteranceEnded)return;
        finishUtterance(recognizer.finalResult());utteranceEnded=true;replaceRecognizer();return;
      }
      if(message.type!=="audio"||message.utteranceId!==undefined&&message.utteranceId!==utteranceId)return;
      if(utteranceId!==null&&utteranceEnded)return;
      if(message.gateOpen===true)passSpeech();
      // Once this microphone utterance was released, no later words can be a
      // command. Keep activity alive without decoding a long conversation twice.
      if(utteranceId!==null&&ordinary){activity();return;}
      const frame=Buffer.from(message.data);
      if(commandRecognizer.acceptWaveform(frame))hintedParts.push(commandRecognizer.result());
      const final=recognizer.acceptWaveform(frame);
      // Microphone frames have an explicit endpoint. Plain diagnostic PCM uses
      // the unrestricted decoder's endpoint instead.
      if(final){
        const result=recognizer.result();
        if(utteranceId===null){finishUtterance(result);replaceRecognizer();}
        else completeParts.push(result);
      }else reportPartial();
    }
  }catch(error){notify({type:"error",message:error.message||String(error)});}
});
process.on("disconnect",()=>process.exit(0));
