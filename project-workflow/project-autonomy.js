"use strict";

const fs=require("fs/promises");
const path=require("path");

const AUTONOMY_MODES=Object.freeze(["USER_LEADS","COLLABORATIVE","AI_LEADS","AUTONOMOUS"]);
const MODE_FILES=Object.freeze({USER_LEADS:"runtime-autonomy-user-leads.system.md",COLLABORATIVE:"runtime-autonomy-collaborative.system.md",AI_LEADS:"runtime-autonomy-ai-leads.system.md",AUTONOMOUS:"runtime-autonomy-autonomous.system.md"});
const PROFILE_FILES=Object.freeze({common:"runtime-autonomy-common.system.md",...MODE_FILES});
const MODE_GUARDS=Object.freeze({
  USER_LEADS:"Рутинное решай сам. Если для текущего документа осталась существенная развилка, зависящая от выбора пользователя, сначала верни outcome=ask с одним ясным вопросом и остановись; не записывай документ с отложенным выбором и не перекладывай вопрос на Исполнителя. После ответа продолжи тот же WorkItem.",
  COLLABORATIVE:"Явно лучший вариант решай и продолжай; остановись на первой существенной развилке, зависящей от намерения или предпочтения пользователя.",
  AI_LEADS:"Самостоятельно веди решение и продолжай; остановись только на существенной развилке, где неизвестное намерение пользователя меняет результат.",
  AUTONOMOUS:"Самостоятельно принимай решения и продолжай до завершённого результата; останавливайся только при реальном blocker-е."
});
const promptRoot=path.join(__dirname,"..","idea-architect","prompts"),cache=new Map();

function normalizeProjectAutonomy(value={}){const mode=AUTONOMY_MODES.includes(value.projectAutonomyMode)?value.projectAutonomyMode:"COLLABORATIVE",revision=Number.isSafeInteger(value.projectAutonomyModeRevision)&&value.projectAutonomyModeRevision>0?value.projectAutonomyModeRevision:1;return {mode,revision};}
async function readPrompt(name){if(!cache.has(name))cache.set(name,fs.readFile(path.join(promptRoot,name),"utf8"));return cache.get(name);}
function modeGuard(value={},part=null){const {mode,revision}=normalizeProjectAutonomy(value);return `MODE_GUARD ${mode}@${revision}: ${part?part('autonomy-guard-'+mode):MODE_GUARDS[mode]}`;}
async function contextProfile(value={},part=null){const {mode,revision}=normalizeProjectAutonomy(value),[common,selected]=part?[part("autonomy-profile-common"),part("autonomy-profile-"+mode)]:await Promise.all([readPrompt(PROFILE_FILES.common),readPrompt(PROFILE_FILES[mode])]);return ["ProjectContextProfile.v1",JSON.stringify({recipientRole:value.recipientRole||"thinker",autonomyMode:mode,modeRevision:revision}),common.trim(),selected.trim()].join("\n\n");}

module.exports={AUTONOMY_MODES,MODE_GUARDS,PROFILE_FILES,normalizeProjectAutonomy,modeGuard,contextProfile};
