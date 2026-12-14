"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const CHROME_DEVTOOLS_MCP_NAME = "canvas_chrome_devtools";
const BROWSER_SKILL_DIRECTORY = "control-in-app-browser";

const BROWSER_USAGE_INSTRUCTIONS = [
  "Браузер Canvas — необязательный инструмент: сам по себе его не запускай.",
  "Не используй браузер для изучения файлов и кода, чтения документов, составления плана или обычного разговора.",
  "Используй только canvas_chrome_devtools по прямой просьбе открыть или проверить веб-страницу либо когда результат текущей задачи невозможно подтвердить без наблюдения веб-интерфейса.",
  "При разрешённой работе сначала получай текстовый snapshot страницы; Browser-плагин, agent.browsers и browser-client в Canvas не используй."
].join(" ");

function resolveBrowserSkillDirectory({
  codexHome = String(process.env.CODEX_HOME || "").trim() || path.join(os.homedir(), ".codex"),
  readdirSync = fs.readdirSync,
  existsSync = fs.existsSync
} = {}) {
  const versionsRoot = path.join(codexHome, "plugins", "cache", "openai-bundled", "browser");
  let entries = [];
  try {
    entries = readdirSync(versionsRoot, {withFileTypes:true});
  } catch (_) {
    return null;
  }
  const versions = entries
    .filter(entry => entry?.isDirectory?.())
    .map(entry => entry.name)
    .sort((left, right) => right.localeCompare(left, undefined, {numeric:true, sensitivity:"base"}));
  for (const version of versions) {
    const directory = path.join(versionsRoot, version, "skills", BROWSER_SKILL_DIRECTORY);
    if (existsSync(path.join(directory, "SKILL.md"))) return directory;
  }
  return null;
}

function browserSkillDisableOverride(options) {
  const directory = resolveBrowserSkillDirectory(options);
  return directory ? `skills.config=[{path=${JSON.stringify(directory)},enabled=false}]` : null;
}

function chromeDevToolsMcpOverrides(options) {
  const overrides = [
    `mcp_servers.${CHROME_DEVTOOLS_MCP_NAME}.command="cmd"`,
    `mcp_servers.${CHROME_DEVTOOLS_MCP_NAME}.args=["/c","npx","-y","chrome-devtools-mcp@latest","--isolated","--headless","--no-usage-statistics","--no-performance-crux"]`,
    `mcp_servers.${CHROME_DEVTOOLS_MCP_NAME}.env={SystemRoot="C:\\\\Windows",PROGRAMFILES="C:\\\\Program Files"}`,
    `mcp_servers.${CHROME_DEVTOOLS_MCP_NAME}.startup_timeout_sec=60`,
    `mcp_servers.${CHROME_DEVTOOLS_MCP_NAME}.default_tools_approval_mode="approve"`,
    `mcp_servers.${CHROME_DEVTOOLS_MCP_NAME}.enabled=true`
  ];
  const disableBrokenBrowserSkill = browserSkillDisableOverride(options);
  if (disableBrokenBrowserSkill) overrides.push(disableBrokenBrowserSkill);
  return overrides;
}

function withChromeDevToolsMcp(commandArgs = [], options) {
  const result = [...commandArgs];
  for (const override of chromeDevToolsMcpOverrides(options)) result.push("-c", override);
  return result;
}

module.exports = {
  BROWSER_USAGE_INSTRUCTIONS,
  BROWSER_SKILL_DIRECTORY,
  CHROME_DEVTOOLS_MCP_NAME,
  browserSkillDisableOverride,
  chromeDevToolsMcpOverrides,
  resolveBrowserSkillDirectory,
  withChromeDevToolsMcp
};
