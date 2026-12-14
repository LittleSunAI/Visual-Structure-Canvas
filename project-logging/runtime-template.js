"use strict";

// Standalone source copied into Node products; no Canvas dependencies.
const RUNTIME=require("node:fs").readFileSync(require("node:path").join(__dirname,"runtime.cjs"),"utf8");
module.exports={RUNTIME};
