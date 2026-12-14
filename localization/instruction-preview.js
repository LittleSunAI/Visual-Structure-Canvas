'use strict';
const {InstructionCatalog}=require('./instruction-catalog'),{getProjectPrompt}=require('../project-workflow/project-prompt-registry');
const fail=()=>{throw Object.assign(new Error('Instruction preview requires an exact current built-in source identity.'),{code:'INSTRUCTION_PREVIEW_INVALID'});};
function createInstructionPreview({catalog=new InstructionCatalog(),sourceFor=getProjectPrompt}={}){
 return request=>{
  if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).sort().join('\0')!==['locale','promptId','sourceHash','sourceVersion'].sort().join('\0')||typeof request.promptId!=='string'||request.promptId.length>200||typeof request.sourceVersion!=='string'||request.sourceVersion.length>100||typeof request.sourceHash!=='string'||!/^sha256:[a-f0-9]{64}$/.test(request.sourceHash))fail();
  let source;try{source=sourceFor(request.promptId);}catch{fail();}
  if(source.version!==request.sourceVersion||source.hash!==request.sourceHash)fail();
  return catalog.resolve({...source,isDefault:true},{locale:request.locale});
 };
}
module.exports={createInstructionPreview};
