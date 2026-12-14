"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
const ts=require("typescript");
const {inside,canonical}=require("./scanner");
const {syntax}=require("./instrumenter");
async function sourceEnvironment(root,file,text){
  const base=await canonical(root),target=await canonical(path.join(base,file));if(!inside(base,target))throw Object.assign(new Error("Исходник вне выбранного проекта."),{code:"LOGGING_PATH_ESCAPE"});
  const extension=path.extname(file).toLowerCase();if(![".js",".cjs",".mjs"].includes(extension))return {supported:false,reason:"Для языка не подтверждён автономный Node-runtime."};
  const tree=syntax(text,file);let browser=false,imports=false;
  function visit(node){
    if(ts.isIdentifier(node)&&["window","document","navigator"].includes(node.text)&&!(ts.isPropertyAccessExpression(node.parent)&&node.parent.name===node))browser=true;
    if(ts.isImportDeclaration(node))imports=true;
    node.forEachChild(visit);
  }
  visit(tree);
  let directory=path.dirname(target),pkg=null;
  while(inside(base,directory)){
    try{pkg=JSON.parse(await fs.readFile(path.join(directory,"package.json"),"utf8"));break;}catch(cause){if(cause.code!=="ENOENT")throw Object.assign(new Error(`Манифест среды не прочитан: ${cause.message}`),{code:"LOGGING_PACKAGE_INVALID"});}
    if(directory===base)break;directory=path.dirname(directory);
  }
  if(browser||pkg?.browser||Object.values(pkg?.scripts||{}).some(value=>typeof value==="string"&&/\b(?:vite|webpack|parcel)\b/.test(value)))return {supported:false,reason:"Браузерная среда: Node-runtime не устанавливается."};
  if(!pkg&&extension===".js"&&!/\bmodule\.exports\b|\brequire\s*\(/.test(text))return {supported:false,reason:"Для .js без манифеста не подтверждена Node-среда."};
  if(extension===".js"&&pkg?.type==="commonjs"&&imports)return {supported:false,reason:"Статический import несовместим с объявленным CommonJS."};
  return {supported:true,moduleKind:extension===".mjs"||extension!==".cjs"&&(pkg?.type==="module"||imports)?"esm":"commonjs"};
}
module.exports={sourceEnvironment};
