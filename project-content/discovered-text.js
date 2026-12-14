"use strict";
const fs=require("node:fs/promises"),{constants}=require("node:fs"),path=require("node:path");
const {physicalPath}=require("../multi-project/model-source-permissions");
const {invariant}=require("../multi-project/errors");
const {fingerprint,hash}=require("./contracts"),{regularSourceFile}=require("./material-reader"),{occurrences}=require("./fragment-locator");

// Native addressing for a semantic text finding. The captured/redacted input
// is backend-owned; a model supplies a path and optional quote, never IDs,
// hashes, roots or offsets. This does not publish or accept a catalog.
async function resolveDiscoveredText({sourceRoot,capture,descriptor,validate,signal=null,expectedLocator=null}) {
  invariant(typeof validate==="function"&&descriptor&&typeof descriptor.path==="string","CONTENT_MATERIAL_TARGET_INVALID","A finding needs its captured native source and addressed resource guard.");
  invariant(capture?.index?.scopeKey===fingerprint(physicalPath(sourceRoot))&&capture.index.analysisTypes.includes("text")&&capture.snapshot?.redactedTexts instanceof Map,"CONTENT_MATERIAL_TARGET_INVALID","Text finding belongs to another capture or unselected type.");
  const fact=capture.snapshot.inventory.find(file=>file.path===descriptor.path),redacted=capture.snapshot.redactedTexts.get(descriptor.path);
  invariant(fact&&typeof redacted==="string","CONTENT_MATERIAL_TARGET_INVALID","Only captured readable text can become a text finding.");
  const check=async()=>{invariant(!signal?.aborted,"OPERATION_STOPPED","Text discovery was stopped.");await validate();invariant(!signal?.aborted,"OPERATION_STOPPED","Text discovery was stopped.");};
  await check();const target=await regularSourceFile(sourceRoot,descriptor.path);await check();
  const before=await fs.lstat(target);invariant(before.isFile()&&!before.isSymbolicLink()&&before.size<=8*1024*1024,"CONTENT_MATERIAL_TARGET_INVALID","Finding exceeds the captured text read scope.");
  await check();
  const handle=await fs.open(target,constants.O_RDONLY|(constants.O_NOFOLLOW||0));let bytes;
  try{const opened=await handle.stat();invariant(opened.dev===before.dev&&opened.ino===before.ino&&opened.size===before.size,"CONTENT_SOURCE_CHANGED","Text source changed before reading.");await check();bytes=await handle.readFile();const after=await handle.stat();invariant(bytes.length===opened.size&&after.mtimeMs===opened.mtimeMs&&after.size===opened.size,"CONTENT_SOURCE_CHANGED","Text source changed while reading.");}finally{await handle.close();}
  await check();invariant(await regularSourceFile(sourceRoot,descriptor.path)===target&&hash(bytes)===`sha256:${fact.sha256}`,"CONTENT_SOURCE_CHANGED","Finding no longer matches its captured source bytes.");
  let sourceText;try{sourceText=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Object.assign(Error("This finding needs an explicit source encoding adapter."),{code:"CONTENT_SOURCE_ENCODING_UNSUPPORTED"});}
  invariant(!sourceText.includes("\0"),"CONTENT_SOURCE_ENCODING_UNSUPPORTED","Binary data cannot become a text finding.");
  const quote=descriptor.quote;
  invariant(quote===undefined||typeof quote==="string"&&quote.length>0&&quote.length<=65536&&redacted.includes(quote),"CONTENT_MATERIAL_QUOTE_INVALID","A quoted finding must occur in the provided redacted text.");
  let locator={kind:"file"},content=sourceText;
  if(expectedLocator)invariant(quote===undefined?expectedLocator.kind==="file":expectedLocator.kind==="utf16"&&Number.isSafeInteger(expectedLocator.start)&&expectedLocator.start>=0&&expectedLocator.end===expectedLocator.start+quote.length,"CONTENT_MATERIAL_TARGET_INVALID","Native finding locator does not address its saved quote.");
  if(quote!==undefined){const matches=occurrences(sourceText,quote),occurrence=expectedLocator?matches.indexOf(expectedLocator.start):descriptor.occurrence===undefined?(matches.length===1?0:null):descriptor.occurrence;invariant(Number.isSafeInteger(occurrence)&&occurrence>=0&&occurrence<matches.length,"CONTENT_MATERIAL_QUOTE_AMBIGUOUS","Repeated text needs an explicit occurrence in this source.");locator={kind:"utf16",start:matches[occurrence],end:matches[occurrence]+quote.length};content=quote;}
  invariant(content.trim(),"CONTENT_MATERIAL_EMPTY","Empty source remains a candidate to fill, not existing text material.");
  const title=descriptor.title===undefined?path.basename(descriptor.path):descriptor.title;
  invariant(typeof title==="string"&&title.trim()&&title.length<=300,"CONTENT_MATERIAL_TARGET_INVALID","Material title must be bounded text.");
  let characters=0,words=0;for(const _ of content)characters++;for(const _ of content.matchAll(/\S+/gu))words++;
  const materialId=`cm-${fingerprint({scopeKey:capture.index.scopeKey,path:descriptor.path,locator}).slice(7,47)}`,sourceVersion=`sha256:${fact.sha256}`;
  await check();
  return {materialId,type:"text",title,sourceVersion,source:{relativePath:descriptor.path,hash:sourceVersion,locator},measurements:{characters,words},preview:(quote===undefined?redacted:quote).slice(0,400),
    scope:quote===undefined?{kind:"material",materialId,sourceVersion}:{kind:"fragment",materialId,sourceVersion,quote,locator}};
}
module.exports={resolveDiscoveredText};
