"use strict";
const {invariant}=require("../multi-project/errors");
const {ROLES,isReviewer}=require("./roles");

// A captured discussion address, never an inferred visible tab or a source
// permission. Executor remains the linked native Workflow channel.
function discussionRole(payload={}) {
  const role=payload.role===undefined?"advisor":payload.role;
  invariant(ROLES.includes(role)&&role!=="executor","CONTENT_DISCUSSION_ROLE_INVALID","Choose an existing local Content discussion channel.");
  return role;
}
function discussionComplete(role,output) {
  if(typeof output?.summary!=="string"||!output.summary.trim())return false;
  if(!isReviewer(role))return output.outcome==="complete";
  return ["pass","revise"].includes(output.verdict)&&Array.isArray(output.issues)&&output.issues.every(value=>typeof value==="string");
}
module.exports={discussionRole,discussionComplete};
