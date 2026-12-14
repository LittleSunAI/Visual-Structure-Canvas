"use strict";
const fs = require("node:fs"),path = require("node:path");
const {ROLE_FILES,ROLE_TITLES,ROLES,isReviewer} = require("./roles");
const {hash} = require("./contracts");
const promptIdFor = role => {
  if (!ROLES.includes(role)) throw Object.assign(Error("Неизвестная роль Наполнения."),{code:"CONTENT_ROLE_INVALID"});
  return `project-content.${role}.v1`;
};
const defaults = new Map(ROLES.map(role => {
  const body = fs.readFileSync(path.join(__dirname,"instructions",`${ROLE_FILES[role]}-RU.md`),"utf8");
  if (!body.trim()) throw Error(`Empty content instruction: ${role}`);
  return [role,Object.freeze({promptId:promptIdFor(role),title:`Наполнение · ${ROLE_TITLES[role]}`,role,module:"project-content",profile:null,operation:"content-role",enabled:true,isDefault:true,version:"v1",hash:hash(body),body})];
}));
function getContentPrompt(role) {promptIdFor(role); return {...defaults.get(role)};}
function findContentPrompt(promptId) {const role = ROLES.find(role => promptIdFor(role) === promptId); return role ? getContentPrompt(role) : null;}
function listContentPrompts() {return ROLES.map(getContentPrompt);}
const WORKER_SCHEMA = Object.freeze({type:"object",properties:{outcome:{type:"string",enum:["complete","continue"]},summary:{type:"string"}},required:["outcome","summary"],additionalProperties:false});
const REVIEW_SCHEMA = Object.freeze({type:"object",properties:{verdict:{type:"string",enum:["pass","revise"]},summary:{type:"string"},issues:{type:"array",items:{type:"string"}}},required:["verdict","summary","issues"],additionalProperties:false});
function resultSchema(role) {promptIdFor(role); return JSON.parse(JSON.stringify(isReviewer(role) ? REVIEW_SCHEMA : WORKER_SCHEMA));}
module.exports = {promptIdFor,getContentPrompt,findContentPrompt,listContentPrompts,resultSchema};
