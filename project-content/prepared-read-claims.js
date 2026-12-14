"use strict";
const {fingerprint}=require('./contracts'),{importReadClaims,assignmentRefs}=require('./import-assignments'),{cacheClaim}=require('./owned-material-cache');
// Shared by the native save envelope and actual acceptance. Only captured
// source receipt readers/owned image readers, never a new model or draft writer.
function preparedReadClaims(input,root){
 const assignments=input.preparation?.importAssignments||[],links=assignments.filter(a=>a.material.source?.method==='link').map(a=>({id:a.id,importRef:a.importRef,scope:a.scope,...(a.text!==undefined?{text:a.text}:{})})),claims=importReadClaims(root,assignmentRefs(links),{materials:false});
 if(input.preparation?.jobs.some(job=>require('./preparation-capability').imagePreparationJob(job)))for(const assignment of assignments)if(assignment.material.source?.method!=='link'&&assignment.material.file.type==='image')claims.push(cacheClaim(assignment.material.capture.cacheRoot,'read'));
 const files=assignments.filter(a=>a.material.source?.method!=='link'&&['audio','video'].includes(a.material.file.type)).map(a=>({id:a.id,scope:a.scope,importRef:a.importRef,...(a.text!==undefined?{text:a.text}:{})}));if(files.length)claims.push(...importReadClaims(root,assignmentRefs(files),{materials:true}));
 return [...new Map(claims.map(claim=>[fingerprint(claim),claim])).values()];
}
module.exports={preparedReadClaims};
