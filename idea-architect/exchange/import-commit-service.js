"use strict";

const fs = require("fs/promises");
const path = require("path");
const {writeAtomic, writeJsonAtomic, sha256, now, withLock} = require("../atomic-store");
const {identifier} = require("./exchange-store");
const {PATHS} = require("./package-format");
const {understandingTemplate, ideasTemplate, finalTemplate} = require("./package-mapper");
const {ensureDiskSpace}=require("./disk-space");

function subjectMetadata(snapshot) {
  const subject = snapshot?.subject || {};
  return {kind:"capsule",type:"CAPSULE",id:String(subject.id),title:String(subject.title || subject.id)};
}

function coverageReport(content) {
  const lines = [
    "# Проверка импортированной идеи", "",
    "Источник проверки: IMPORT_VALIDATION", "",
    "- Единая идея: " + content.idea,
    "- Развивающие разделы источника: " + (content.source_sections?.development || "INCOMPLETE"),
    "- Канонический раздел источника: " + (content.source_sections?.canonical || "INCOMPLETE"),
    "- Требуется содержательная проверка: " + (content.requires_content_review ? "да" : "нет"),
    "",
    "## Доказательства", ""
  ];
  for (const [document, evidence] of Object.entries(content.evidence || {})) {
    if (!evidence) continue;
    lines.push("### " + document, "");
    for (const [id, item] of Object.entries(evidence.evidence || {})) lines.push("- " + id + ": " + (item.confirmed ? "подтверждено" : "не подтверждено"));
    lines.push("");
  }
  return lines.join("\n");
}

async function readQuarantineText(quarantineRoot, packagePath, fallback) {
  try { return await fs.readFile(path.join(quarantineRoot,...packagePath.split("/")),"utf8"); }
  catch (error) { if (error?.code === "ENOENT") return fallback; throw error; }
}

class ImportCommitService {
  constructor({ideaStore,exchangeStore,diskSpaceChecker=ensureDiskSpace}) {
    this.ideaStore = ideaStore;
    this.exchangeStore = exchangeStore;
    this.diskSpaceChecker=diskSpaceChecker;
  }

  async completePublication({operationId,workspaceId,importId}) {
    const workspace=await this.ideaStore.getWorkspace(workspaceId);
    const metadata=workspace.metadata;
    await this.ideaStore.mutateIndex(index=>{
      if (!index.workspaces.some(item=>item.idea_workspace_id===workspaceId)) {
        index.workspaces.unshift({idea_workspace_id:workspaceId,title:metadata.title,subject:metadata.subject,based_on:null,current_stage:metadata.current_stage,idea_readiness:metadata.idea_readiness,status:"ACTIVE",updated_at:metadata.created_at});
      }
      index.last_opened_workspace_id=workspaceId;
      index.last_opened_at=index.last_opened_at || metadata.created_at;
      return index;
    });
    await this.exchangeStore.mutateOperation(operationId,current=>({...current,private:{...(current.private||{}),commit:{workspace_id:workspaceId,import_id:importId,phase:"index_published"}}}));
    const origin=metadata.exchange_origin||{};
    const receipt={
      schema_version:1,import_id:importId,operation_id:operationId,workspace_id:workspaceId,capsule_id:metadata.subject.id,
      origin:origin.origin||"unverified",package_line_id:origin.package_line_id||null,generation:origin.generation||null,
      fingerprint:origin.fingerprint,snapshot_id:origin.snapshot_id||null,snapshot_status:origin.snapshot_status,evidence_id:origin.evidence_id||importId,completed_at:now()
    };
    await this.exchangeStore.writeImportReceipt(receipt);
    await this.exchangeStore.mutateOperation(operationId,current=>({...current,private:{...(current.private||{}),commit:{workspace_id:workspaceId,import_id:importId,phase:"receipt_published"}}}));
    if (origin.package_line_id && origin.generation) await this.exchangeStore.registerDuplicate({lineId:origin.package_line_id,generation:origin.generation,fingerprint:origin.fingerprint,importId,workspaceId});
    await this.exchangeStore.mutateOperation(operationId,current=>({...current,private:{...(current.private||{}),commit:{workspace_id:workspaceId,import_id:importId,phase:"completed"}}}));
    return workspace;
  }

  async recover(operation) {
    const commit=operation?.private?.commit;
    if (!commit?.workspace_id || !commit?.import_id) return null;
    const target=this.ideaStore.paths.workspace(commit.workspace_id).root;
    const exists=await fs.lstat(target).then(stat=>stat.isDirectory()&&!stat.isSymbolicLink()).catch(error=>error?.code==="ENOENT"?false:Promise.reject(error));
    if (!exists) {
      await fs.rm(this.exchangeStore.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});
      return null;
    }
    return withLock(this.exchangeStore.paths.root+".mutation",()=>this.completePublication({operationId:operation.operation_id,workspaceId:commit.workspace_id,importId:commit.import_id}));
  }

  async commit(options={}){return withLock(this.exchangeStore.paths.operation(options.operationId)+".commit",()=>this.commitLocked(options));}

  async commitLocked({operationId,assessment,subjectSnapshot,title = null}) {
    const existing = await this.exchangeStore.getOperation(operationId,{includePrivate:true});
    if (existing?.result?.workspace_id) return this.ideaStore.getWorkspace(existing.result.workspace_id);
    if(existing?.private?.commit?.workspace_id){const recovered=await this.recover(existing);if(recovered)return recovered;}
    const workspaceId = identifier("ia-import");
    const importId = identifier("import");
    const workspaceStorageKey=await this.ideaStore.registerWorkspaceStorage(workspaceId);
    const targetPaths = this.ideaStore.paths.workspace(workspaceId);
    const txRoot = this.exchangeStore.paths.transaction(operationId);
    const buildRoot = path.join(txRoot,"commit","workspace");
    const quarantineRoot = assessment.quarantine_root;
    const createdAt = now();
    const subject = subjectMetadata(subjectSnapshot);
    const content = assessment.content;
    const ideaConfirmed = content.idea === "IDEA_CONFIRMED";
    const understanding = await readQuarantineText(quarantineRoot,PATHS.understanding,understandingTemplate());
    const ideas = await readQuarantineText(quarantineRoot,PATHS.ideas,ideasTemplate());
    const notes = await readQuarantineText(quarantineRoot,PATHS.notes,"# Блокнот-заметки\n\n");
    const finalIdea = await readQuarantineText(quarantineRoot,PATHS.finalIdea,finalTemplate());
    const humanBrief = await readQuarantineText(quarantineRoot,PATHS.humanBrief,"# Кратко для человека\n\n");
    const canonicalCandidate=content.source_sections?.canonical!=="INCOMPLETE";
    const ideaDocument=canonicalCandidate?finalIdea:["# Импортированная идея","","## Понимание","",understanding,"","## Решения и развитие","",ideas].join("\n");
    const decisionsDocument=["# Решения импортированной идеи","",ideas].join("\n");
    const notesDocument=[notes.trim(),"","## Краткое описание из пакета","",humanBrief.trim(),"","## Отчёт проверки импорта","",coverageReport(content)].join("\n").trim()+"\n";
    const ideaHash = sha256(ideaDocument);
    const metadata = {
      schema_version:3,
      flow_version:2,
      workspace_id:workspaceId,
      idea_workspace_id:workspaceId,
      storage_key:workspaceStorageKey,
      project_id:this.ideaStore.projectId,
      title:String(title || "Импортированная идея · " + subject.title).replace(/\s+/g," ").trim().slice(0,180),
      subject,
      supporting_refs:[],
      based_on:null,
      autonomy_mode:"COLLABORATIVE",
      access_mode:"partial",
      prompt_set_version:"2026-09-05.independent-active-technical.1",
      current_stage:"IDEA",
      contract_generation:ideaConfirmed ? 1 : 0,
      idea_generation:ideaConfirmed ? 1 : 0,
      idea_revision:1,
      auxiliary_document_revisions:{"DECISIONS.md":1,"NOTES.md":1},
      subject_snapshot_hash:"sha256:" + sha256(JSON.stringify(subjectSnapshot || {})),
      idea_readiness:ideaConfirmed ? "IDEA_READY" : "IDEA_IN_PROGRESS",
      latest_successful_idea_result:ideaConfirmed ? {
        check_id:identifier("idea-check-import"),
        idea_revision:1,
        artifact_path:"IDEA.md",
        artifact_hash:"sha256:"+ideaHash,
        verification_source:"IMPORT_VALIDATION",
        evidence_id:importId,
        completed_at:createdAt
      } : null,
      implementation_packages:[],
      technical_workspace_ids:[],
      active_technical_workspace_id:null,
      plan_workspace_ids:[],
      status:"ACTIVE",
      stale_scopes:[],
      exchange_origin:{
        import_id:importId,
        capsule_id:subject.id,
        origin:assessment.origin,
        package_line_id:assessment.manifest?.package_line_id || null,
        generation:assessment.manifest?.generation || null,
        fingerprint:assessment.fingerprint,
        source_kind:assessment.manifest?.source?.kind || "unverified",
        snapshot_id:assessment.snapshot?.snapshot_id || null,
        snapshot_status:assessment.snapshot_status,
        evidence_id:importId
      },
      archived_at:null,
      created_at:createdAt,
      updated_at:createdAt
    };
    const sessions = {
      schema_version:1,
      stages:{
        ...(ideaConfirmed ? {"IDEA:idea":{stage:"IDEA",last_outcome:"READY_TO_TRANSITION",last_revision:1,verification_source:"IMPORT_VALIDATION",evidence_id:importId,updated_at:createdAt}} : {})
      },
      updated_at:createdAt
    };
      const viewState = {schema_version:1,camera:{zoom:1,pan_x:0,pan_y:0},cameras:{idea:{zoom:1,pan_x:0,pan_y:0}},camera_initialized:false,expanded_stage:metadata.current_stage,hidden_documents:[],stage_documents:{},document_column_widths:{},document_row_heights:{},document_reading_preferences:{font_size:18,brightness:100},document_revisions:{},global_toc_open:false,updated_at:createdAt};
    const importedMaterialEntries=(assessment.accepted||[]).filter(entry=>entry.classification==="foundation_material");
    const importedMaterials=importedMaterialEntries.map((entry,index)=>{const relative=entry.path.slice((PATHS.materials+"/").length),extension=path.extname(relative).toLowerCase(),kind=entry.media_class==="archive"||extension===".zip"?"archive":[".png",".jpg",".jpeg",".webp"].includes(extension)?"image":"document",id=identifier("material-import");return {id,name:path.basename(relative),extension,kind,size:entry.byte_length,role:"FOUNDATION",order:index,snapshot_status:"COPIED",snapshot_hash:`sha256:${entry.sha256}`,snapshot_error:null,delivery:"durable_copy",path:`materials/imported/${importId}/${relative}`,attached_at:createdAt};});
    const foundation = {schema_version:1,status:"COMPLETED",revision:1,intent_text:String(subjectSnapshot?.subject?.description || ""),include_implementation:false,material_ids:importedMaterials.map(item=>item.id),active_launch_id:null,completed_launch_id:null,created_at:createdAt,updated_at:createdAt,completed_at:createdAt};
    await this.diskSpaceChecker(path.dirname(targetPaths.root),Number(assessment.archive?.total_uncompressed_bytes||0)+Number(assessment.archive?.bytes||0));
    await fs.mkdir(path.dirname(targetPaths.root),{recursive:true});
    return withLock(this.exchangeStore.paths.root + ".mutation", async () => {
      await fs.rm(path.join(txRoot,"commit"),{recursive:true,force:true});
      await Promise.all([
        fs.mkdir(path.join(buildRoot,"idea","branches"),{recursive:true}),
        fs.mkdir(path.join(buildRoot,"technical"),{recursive:true}),
        fs.mkdir(path.join(buildRoot,"plans"),{recursive:true}),
        fs.mkdir(path.join(buildRoot,"source","exchange",importId),{recursive:true}),
        fs.mkdir(path.join(buildRoot,"materials"),{recursive:true}),
        fs.mkdir(path.join(buildRoot,"revisions"),{recursive:true}),
        fs.mkdir(path.join(buildRoot,".tx"),{recursive:true}),
        fs.mkdir(path.join(buildRoot,".journal"),{recursive:true}),
        fs.mkdir(path.join(buildRoot,"archive"),{recursive:true})
      ]);
      await Promise.all([
        writeJsonAtomic(path.join(buildRoot,"IDEA_WORKSPACE.json"),metadata),
        writeJsonAtomic(path.join(buildRoot,"VIEW_STATE.json"),viewState),
        writeJsonAtomic(path.join(buildRoot,"STAGE_SESSIONS.json"),sessions),
        writeJsonAtomic(path.join(buildRoot,"FOUNDATION.json"),foundation),
        writeJsonAtomic(path.join(buildRoot,"materials","ATTACHMENTS_MANIFEST.json"),{schema_version:1,updated_at:createdAt,materials:importedMaterials}),
        writeJsonAtomic(path.join(buildRoot,"source","SOURCE_MANIFEST.json"),{
          schema_version:1,captured_at:createdAt,subject,canvas_revision:subjectSnapshot?.revision || null,
          capsule_ids:[subject.id],subject_snapshot_hash:metadata.subject_snapshot_hash,supporting_refs:[],based_on:null,
          context_boundary:{product_root:"READ_ONLY_ON_DEMAND",phase_1_code_context:"OPTIONAL",phase_2_code_context:"ENABLED"},snapshot:subjectSnapshot || null,
          exchange_origin:metadata.exchange_origin
        }),
        writeJsonAtomic(path.join(buildRoot,"source","exchange",importId,"IMPORT_MANIFEST.json"),{
          schema_version:1,import_id:importId,origin:assessment.origin,integrity:assessment.integrity,
          snapshot_status:assessment.snapshot_status,fingerprint:assessment.fingerprint,content:assessment.content,
          accepted:assessment.accepted,rejected:assessment.rejected,missing:assessment.missing,recovery_ai:assessment.recovery_ai||null
        }),
        writeAtomic(path.join(buildRoot,"idea","AGENTS.md"),"# Idea Architect · imported workspace\n"),
        writeAtomic(path.join(buildRoot,"idea","IDEA.md"),ideaDocument),
        writeAtomic(path.join(buildRoot,"idea","DECISIONS.md"),decisionsDocument),
        writeAtomic(path.join(buildRoot,"idea","NOTES.md"),notesDocument)
      ]);
      const importedFoundation = await readQuarantineText(quarantineRoot,PATHS.foundation,"");
      await writeAtomic(path.join(buildRoot,"source","exchange",importId,"IMPORTED_FOUNDATION.md"),importedFoundation);
      for (const entry of assessment.accepted || []) {
        if (["phase_core_text"].includes(entry.classification)) continue;
        const phase = entry.path.startsWith(PATHS.phase1 + "/") ? "phase-1" : "phase-2";
        const relative = entry.path.replace(/^idea-package\/ИДЕЯ\/ФАЗА_[12]_[^/]+\//u,"");
        const source = path.join(quarantineRoot,...entry.path.split("/"));
        const destination = path.join(buildRoot,"source","exchange",importId,phase,...relative.split("/"));
        await fs.mkdir(path.dirname(destination),{recursive:true});
        await fs.copyFile(source,destination);
        if(entry.classification==="foundation_material"){
          const material=importedMaterials[importedMaterialEntries.findIndex(item=>item.path===entry.path)];
          const materialDestination=path.join(buildRoot,...material.path.split("/"));await fs.mkdir(path.dirname(materialDestination),{recursive:true});await fs.copyFile(source,materialDestination);
        }
        if (entry.path.startsWith(PATHS.branches + "/") && /\.md$/iu.test(entry.path)) {
          const branchRelative = entry.path.slice((PATHS.branches + "/").length);
          const branchDestination = path.join(buildRoot,"idea","branches",...branchRelative.split("/"));
          await fs.mkdir(path.dirname(branchDestination),{recursive:true});
          await fs.copyFile(source,branchDestination);
        }
      }
      await this.exchangeStore.mutateOperation(operationId,current => ({...current,private:{...(current.private || {}),commit:{workspace_id:workspaceId,import_id:importId,phase:"prepared"}}}));
      await fs.rename(buildRoot,targetPaths.root);
      await this.exchangeStore.mutateOperation(operationId,current => ({...current,private:{...(current.private || {}),commit:{workspace_id:workspaceId,import_id:importId,phase:"workspace_published"}}}));
      return this.completePublication({operationId,workspaceId,importId});
    });
  }
}

module.exports = {ImportCommitService, coverageReport, subjectMetadata};
