"use strict";
const OUTCOME_SCHEMA = {type: "object", properties: {
  outcome: {type: "string", enum: ["complete", "ask", "wait", "error"]}, summary: {type: "string"},
  needsUser: {type: "boolean"},
  resultRefs: {type: "array", items: {type: "string"}}, choices: {type: "array", items: {type: "string"}},
  verdict: {type: ["string", "null"], enum: ["pass", "issues", "unverified", null]}
}, required: ["outcome", "summary", "needsUser", "resultRefs", "choices", "verdict"], additionalProperties: false};
async function instructionsFor(role,state={}) {
  return require("./instruction-parts").compose(state,role);
}
module.exports = {OUTCOME_SCHEMA, instructionsFor};
