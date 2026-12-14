"use strict";
const path=require('node:path');
function relativePolicyPath(value){
 const text=String(value).replace(/\\/gu,'/');
 if(!text||text.includes('\0')||path.posix.isAbsolute(text)||path.win32.isAbsolute(text)||/^[a-z]:/iu.test(text)||text.split('/').includes('..'))throw Object.assign(new Error('Область очистки должна содержать относительный путь внутри проекта.'),{code:'INVALID_CLEANUP_SCOPE_PATH',path:text});
 return path.posix.normalize(text).replace(/^\.\//u,'').replace(/\/$/u,'');
}
function createPathPolicy(settings,{platform=process.platform}={}){
 const compare=value=>platform==='win32'?value.toLowerCase():value;
 const protectedPaths=(settings.protectedPaths||[]).map(relativePolicyPath).map(compare),includes=(settings.includePaths||[]).map(relativePolicyPath).map(compare);
 const contains=(prefix,value)=>prefix==='.'||value===prefix||value.startsWith(prefix+'/');
 const matches=(list,value)=>{const relative=compare(relativePolicyPath(value));return list.some(prefix=>contains(prefix,relative));};
 return {inScope:value=>settings.scopeKind!=='selected'||matches(includes,value),isProtected:value=>matches(protectedPaths,value)};
}
module.exports={relativePolicyPath,createPathPolicy};
