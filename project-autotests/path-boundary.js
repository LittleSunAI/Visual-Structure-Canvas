"use strict";
const path=require("node:path");
const inside=(root,target)=>{const relative=path.relative(path.resolve(root),path.resolve(target));return relative===""||(!relative.startsWith(`..${path.sep}`)&&relative!==".."&&!path.isAbsolute(relative));};
module.exports={inside};
