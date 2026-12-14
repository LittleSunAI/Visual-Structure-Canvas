"use strict";
const {cloudTranscriptionTimeoutMs}=require("./cloud-transcribers");
const ENDPOINT="https://chatgpt.com/backend-api/transcribe",MAX_RESPONSE=1024*1024;
const fail=(code,message)=>Object.assign(Error(message),{code});
class CodexTranscriber{
 constructor({connection,accountGeneration=()=>0,fetchImpl=globalThis.fetch}={}){this.connection=connection;this.accountGeneration=accountGeneration;this.fetchImpl=fetchImpl;}
 async transcribe({buffer,language="ru",signal,timeoutMs=cloudTranscriptionTimeoutMs(590)}={}){
  if(!Buffer.isBuffer(buffer)||buffer.length>20*1024*1024)throw fail("CODEX_AUDIO_SIZE","Запись превышает допустимый размер.");
  const connection=typeof this.connection==="function"?this.connection():this.connection;if(!connection)throw fail("CODEX_AUDIO_UNAVAILABLE","Соединение Codex ещё не готово.");
  const generation=this.accountGeneration(),assertCurrent=()=>{signal?.throwIfAborted();if(this.accountGeneration()!==generation)throw fail("CODEX_AUDIO_ACCOUNT_CHANGED","Аккаунт изменился во время распознавания; результат не вставлен.");};
  assertCurrent();await connection.ensureAuthenticated();assertCurrent();
  const value=await connection.getRpc().request("getAuthStatus",{includeToken:true,refreshToken:false});assertCurrent();
  if(value?.authMethod!=="chatgpt"||typeof value.authToken!=="string"||!value.authToken)throw fail("CODEX_AUDIO_AUTH_REQUIRED","Для диктовки войдите в Codex через ChatGPT.");
  let claims;try{claims=JSON.parse(Buffer.from(value.authToken.split(".")[1],"base64url").toString("utf8"));}catch{}
  const accountId=claims?.["https://api.openai.com/auth"]?.chatgpt_account_id,headers={Authorization:`Bearer ${value.authToken}`,originator:"canvas_dictation"};
  if(typeof accountId==="string")headers["ChatGPT-Account-ID"]=accountId;
  const form=new FormData();form.append("file",new Blob([buffer],{type:"audio/wav"}),"recording.wav");if(language!=="auto")form.append("language",language);
  const combined=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(timeoutMs)]);
  let response;try{response=await this.fetchImpl(ENDPOINT,{method:"POST",headers,body:form,signal:combined,redirect:"error"});}catch(error){assertCurrent();if(combined.aborted)throw fail("CODEX_AUDIO_TIMEOUT","Распознавание прервано или превысило время ожидания. Запись можно повторить вручную.");throw fail("CODEX_AUDIO_NETWORK","Не удалось связаться с диктовкой ChatGPT. Запись можно повторить вручную.");}
  assertCurrent();if(Number(response.headers.get("content-length"))>MAX_RESPONSE)throw fail("CODEX_AUDIO_RESPONSE_SIZE","Ответ распознавания слишком большой.");
  const reader=response.body?.getReader();if(!reader)throw fail("CODEX_AUDIO_EMPTY_RESPONSE","Сервис вернул пустой ответ.");const chunks=[];let bytes=0;
  try{while(true){assertCurrent();const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>MAX_RESPONSE)throw fail("CODEX_AUDIO_RESPONSE_SIZE","Ответ распознавания слишком большой.");chunks.push(Buffer.from(part.value));}}catch(error){await reader.cancel().catch(()=>{});throw error;}
  assertCurrent();
  if(!response.ok)throw fail(response.status===401?"CODEX_AUDIO_AUTH_REQUIRED":response.status===403?"CODEX_AUDIO_FORBIDDEN":response.status===429?"CODEX_AUDIO_LIMIT":"CODEX_AUDIO_REJECTED",`ChatGPT не принял распознавание (HTTP ${response.status}). Запись сохранена для ручного повтора; другой платный провайдер не вызывается.`);
  let result;try{result=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw fail("CODEX_AUDIO_INVALID_RESPONSE","Сервис вернул неожиданный формат распознавания.");}
  if(typeof result.text!=="string")throw fail("CODEX_AUDIO_INVALID_RESPONSE","В ответе нет распознанного текста.");return {text:result.text};
 }
}
module.exports={CodexTranscriber,ENDPOINT};
