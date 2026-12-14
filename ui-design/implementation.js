"use strict";
const {part:instructionPart}=require("./instruction-parts");
const fs = require("fs/promises"), path = require("path");
const {prepareFrozenImplementation,readPreparedImplementation,resolvePackageFile}=require("./handoff-package");

// Ordinary project input files. No new executor or model-authored transfer protocol.
async function prepareImplementation({store, state, workingRoot, handoffId, instruction = ""}) {
  return prepareFrozenImplementation({store,state,workingRoot,handoffId,instruction,build:async(root,relativeRoot)=>{
  const {preparationSnapshot,assertPreparedPlan}=require("./preparation-snapshot");assertPreparedPlan(state);
  require("./scene-selection").validateSceneSelections(state);
  await fs.mkdir(path.join(root, "materials"), {recursive: true});
  const files = [];
  const preparation=structuredClone(preparationSnapshot(state));
  if(preparation)for(const job of preparation.jobs)for(const [document,ref] of Object.entries(job.documents)){
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(job.id)||!ref.relativePath.startsWith(`documents/jobs/${job.id}/`))throw new Error("Адресный документ не принадлежит подготовленному поручению.");
    const relative=`${relativeRoot}/role-documents/${job.id}/${path.basename(ref.relativePath)}`,target=await resolvePackageFile(root,relative.slice(relativeRoot.length+1));
    const body=await fs.readFile(await store.within(state.taskId,ref.relativePath));
    if(ref.sha256&&require("crypto").createHash("sha256").update(body).digest("hex")!==ref.sha256)throw new Error("Адресный подготовленный документ повреждён.");
    await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,body,{flag:"wx"});
    ref.relativePath=relative;
    files.push({kind:"role-document",jobId:job.id,role:job.role,document,screenId:job.scope.screenId,partIds:job.scope.partIds,basis:ref.basis,path:relative});
  }
  for (const material of state.materials) {
    const filename = `${material.id}${material.extension}`, relative = `${relativeRoot}/materials/${filename}`;
    const target=await resolvePackageFile(root,`materials/${filename}`);
    await fs.copyFile(await store.materialPath(state.taskId, material.id), target,require("fs").constants.COPYFILE_EXCL);
    files.push({...material, path: relative});
  }
  for (const preview of state.workingPreviews || []) {
    if (preview.relativePath !== `assets/${preview.id}.html`) throw new Error("Недопустимый файл работающего образца.");
    if(preview.sha256&&require("crypto").createHash("sha256").update(await fs.readFile(await store.within(state.taskId,preview.relativePath))).digest("hex")!==preview.sha256)throw new Error("Работающий образец изменился после регистрации.");
    const filename = `${preview.id}.html`, relative = `${relativeRoot}/materials/${filename}`;
    const target=await resolvePackageFile(root,`materials/${filename}`);
    await fs.copyFile(await store.within(state.taskId, preview.relativePath), target,require("fs").constants.COPYFILE_EXCL);
    files.push({...preview,kind:"working-preview",path:relative});
  }
  const report = [
    `# ${state.title}`, "", instruction,
    instructionPart(state,'implementationMaterials'),
    instructionPart(state,'implementationCriteria') + state.settings.criteria.join(", "),
    instructionPart(state,'implementationOrder'),
    instructionPart(state,'implementationPreferences') + JSON.stringify(state.settings.preferences),
    instructionPart(state,'implementationGeneration') + (state.settings.generation ? instructionPart(state,'generationOn') : instructionPart(state,'generationOff')),
    instructionPart(state,'implementationIcons'),
    instructionPart(state,'pngCheck'),
    instructionPart(state,'effectsCheck'),
    instructionPart(state,'variationFreedom') + JSON.stringify(state.settings.variation),
    instructionPart(state,'reviewProperties') + state.settings.review.criteria.join(", "),
    instructionPart(state,'reviewStrictness') + state.settings.review.strictness,
    instructionPart(state,'reviewComment') + state.settings.review.comment,
    instructionPart(state,'assembly') + JSON.stringify(state.currentAssembly),
    ...(Object.keys(state.currentAssembly.sceneSelections||{}).length?[instructionPart(state,'implementationScenes')]:[]),
    instructionPart(state,'themes') + JSON.stringify(state.themes || []),
    instructionPart(state,'screens') + JSON.stringify(state.screens),
    instructionPart(state,'materials') + JSON.stringify(files, null, 2),
    ...(preparation?[instructionPart(state,'acceptedOrder'),JSON.stringify(preparation,null,2),instructionPart(state,'implementationCycle')]:[]),
    ...Object.entries(state.documents).filter(([, text]) => text.trim()).map(([name, text]) => `## ${name}\n${text}`),
    instructionPart(state,'actualReview')
  ].join("\n\n");
  await fs.writeFile(path.join(root, "DESIGN.md"), report, "utf8");
  return {currentTask: {schemaVersion: "CurrentTask.v1", title: state.title,
    instruction: instruction.trim() ? instructionPart(state,'implementationInstruction',{root:relativeRoot,instruction:instruction}) : instructionPart(state,'implementationDefault',{root:relativeRoot}),
    expectedResult: instructionPart(state,'expectedResult'),
    materials: [`${relativeRoot}/DESIGN.md`, ...files.map(item => item.path)],
    protect: [instructionPart(state,'protectData'), instructionPart(state,'protectThemes')]}};
  }});
}
module.exports = {prepareImplementation,readPreparedImplementation};
