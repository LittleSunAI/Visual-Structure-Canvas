"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");
const {markdownHeadings,extractHeading}=require("../idea-architect/markdown-sections");
const {nativePart}=require("../localization/workflow-instruction-selection");

function contextError(message,code="PROJECT_CONTEXT_REQUIRED_MISSING",details=null){const error=new Error(message);error.code=code;if(details)error.details=details;return error;}
function sha256(value){return `sha256:${crypto.createHash("sha256").update(value,"utf8").digest("hex")}`;}
function normalized(value){return String(value||"").replace(/\\/gu,"/").replace(/^\.\//u,"");}
function inside(root,relative){const target=path.resolve(root,...normalized(relative).split("/")),back=path.relative(root,target);if(!back||back.startsWith("..")||path.isAbsolute(back))throw contextError(`Context path escaped the project document root: ${relative}.`);return target;}
function artifactJson(stored,label){try{return JSON.parse(stored.artifact.serialized);}catch(error){throw contextError(`${label} is not valid JSON.`,"PROJECT_CONTEXT_REQUIRED_INVALID",{label,cause:String(error?.message||error)});}}
function parseAssignment(activation){try{const value=JSON.parse(String(activation?.objective||""));return value&&typeof value==="object"&&!Array.isArray(value)?value:null;}catch{return null;}}
function documentAliases(relative){const value=normalized(relative),aliases=new Set([value]);for(const prefix of ["thinker/","thinker/final/TECH/","final/TECH/"])if(value.startsWith(prefix))aliases.add(value.slice(prefix.length));aliases.add(path.posix.basename(value));return aliases;}
function matchDocument(documents,requested){const wanted=normalized(requested),matches=documents.filter(document=>document.aliases.has(wanted)||document.relativePath===wanted);return matches.length===1?matches[0]:null;}
function validateAdvisorHandoff(stored){
  if(stored?.receipt?.documentKind&&stored.receipt.documentKind!=="ADVISOR_HANDOFF")throw contextError("Advisor handoff reference points to another document kind.","PROJECT_CONTEXT_REQUIRED_INVALID");
  const value=artifactJson(stored,"Advisor handoff"),documents=Array.isArray(value?.documents)?value.documents:[],expected=["AGREEMENTS.md","USER_CONTEXT.md"];
  if(value?.schemaVersion!=="AdvisorHandoff.v1"||new Set(documents.map(item=>item?.relativePath)).size!==documents.length||documents.some(item=>!expected.includes(item?.relativePath)))throw contextError("Advisor handoff has an invalid document set.","PROJECT_CONTEXT_REQUIRED_INVALID");
  for(const document of documents)if(typeof document.content!=="string"||document.contentHash!==sha256(document.content))throw contextError(`Advisor handoff content hash is invalid: ${document.relativePath}.`,"PROJECT_CONTEXT_REQUIRED_CHANGED",{relativePath:document.relativePath});
  return value;
}
async function markdownFiles(root,current="thinker/final/TECH"){
  const directory=inside(root,current),entries=await fs.readdir(directory,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error)),result=[];
  for(const entry of entries){const relative=path.posix.join(current,entry.name);if(entry.isDirectory())result.push(...await markdownFiles(root,relative));else if(entry.isFile()&&entry.name.toLowerCase().endsWith(".md"))result.push(relative);}
  return result.sort();
}
async function jsonFiles(root,current="thinker/plan"){
  const directory=inside(root,current),entries=await fs.readdir(directory,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error)),result=[];
  for(const entry of entries){const relative=path.posix.join(current,entry.name);if(entry.isDirectory())result.push(...await jsonFiles(root,relative));else if(entry.isFile()&&entry.name.toLowerCase().endsWith(".json"))result.push(relative);}
  return result.sort();
}

class ProjectContextResolver{
  constructor({documentRootProvider,projectRootProvider,onWarning=null,linkedContextProvider=null}={}){
    if(typeof documentRootProvider!=="function"||typeof projectRootProvider!=="function")throw contextError("ProjectContextResolver requires document and product root providers.","PROJECT_CONTEXT_CONFIGURATION_INVALID");
    if(onWarning!==null&&typeof onWarning!=="function")throw contextError("onWarning must be a function.","PROJECT_CONTEXT_CONFIGURATION_INVALID");
    if(linkedContextProvider!==null&&typeof linkedContextProvider!=="function")throw contextError("Linked context provider must be a backend function.","PROJECT_CONTEXT_CONFIGURATION_INVALID");
    this.documentRootProvider=documentRootProvider;this.projectRootProvider=projectRootProvider;this.onWarning=onWarning;this.linkedContextProvider=linkedContextProvider;
  }

  async resolve({runtime,run,activation,part=nativePart}={}){
    if(!runtime||typeof runtime.readDocumentReference!=="function"||!run||!activation)throw contextError("Project context resolution requires runtime, run and activation.","PROJECT_CONTEXT_CONFIGURATION_INVALID");
    const documentRoot=await this.documentRootProvider(run.projectId),projectRoot=await this.projectRootProvider(run.projectId),warnings=[],attachments=[],deliveredSources=[],editableMaterials=[],parts=[],refreshParts=[];
    const block=(label,reference,body)=>[
      part("context-open",{label}),reference?part("context-reference",{reference}):"",String(body),part("context-close",{label})
    ].filter(Boolean).join("\n");
    const linkedUiCanon=run.executionParent?.ownerType==="ui-design";
    // Large canon stays complete in existing read-only files at every linked
    // UI stage, including correction planning; small canon stays inline.
    const canonBlock=(label,reference,body,file,nativeRevision=false)=>block(label,reference,linkedUiCanon&&Buffer.byteLength(String(body),"utf8")>16*1024
      ?part("context-canon-file",{file,hash:sha256(body),format:part(nativeRevision?"context-canon-native":"context-canon-text")})
      :body);
    const warn=(code,message,details={})=>{const warning={code,message,...details};warnings.push(warning);this.onWarning?.({projectId:run.projectId,runId:run.runId,workItemId:activation.workItemId,...warning});};
    const readRevision=async(field,{required=false}={})=>{
      const reference=run.documentRefs?.[field];
      if(!reference){if(required)throw contextError(`Required ${field} reference is absent.`,"PROJECT_CONTEXT_REQUIRED_MISSING",{field});warn("PROJECT_CONTEXT_OPTIONAL_MISSING",part("context-optional-missing",{field}),{field});return null;}
      try{return {reference,stored:await runtime.readDocumentReference(reference)};}
      catch(error){if(required)throw contextError(`Required ${field} reference cannot be opened.`,"PROJECT_CONTEXT_REQUIRED_UNREADABLE",{field,reference,cause:String(error?.message||error)});warn("PROJECT_CONTEXT_OPTIONAL_UNREADABLE",part("context-optional-unreadable",{field}),{field,reference});return null;}
    };
    const task=await readRevision("taskSnapshot",{required:true});parts.push(block("CURRENT TASK",task.reference,task.stored.artifact.serialized));attachments.push({name:"project-current-task.json",sourcePath:this.#artifactPath(documentRoot,task.reference)});
    let taskValue=null;try{taskValue=JSON.parse(task.stored.artifact.serialized);}catch{}
    for(const protectedPath of Array.isArray(taskValue?.protect)?taskValue.protect:[]){
      const relative=normalized(protectedPath);if(!relative||relative.startsWith("../")||path.isAbsolute(relative))throw contextError(`Protected path is invalid: ${protectedPath}.`,"PROJECT_CONTEXT_REQUIRED_INVALID",{protectedPath:String(protectedPath)});
      const file=path.resolve(projectRoot,...relative.split("/")),back=path.relative(projectRoot,file);if(back.startsWith("..")||path.isAbsolute(back))throw contextError(`Protected path escaped the project root: ${protectedPath}.`,"PROJECT_CONTEXT_REQUIRED_INVALID",{protectedPath:String(protectedPath)});
      if(!await fs.stat(file).then(value=>value.isFile()).catch(()=>false)){warn("PROJECT_CONTEXT_PROTECTED_MISSING",part("context-protected-missing",{path:String(protectedPath)}),{protectedPath:String(protectedPath)});continue;}
      attachments.push({name:`protected-${relative.replace(/[^A-Za-zА-Яа-яЁё0-9._-]+/gu,"_")}`,sourcePath:file});
    }
    const advisorHandoff=run.documentRefs?.advisorHandoff?await readRevision("advisorHandoff",{required:true}):null;
    if(advisorHandoff){validateAdvisorHandoff(advisorHandoff.stored);parts.push(block("ADVISOR HANDOFF",advisorHandoff.reference,advisorHandoff.stored.artifact.serialized));attachments.push({name:"project-advisor-handoff.json",sourcePath:this.#artifactPath(documentRoot,advisorHandoff.reference)});}
    // SOURCE_IDEA is mandatory only for the first bootstrap gate. A later
    // Advisor resend starts directly at TECH from its own immutable Advisor
    // handoff and CURRENT_TASK snapshot, not from the first run's provenance.
    const sourceRequired=run.stage==="SOURCE_IDEA_CHECK",source=(sourceRequired||Boolean(run.documentRefs?.sourceIdea))?await readRevision("sourceIdea",{required:sourceRequired}):null;
    if(source){parts.push(block("SOURCE IDEA",source.reference,source.stored.artifact.serialized));attachments.push({name:"project-source-idea.md",sourcePath:this.#artifactPath(documentRoot,source.reference)});}
    const taskInput=run.acceptedInputSet?.taskInputSnapshot||null;
    if(taskInput){
      const includeRoles=run.stage==="TECH"&&!run.acceptedInputSet.hasTech?new Set(["idea","supplemental"]):new Set(["supplemental"]);
      for(const item of taskInput.documents||[]){
        if(!includeRoles.has(item.role))continue;
        const file=path.resolve(item.snapshotPath),attachmentRoot=path.join(path.resolve(documentRoot),"task-attachments"),back=path.relative(attachmentRoot,file);if(!back||back.startsWith("..")||path.isAbsolute(back))throw contextError(`Prepared task document escaped its immutable storage: ${item.relativePath}.`,"PROJECT_CONTEXT_REQUIRED_INVALID",{relativePath:item.relativePath});const body=await fs.readFile(file,"utf8").catch(error=>{throw contextError(`Required prepared task document cannot be opened: ${item.relativePath}.`,"PROJECT_CONTEXT_REQUIRED_UNREADABLE",{relativePath:item.relativePath,cause:String(error?.message||error)});});
        if(sha256(body)!==item.contentHash)throw contextError(`Prepared task document changed after launch: ${item.relativePath}.`,"PROJECT_CONTEXT_REQUIRED_CHANGED",{relativePath:item.relativePath});
        parts.push(block(`PREPARED TASK DOCUMENT ${item.relativePath}`,`task-input:${taskInput.snapshotHash}`,body));
        attachments.push({name:`task-input-${item.relativePath.replace(/[^A-Za-zА-Яа-яЁё0-9._-]+/gu,"_")}`,sourcePath:file});
      }
    }
    if(run.route==="DIRECT"){
      const direct=await readRevision("directOrder",{required:true});parts.push(block("DIRECT ORDER",direct.reference,direct.stored.artifact.serialized));attachments.push({name:"project-direct-order.json",sourcePath:this.#artifactPath(documentRoot,direct.reference)});
    }

    const assignment=parseAssignment(activation),sectionRequests=Array.isArray(assignment?.step?.technicalSections)?assignment.step.technicalSections:[],stepScoped=run.stage==="EXECUTION"&&run.settingsSnapshot?.usePlan&&run.settingsSnapshot?.executionMode==="steps"&&sectionRequests.length>0,verificationTarget=/#verification-plan$/u.test(String(activation.targetRef||""));
    let verificationTechReferences=[];
    const liveTechStage=run.stage==="TECH"&&(activation.role==="documentChecker"||verificationTarget);
    const needsTech=run.route==="PROJECT"&&!["SOURCE_IDEA_CHECK","TECH"].includes(run.stage),techRef=run.documentRefs?.techManifest?await readRevision("techManifest",{required:needsTech}):null;
    if(needsTech&&!techRef)throw contextError("Accepted TECH is required for this project assignment.");
    if(techRef&&!liveTechStage){
      const manifest=artifactJson(techRef.stored,"Accepted TECH manifest"),documents=[];
      if(!Array.isArray(manifest.documents)||manifest.documents.length===0)throw contextError("Accepted TECH manifest contains no documents.","PROJECT_CONTEXT_REQUIRED_INVALID");
      for(const entry of manifest.documents){
        const relativePath=normalized(entry?.path),required=!stepScoped||sectionRequests.some(request=>documentAliases(relativePath).has(normalized(request?.document))),file=inside(documentRoot,relativePath);let body;
        try{body=await fs.readFile(file,"utf8");}catch(error){if(required)throw contextError(`Required TECH document cannot be opened: ${relativePath}.`,"PROJECT_CONTEXT_REQUIRED_UNREADABLE",{relativePath,cause:String(error?.message||error)});warn("PROJECT_CONTEXT_TECH_FILE_UNREADABLE",part("context-tech-unreadable",{path:relativePath}),{relativePath});continue;}
        if(entry.hash&&sha256(body)!==entry.hash)warn("PROJECT_CONTEXT_TECH_FILE_CHANGED",part("context-tech-changed",{path:relativePath}),{relativePath});
        const headingList=markdownHeadings(body).map(item=>item.title),document={relativePath,file,body,aliases:documentAliases(relativePath),headings:new Set(headingList)};documents.push(document);attachments.push({name:`tech-${relativePath.replace(/[^A-Za-zА-Яа-яЁё0-9._-]+/gu,"_")}`,sourcePath:file});
        verificationTechReferences.push({document:relativePath,headings:[...new Set(headingList.filter(title=>headingList.filter(item=>item===title).length===1))]});
      }
      attachments.push({name:"accepted-tech-manifest.json",sourcePath:this.#artifactPath(documentRoot,techRef.reference)});
      if(stepScoped){
        for(const request of sectionRequests){const document=matchDocument(documents,request.document);if(!document){parts.push(block("TECH SECTION MISSING",techRef.reference,part("context-tech-missing",{document:String(request.document)})));continue;}for(const heading of request.headings||[]){const content=extractHeading(document.body,String(heading));parts.push(block(`TECH SECTION ${document.relativePath} → ${heading}`,techRef.reference,content||part("context-tech-heading-missing",{body:document.body})));}}
      }else{
        for(const document of documents)parts.push(canonBlock(`TECH DOCUMENT ${document.relativePath}`,techRef.reference,document.body,document.file));
      }
      if(run.stage==="PLAN"){const referenceBlock=block(part("context-plan-tech-index"),techRef.reference,JSON.stringify({documents:documents.map(document=>({document:document.relativePath,headings:[...document.headings]}))},null,2));parts.push(referenceBlock);refreshParts.push(referenceBlock);}
    }
    if(run.stage==="TECH"&&(liveTechStage||(!techRef&&(activation.role==="documentChecker"||verificationTarget)))){
      const liveFiles=await markdownFiles(documentRoot);
      if(!liveFiles.length)parts.push(block("TECH DRAFT",null,part("context-tech-draft-empty")));
      for(const relativePath of liveFiles){const file=inside(documentRoot,relativePath),body=await fs.readFile(file,"utf8"),headingList=markdownHeadings(body).map(item=>item.title),draftBlock=block(`TECH DRAFT ${relativePath}`,null,body);attachments.push({name:`tech-draft-${relativePath.replace(/[^A-Za-zА-Яа-яЁё0-9._-]+/gu,"_")}`,sourcePath:file});parts.push(draftBlock);refreshParts.push(draftBlock);verificationTechReferences.push({document:relativePath,headings:[...new Set(headingList.filter(title=>headingList.filter(item=>item===title).length===1))]});}
      if(verificationTarget&&activation.role==="documentChecker"){
        const relativePath="thinker/VERIFICATION_PLAN.json",file=inside(documentRoot,relativePath),body=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
        const draftBlock=block("VERIFICATION PLAN DRAFT",null,body??part("context-verification-draft-empty"));if(body!==null)attachments.push({name:"verification-plan-draft.json",sourcePath:file});parts.push(draftBlock);refreshParts.push(draftBlock);
      }
    }
    if(verificationTarget){
      const usable=verificationTechReferences.filter(item=>item.headings.length);
      if(!usable.length)parts.push(block("VERIFICATION TECH REFERENCES",null,part("context-verification-headings-empty")));
      const referenceBlock=block(part("context-verification-tech-index"),null,JSON.stringify({documents:usable},null,2));parts.push(referenceBlock);refreshParts.push(referenceBlock);
    }

    if(run.stage==="PLAN"){
      const target=String(activation.targetRef||""),available=await jsonFiles(documentRoot),wanted=[];
      if(/#plan-map$/u.test(target))wanted.push("thinker/plan/PLAN.json");
      else {const group=/#plan-group=([^#]+)$/u.exec(target);if(group){const relative=decodeURIComponent(group[1]);wanted.push("thinker/plan/PLAN.json",`thinker/plan/${relative}`);const mapPath=inside(documentRoot,"thinker/plan/PLAN.json"),map=await fs.readFile(mapPath,"utf8").then(JSON.parse).catch(()=>null),entry=Array.isArray(map?.groups)?map.groups.find(item=>item?.file===relative):null;const entryBlock=block("PLAN GROUP MAP ENTRY",null,entry?JSON.stringify(entry,null,2):part("context-plan-group-missing",{path:relative}));parts.push(entryBlock);refreshParts.push(entryBlock);}}
      if(/#plan-whole$/u.test(target)){
        // Match the native acceptor's package: map plus declared ordered groups.
        // Old live drafts stay readable, but are not new executable assignments.
        const relative="thinker/plan/PLAN.json",map=await fs.readFile(inside(documentRoot,relative),"utf8").then(JSON.parse).catch(error=>{if(error.code==="ENOENT"||error instanceof SyntaxError)return null;throw error;});
        wanted.splice(0,wanted.length,relative,...(Array.isArray(map?.groups)?map.groups.filter(entry=>typeof entry?.file==="string").map(entry=>`thinker/plan/${entry.file}`):[]));
        const outside=available.filter(file=>!wanted.includes(file)),scopeBlock=block("CURRENT PLAN PACKAGE SCOPE",null,part("context-plan-package",{outside:outside.join(", ")||part("context-plan-package-none")}));
        parts.push(scopeBlock);refreshParts.push(scopeBlock);
      }
      const required=activation.role!=="thinker"?wanted:wanted.filter(item=>item==="thinker/plan/PLAN.json"&&/#plan-group=/u.test(target));
      for(const relativePath of [...new Set(wanted)]){
        if(!available.includes(relativePath)){if(required.includes(relativePath)){const emptyBlock=block(`LIVE PLAN DOCUMENT ${relativePath}`,null,part("context-live-plan-empty"));parts.push(emptyBlock);refreshParts.push(emptyBlock);}continue;}
        const file=inside(documentRoot,relativePath),body=await fs.readFile(file,"utf8"),liveBlock=block(`LIVE PLAN DOCUMENT ${relativePath}`,null,body);attachments.push({name:`plan-live-${relativePath.replace(/[^A-Za-zА-Яа-яЁё0-9._-]+/gu,"_")}`,sourcePath:file});parts.push(liveBlock);refreshParts.push(liveBlock);
      }
    }

    if(run.settingsSnapshot?.usePlan&&run.documentRefs?.planManifest){const plan=await readRevision("planManifest",{required:["EXECUTION","FINAL_CHECKS","VERIFICATION_PLAN_CHECKS"].includes(run.stage)});if(plan){const file=this.#artifactPath(documentRoot,plan.reference);attachments.push({name:"accepted-plan-package.json",sourcePath:file});if(!stepScoped)parts.push(canonBlock("ACCEPTED PLAN PACKAGE",plan.reference,plan.stored.artifact.serialized,file,true));}}
    if(activation.specificationContext){
      const context=activation.specificationContext,refs=[...new Set(context.inputRefs||[])];
      if(["CHECK","ANALYZE","EDIT","SET_CHECK","EXECUTE","RESULT_CHECK"].includes(context.purpose)&&!refs.length)throw contextError("Specification assignment has no immutable input revisions.","PROJECT_CONTEXT_REQUIRED_MISSING");
      for(const [index,reference] of refs.entries()){
        if(Object.values(run.documentRefs||{}).includes(reference))continue;
        let stored;try{stored=await runtime.readDocumentReference(reference);}catch(error){throw contextError(`Required specification input cannot be opened: ${reference}.`,"PROJECT_CONTEXT_REQUIRED_UNREADABLE",{reference,cause:String(error?.message||error)});}
        const kind=String(stored.receipt?.documentKind||stored.artifact?.documentKind||"SPECIFICATION"),label=`SPECIFICATION INPUT ${index+1} · ${kind}`,content=stored.artifact.serialized,specBlock=block(label,reference,content),file=this.#artifactPath(documentRoot,reference);
        // Linked UI preparation may accumulate many immutable specifications.
        // Deliver their complete native artifacts as existing read-only files,
        // rather than repeating every earlier page/unit in each next request.
        const deliveredBlock=run.executionParent?.ownerType==="ui-design"?block(label,reference,part("context-spec-file",{file,hash:sha256(content)})):specBlock;
        parts.push(deliveredBlock);refreshParts.push(deliveredBlock);attachments.push({name:`specification-${index+1}-${kind.toLowerCase()}.${kind==="SPEC_ANALYSIS"?"json":"md"}`,sourcePath:file});
      }
      const binding=block("SPECIFICATION BINDING",null,JSON.stringify({epoch:context.epoch,purpose:context.purpose,unitId:context.unitId||null,inputRefs:refs},null,2));parts.push(binding);refreshParts.push(binding);
    }
    if(activation.role==="executor"&&run.stage==="EXECUTION"&&run.settingsSnapshot?.executionMode==="steps"&&Object.values(run.workItems||{}).some(item=>item.role==="stepVerifier"&&item.dependsOn?.includes(activation.workItemId)&&!["DONE","CANCELLED"].includes(item.state))){
      parts.push(block("EXECUTOR LOCAL HANDOFF",null,part("context-executor-local-handoff")));
    }
    if(activation.role==="stepVerifier"&&run.stage==="EXECUTION"&&run.settingsSnapshot?.usePlan){
      const refs=[run.documentRefs.techManifest,run.documentRefs.planManifest,...(activation.specificationContext?.purpose==="RESULT_CHECK"?activation.specificationContext.inputRefs:[])].filter(Boolean);
      const note=block("LOCAL CHECK DOCUMENT OWNERS",null,part("context-local-check-owners",{references:refs.join("\n")}));parts.push(note);refreshParts.push(note);
    }
    if(run.settingsSnapshot?.verificationPlanEnabled&&run.documentRefs?.verificationPlan){const verification=await readRevision("verificationPlan",{required:run.stage==="VERIFICATION_PLAN_CHECKS"});if(verification){attachments.push({name:"accepted-verification-plan.json",sourcePath:this.#artifactPath(documentRoot,verification.reference)});parts.push(block("VERIFICATION PLAN",verification.reference,verification.stored.artifact.serialized));}}

    for(const material of Array.isArray(taskValue?.materials)?taskValue.materials:[]){
      const relative=normalized(material);if(!relative||relative.startsWith("../")||path.isAbsolute(relative)){warn("PROJECT_CONTEXT_MATERIAL_INVALID",part("context-material-invalid",{material:String(material)}),{material:String(material)});continue;}
      const file=path.resolve(projectRoot,...relative.split("/")),back=path.relative(projectRoot,file);if(back.startsWith("..")||path.isAbsolute(back)){warn("PROJECT_CONTEXT_MATERIAL_INVALID",part("context-material-outside",{material:String(material)}),{material:String(material)});continue;}
      const available=await fs.stat(file).then(value=>value.isFile()).catch(()=>false);if(!available){warn("PROJECT_CONTEXT_MATERIAL_MISSING",part("context-material-missing",{material:String(material)}),{material:String(material)});continue;}
      const source={name:`material-${path.basename(file)}`,sourcePath:file};
      if(activation.mutating&&!relative.startsWith("canvas-advisor-materials/")&&!relative.startsWith(".canvas-advisor-materials/")&&!relative.startsWith("ui-design-input/")){
        const body=await fs.readFile(file,"utf8");deliveredSources.push(source);editableMaterials.push({relativePath:relative,sourcePath:file});parts.push(block(`PRODUCT MATERIAL ${relative}`,null,body));
      }else attachments.push(source);
    }
    // Opt-in backend extension only for a durably linked native run. Typed
    // assets stay out of ordinary UTF-8 attachments and their size limits;
    // the provider verifies its native parent/immutable refs before delivery.
    const linked=run.executionParent&&this.linkedContextProvider?await this.linkedContextProvider({runtime,run,activation,part}):null;
    if(linked&&(typeof linked.bootstrapText!=="string"||!Array.isArray(linked.readablePaths)||linked.readablePaths.some(file=>typeof file!=="string"||!path.isAbsolute(file))))throw contextError("Linked context provider returned invalid addressed data.","PROJECT_CONTEXT_REQUIRED_INVALID");
    if(linked)parts.push(linked.bootstrapText);
    const uniqueAttachments=[...new Map(attachments.map(item=>[path.resolve(item.sourcePath).toLowerCase(),item])).values()];
    const readablePaths=[...new Set([...uniqueAttachments.map(item=>path.resolve(item.sourcePath)),...(linked?.readablePaths||[]).map(file=>path.resolve(file))])];
    const deliveredDocuments=[];
    const uniqueDelivered=[...new Map([...uniqueAttachments,...deliveredSources].map(item=>[path.resolve(item.sourcePath).toLowerCase(),item])).values()];
    for(const item of uniqueDelivered){
      const sourcePath=path.resolve(item.sourcePath),contentHash=await fs.readFile(sourcePath).then(value=>`sha256:${crypto.createHash("sha256").update(value).digest("hex")}`).catch(()=>null);
      deliveredDocuments.push({name:item.name,sourcePath,contentHash});
    }
    const warningText=warnings.length?[part("context-warning"),...warnings.map(item=>`- ${item.message}`)].join("\n"):"";
    const readableManifest=[part("context-readable"),...uniqueAttachments.map(item=>`- ${item.name}: ${path.resolve(item.sourcePath)}`)].join("\n");
    const editableManifest=editableMaterials.length?[part("context-editable"),...editableMaterials.map(item=>`- ${item.relativePath}: ${item.sourcePath}`)].join("\n"):"";
    const bootstrapText=["ProjectContextPackage.v1",part(stepScoped?"context-mode-step":"context-mode-whole"),part("context-canon"),readableManifest,editableManifest,warningText,...parts].filter(Boolean).join("\n\n");
    const contextHash=sha256(bootstrapText),refreshText=refreshParts.length?["ProjectContextRefresh.v1",part("context-refresh"),...refreshParts].join("\n\n"):"",refreshHash=sha256(refreshText);
    return {bootstrapText,refreshText,refreshHash,attachments:uniqueAttachments,readablePaths,warnings,mode:stepScoped?"step":"whole",contextHash,deliveryManifest:{schemaVersion:"ProjectContextDelivery.v1",contextHash,mode:stepScoped?"step":"whole",bootstrapText,documents:deliveredDocuments,warnings:warnings.map(item=>({...item}))}};
  }

  #artifactPath(documentRoot,reference){const relative=String(reference||"").split("?",1)[0].replace(/^ia\/w\/[^/]+\//u,"");return inside(documentRoot,relative);}
}

module.exports={ProjectContextResolver,extractHeading,markdownHeadings,validateAdvisorHandoff};
