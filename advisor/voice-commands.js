"use strict";
const normalizeVoicePhrase=value=>String(value||"").toLocaleLowerCase("ru-RU").replace(/ё/gu,"е").replace(/[^а-яa-z0-9\s]/gu," ").replace(/\s+/gu," ").trim();
function finalVoiceCommand(text,{pausePhrase="",wakePhrase=""}={}){
  const normalized=normalizeVoicePhrase(text);if(!normalized)return null;
  if(pausePhrase&&normalized===normalizeVoicePhrase(pausePhrase))return "pause-requested";
  if(wakePhrase&&normalized===normalizeVoicePhrase(wakePhrase))return "resume-requested";
  return null;
}
// A hinted decoder can omit other words. Independently confirm the complete
// utterance, including the address's acoustic boundaries, without a cutoff.
function supportedVoiceCommand(complete,hinted,phrases){
  const candidate=normalizeVoicePhrase(hinted?.text),command=finalVoiceCommand(candidate,phrases);
  if(!command)return null;
  const alternatives=Array.isArray(complete?.alternatives)?complete.alternatives:[complete];
  const tokens=candidate.split(" "),hintedWords=hinted?.result;
  const matching=alternatives.find(value=>normalizeVoicePhrase(value?.text)===candidate)||alternatives.find(value=>{
    // The address is recognized by the hinted decoder. The unrestricted
    // decoder must account for that same complete acoustic word, and recognize
    // every following command word exactly. This works for any configured name;
    // no text aliases or substitutions are involved.
    const words=value?.result;
    if(tokens.length<2||!Array.isArray(hintedWords)||hintedWords.length!==tokens.length||!Array.isArray(words)||words.length!==tokens.length)return false;
    if(normalizeVoicePhrase(value.text).split(" ").slice(1).join(" ")!==tokens.slice(1).join(" "))return false;
    return words.every((word,index)=>Math.abs(word.start-hintedWords[index].start)<=.06&&Math.abs(word.end-hintedWords[index].end)<=.06);
  });
  if(!matching)return null;
  const preferred=alternatives[0]?.result,words=matching.result;
  if(Array.isArray(preferred)&&preferred.length&&Array.isArray(words)&&words.length){
    // Reject a shortened alternative if the best result contains speech outside
    // its word interval. Two 30 ms decoder frames account for alignment jitter.
    const start=words[0].start,end=words.at(-1).end,tolerance=.06;
    if(preferred.some(word=>word.start<start-tolerance||word.end>end+tolerance))return null;
  }
  return command;
}
function dictationWakePrefix(text,phrase){const words=normalizeVoicePhrase(text),prefix=normalizeVoicePhrase(phrase);return Boolean(prefix&&(words===prefix||words.startsWith(prefix+" ")));}
const FRIEND_WAKE_DISTRACTORS=["вдруг","круг","другое","друзья","друга","другой","другом","дружок"];
function wakeGrammar({pausePhrase,wakePhrase},mode){
 const distractors=mode==="dictation"&&wakePhrase==="друг"?FRIEND_WAKE_DISTRACTORS:[];
 return [...new Set([pausePhrase,wakePhrase,...distractors,"[unk]"].filter(Boolean))];
}
function dictationWakePartial(complete,hinted,phrase){
 if(dictationWakePrefix(complete?.partial,phrase))return true;
 if(!dictationWakePrefix(hinted?.partial,phrase))return false;
 const tokens=normalizeVoicePhrase(phrase).split(" "),words=complete?.partial_result,hints=hinted?.partial_result;
 if(!Array.isArray(words)||!Array.isArray(hints)||words.length<tokens.length||hints.length<tokens.length||normalizeVoicePhrase(words[0].word)!==tokens[0])return false;
 return tokens.every((_word,index)=>Math.abs(words[index].start-hints[index].start)<=.06&&Math.abs(words[index].end-hints[index].end)<=.06);
}
function dictationWakeResult(complete,phrase,hinted){
 const alternatives=complete?.alternatives||[complete],first=alternatives[0]?.result?.[0]?.start;
 if(alternatives.some(candidate=>dictationWakePrefix(candidate?.text,phrase)&&(first===undefined||candidate.result?.[0]?.start<=first+.06)))return true;
 // For this short address, the restricted decoder also knows its closest
 // confusable words. Accept its exact result only at the same word boundary.
 if(phrase!=="друг")return false;
 const ranked=hinted?.alternatives||[],best=ranked[0];
 const match=ranked.find(candidate=>dictationWakePrefix(candidate.text,phrase)&&best.confidence-candidate.confidence<=.5);
 const heard=alternatives[0]?.result?.[0],word=match?.result?.[0]||hinted?.result?.[0];
 if(!heard||!word||normalizeVoicePhrase(word.word)!==phrase||(!match&&!(word.conf>=.72)))return false;
 return word.end-word.start>=.2&&Math.abs(heard.start-word.start)<=.06&&Math.abs(heard.end-word.end)<=.06;
}
module.exports={normalizeVoicePhrase,finalVoiceCommand,supportedVoiceCommand,dictationWakePrefix,dictationWakePartial,dictationWakeResult,wakeGrammar};


const normalizeWakePhrase=normalizeVoicePhrase;
function nameAliases(name){const canonical=normalizeWakePhrase(name);return [...new Set([canonical,...(canonical==='amigo'?['амиго']:canonical==='амиго'?['amigo']:canonical==='hey jarvis'?['хей джарвис','эй джарвис','джарвис']:[])])].filter(Boolean);}
function classifyVoiceCommand(text,name){
 const raw=String(text||'').trim();if(/^["«»„“”]/u.test(raw)||raw.length>200000)return null;
 const quoted=/["«»„“”]/u.test(raw),value=normalizeWakePhrase(raw),discardPrefix=normalizeWakePhrase(raw.split(/["«»„“”]/u)[0]),aliases=nameAliases(name),forms={sleep:['пауза','усни','на паузу'],off:['выключись','отключись'],discard:['это не тебе говорю','не тебе говорю']};
 for(const [action,phrases]of Object.entries(forms))for(const phrase of phrases)for(const alias of aliases)if(action==='discard'&&(discardPrefix===phrase+' '+alias||discardPrefix===alias+' '+phrase||discardPrefix.startsWith(phrase+' '+alias+' ')||discardPrefix.startsWith(alias+' '+phrase+' '))||action!=='discard'&&!quoted&&(value===phrase+' '+alias||value===alias+' '+phrase))return action;
 return null;
}
Object.assign(module.exports,{classifyVoiceCommand,nameAliases});
