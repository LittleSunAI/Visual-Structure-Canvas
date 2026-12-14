"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const IMPLEMENTATION_MAP_OUTPUT_SCHEMA = {
  type:"object", additionalProperties:false,
  properties:{
    summary:{type:"string"},
    mappings:{type:"array",items:{type:"object",additionalProperties:false,properties:{
      capsuleId:{type:"string"},
      meaning:{type:"string"},
      paths:{type:"array",items:{type:"string"}},
      confidence:{type:"string",enum:["high","medium","low","none"]}
    },required:["capsuleId","meaning","paths","confidence"]}}
  },
  required:["summary","mappings"]
};

function termsFor(capsule) {
  const source = `${capsule.title || ""} ${capsule.type || ""} ${capsule.category || ""} ${JSON.stringify(capsule.content || {})}`.toLocaleLowerCase();
  return [...new Set(source.match(/[\p{L}\p{N}_-]{3,}/gu) || [])].filter(term => !new Set(["description", "details", "title", "content", "true", "false"]).has(term)).slice(0, 40);
}

const confidenceScore={high:100,medium:60,low:20,none:0};

class CapsuleImplementationMapService {
  constructor({maxCandidateFiles = 20, codeMapService = null, analyzer = null} = {}) { this.maxCandidateFiles = maxCandidateFiles; this.codeMapService = codeMapService; this.analyzer=analyzer; }
  setCodeMapService(service) { this.codeMapService = service; }
  setAnalyzer(analyzer){this.analyzer=analyzer;}

  async lexicalCandidates(projectRoot,files,capsule){
    const terms=termsFor(capsule),candidates=[];
    for(const file of files){
      const absolute=path.resolve(projectRoot,...file.path.split("/"));let content="";
      try{content=(await fs.readFile(absolute,"utf8")).toLocaleLowerCase();}catch(_){continue;}
      const name=file.path.toLocaleLowerCase();let score=0,matched=[];
      for(const term of terms){if(name.includes(term)){score+=4;matched.push(term);}else if(content.includes(term)){score+=1;matched.push(term);}}
      if(score)candidates.push({path:file.path,fileHash:file.hash,score,matchedTerms:[...new Set(matched)].slice(0,10),source:"lexical"});
    }
    candidates.sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
    return {terms,candidates:candidates.slice(0,this.maxCandidateFiles)};
  }

  async map(projectRoot, inventory, canvasSnapshot, {sessionId=null}={}) {
    if (!canvasSnapshot) return null;
    const files = inventory.entries.filter(item => item.kind === "file" && item.coverage === "included"),available=new Map(files.map(item=>[item.path,item]));
    const lexical=new Map();
    for(const capsule of canvasSnapshot.capsules||[])lexical.set(capsule.id,await this.lexicalCandidates(projectRoot,files,capsule));
    let analysis=null;
    if(this.analyzer?.analyze){
      analysis=await this.analyzer.analyze({projectRoot,sessionId,canvasSnapshot,inventory:{fingerprint:inventory.fingerprint,coverage:inventory.coverage,paths:files.map(item=>item.path)},lexicalHints:[...lexical.entries()].map(([capsuleId,value])=>({capsuleId,paths:value.candidates.map(item=>item.path)})),outputSchema:IMPLEMENTATION_MAP_OUTPUT_SCHEMA});
      const output=analysis?.output;
      if(!output||typeof output.summary!=="string"||!Array.isArray(output.mappings))throw Object.assign(new Error("Capsule analyzer did not return a usable semantic map."),{code:"INVALID_CAPSULE_IMPLEMENTATION_MAP"});
    }
    const analyzedById=new Map((analysis?.output?.mappings||[]).filter(item=>item&&typeof item.capsuleId==="string").map(item=>[item.capsuleId,item]));
    const assertions = [], proposedPaths = new Set(), findings = [], evidence = [];
    for (const capsule of canvasSnapshot.capsules || []) {
      const lexicalValue=lexical.get(capsule.id)||{terms:[],candidates:[]},mapped=analyzedById.get(capsule.id);
      const requestedPaths=mapped&&Array.isArray(mapped.paths)?[...new Set(mapped.paths.map(String))]:[],rejectedPaths=requestedPaths.filter(value=>!available.has(value));
      const candidates=analysis?(mapped?requestedPaths.filter(value=>available.has(value)).slice(0,this.maxCandidateFiles).map(value=>({path:value,fileHash:available.get(value).hash,score:confidenceScore[mapped.confidence]||0,matchedTerms:[],source:"semantic"})):[]):lexicalValue.candidates;
      const confidence=candidates.length?(mapped?.confidence==="none"?"low":mapped?.confidence||((candidates[0]?.score||0)>=8?"high":"low")):"none";
      candidates.forEach(item=>proposedPaths.add(item.path));
      assertions.push({capsuleId:capsule.id,title:capsule.title,meaning:String(mapped?.meaning||capsule.title||"").slice(0,20000),terms:lexicalValue.terms,candidates,confidence,rejectedPaths,searchedScope:{includedFiles:files.length,unsupported:inventory.coverage.unsupported,unreadable:inventory.coverage.unreadable}});
      if (!candidates.length) {
        const evidenceId = `ev-map-${crypto.createHash("sha256").update(`${capsule.id}\0${inventory.fingerprint}`).digest("hex").slice(0, 16)}`;
        evidence.push({evidenceId,type:"searched-scope",method:"implementation-map",observedGeneration:0,projectFingerprint:inventory.fingerprint,logicalObject:{kind:"capsule",id:capsule.id},searchedTerms:lexicalValue.terms,searchedScope:{includedFiles:files.length,unsupported:inventory.coverage.unsupported,unreadable:inventory.coverage.unreadable},analyzerSummary:analysis?.output?.summary||null});
        findings.push({findingId:`finding-${evidenceId.slice(3)}`,checkerId:"scope-mapper",criterionId:"implementation-location",severity:"medium",confidence:"low",confirmation:"hypothesis",state:"active",claim:`Реализация капсулы «${capsule.title || capsule.id}» не обнаружена в доступной области.`,anchors:[{kind:"project",state:"unmapped"}],evidenceIds:[evidenceId]});
      }
    }
    let symbols = [], connections = [];
    if (this.codeMapService?.scan) {
      try {
        const graph = await this.codeMapService.scan(projectRoot);
        symbols = (graph?.symbols || graph?.nodes || []).filter(item => proposedPaths.has(item.filePath || item.path));
        const selectedIds=new Set((graph?.files||[]).filter(item=>proposedPaths.has(item.path)).flatMap(item=>[item.id,...(item.symbolIds||[])]));
        connections = (graph?.connections || graph?.edges || []).filter(item => selectedIds.has(item.from) || selectedIds.has(item.to));
      } catch (_) {}
    }
    return {canvasRevision:canvasSnapshot.canvasRevision,canvasHash:canvasSnapshot.hash,assertions,proposedPaths:[...proposedPaths].sort(),reviewedPaths:null,symbols,connections,findings,evidence,analysis:analysis?{summary:analysis.output.summary,threadId:analysis.threadId||null,turnId:analysis.turnId||null,modelId:analysis.modelId||null,reasoningEffort:analysis.reasoningEffort||null,usage:analysis.usage||null}:null};
  }
}

module.exports = {CapsuleImplementationMapService, termsFor, IMPLEMENTATION_MAP_OUTPUT_SCHEMA};
