const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");

const index = fs.readFileSync(require.resolve("./index.html"), "utf8");
const center = fs.readFileSync(require.resolve("./task-center.html"), "utf8");
const panel = fs.readFileSync(require.resolve("./ui/codex-panel.js"), "utf8");
const centerScript = fs.readFileSync(require.resolve("./ui/task-center.js"), "utf8");
const main = fs.readFileSync(require.resolve("./main.js"), "utf8");

test("both task interfaces expose three execution levels and none plus three verification levels", () => {
  for (const source of [index, center]) {
    for (const value of ["idea", "work", "full"]) assert.match(source, new RegExp(`value="${value}"`));
    for (const value of ["none", "quick", "standard", "full"]) assert.match(source, new RegExp(`value="${value}"`));
  }
  assert.doesNotMatch(index, /Проверка: строгая/);
  assert.doesNotMatch(center, /id="profile"/);
});

test("managed chat persists execution, model template, verification, and user participation independently", () => {
  assert.match(panel, /executionLevel:managedProfileSelect\.value/);
  assert.match(panel, /modelTemplateId:selectedId/);
  assert.match(panel, /verification:managedVerificationSelect\.value/);
  assert.match(panel, /manualVerification:managedManualVerificationSelect\.value === "on"/);
  assert.match(panel, /managedModeUpdateEpoch \+= 1/);
  assert.match(panel, /requestEpoch===managedModeUpdateEpoch&&loaded/);
  assert.match(index, /Участие в проверке: Только ИИ/);
  assert.match(index, /Участие в проверке: Пользователь \+ ИИ/);
  assert.match(index, /id="codexManualVerification"/);
  assert.doesNotMatch(index, /Ручная проверка: выкл/);
  assert.doesNotMatch(index, /Ручная проверка: вкл/);
  assert.match(panel, /managedModeUpdateQueue\.then\(\(\)=>api\.setManagedMode\(patch\)\)/);
  assert.match(index, /value="custom:own">Модели: своя/);
  assert.match(panel, /managedModelTemplateSettings\.disabled = managedModeLoading \|\| !editable/);
});

test("idea map areas expose durable group metadata and inspector editing", () => {
  assert.match(index, /data-layout-field="title"/);
  assert.match(index, /data-layout-field="description"/);
  assert.match(index, /data-layout-field="lockElements"/);
  assert.match(index, /lockedLayoutForNode/);
  assert.match(index, /memberIds/);
});

test("task center uses two panes, eight adult workbench tabs, and real usage placeholders", () => {
  for (const tab of ["task", "plan", "stages", "checks", "models", "memory", "history", "result"]) {
    assert.match(center, new RegExp(`data-tab="${tab}"`));
  }
  assert.match(center, /class="dispatcher"/);
  assert.match(center, /class="task-sidebar"/);
  assert.match(center, /class="task-workspace"/);
  assert.match(centerScript, /formatTokens\(usage\)/);
  assert.match(centerScript, /return "—"/);
  assert.doesNotMatch(centerScript, /Math\.random\(\).*token/i);
  assert.match(centerScript, /searchRenderTimer = setTimeout\(renderList, 70\)/);
  assert.match(centerScript, /api\.updatePlan/);
  assert.match(centerScript, /api\.updateStageRoutes/);
  assert.match(centerScript, /data-action="apply-model-route"/);
  assert.match(centerScript, /Есть неприменённые изменения/);
  assert.doesNotMatch(centerScript, /data-action="save-stage-route"/);
  assert.match(center, /id="planDialog"/);
  assert.match(center, /data-tab="task" disabled/);
  assert.match(centerScript, /button\.disabled=true/);
  assert.match(centerScript, /button\.disabled=false/);
  assert.doesNotMatch(center,/id="toggleQueue"/);
  assert.doesNotMatch(center,/class="empty-icon"/);
  assert.match(centerScript,/allTemplates\(\)\.length\?Promise\.resolve\(templates\)/);
});

test("task settings open from the chat gear on the third modal tab and expose real model groups", () => {
  assert.match(panel, /openCenter\(\{dialog:"settings",tab:"tasks",templateId:managedMode\.modelTemplateId\}\)/);
  for (const tab of ["general", "templates", "tasks"]) assert.match(center, new RegExp(`data-settings-tab="${tab}"`));
  for (const group of ["intake", "context", "analysis", "plan", "execution", "verification", "finalize"]) assert.match(center, new RegExp(`data-model-group="${group}"`));
  assert.match(centerScript, /subscribeNavigation/);
  assert.match(centerScript, /manualVerification:\$\("settingsManualVerification"\)\.value==="on"/);
  assert.match(center, /Участие в проверке/);
  assert.match(center, /Только ИИ/);
  assert.match(center, /Пользователь \+ ИИ/);
});

test("closing the main program closes auxiliary windows and gracefully stops task execution", () => {
  assert.match(main,/mainWindow\.on\("close", event => \{/);
  assert.match(main,/event\.preventDefault\(\);\s*app\.quit\(\);/);
  assert.match(main,/taskExecutionService\?\.shutdown\(\)/);
  assert.match(main,/window-all-closed[\s\S]*process\.platform !== "darwin"\)app\.quit\(\)/);
  assert.doesNotMatch(main,/window-all-closed[\s\S]{0,120}!taskExecutionService\?\.hasActive/);
});

test("every task-center dialog closes without triggering required-field validation", () => {
  assert.equal((center.match(/data-dialog-close/g)||[]).length,8);
  assert.equal((center.match(/<dialog\b/g)||[]).length,4);
  assert.doesNotMatch(center,/<button[^>]*value="cancel"/);
  assert.match(centerScript,/closeButton\.closest\("dialog"\)/);
  assert.match(centerScript,/dialog\.close\("cancel"\)/);
});
