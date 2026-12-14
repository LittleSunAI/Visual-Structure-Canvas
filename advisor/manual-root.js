"use strict";
const fs=require("node:fs"),path=require("node:path");
const bundled=path.join(__dirname,"manual");
// Release builds ship only the runtime manual, without the development audits.
module.exports=fs.existsSync(path.join(bundled,"instructions","manifest.json"))?bundled:path.join(__dirname,"..","docs","architecture","autonomous-assistant-20261023");
