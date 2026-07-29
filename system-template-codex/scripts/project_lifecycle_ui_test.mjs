import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ProjectLifecycleStore, ACTIONS } from "../frontend/project-lifecycle/store.mjs";

const calls = [];
const api = {
  async post(path, body) {
    calls.push({ path, body });
    if (path === "/api/projects/inspect") {
      return { status: "PRODUCT_ONLY", canonical_path: body.folder };
    }
    if (path === "/api/projects/open") {
      return {
        status: "INSTALLED_HEALTHY",
        canonical_path: body.folder,
        read_only: body.read_only,
      };
    }
    if (path.endsWith("/preview")) {
      const action = path.split("/").at(-2);
      return {
        action,
        plan_id: "plan",
        plan_sha256: "hash",
        apply_allowed: true,
        operations: [],
        conflicts: [],
      };
    }
    return { verdict: "APPLIED" };
  },
};

const store = new ProjectLifecycleStore(api);
await store.inspect("C:/project");
assert.equal(store.state.project.status, "PRODUCT_ONLY");
await store.open("C:/project", true);
assert.equal(store.state.readOnly, true);
await store.preview("repair");
assert.equal(store.canApply(), false);
store.cancelPreview();
await store.open("C:/project", false);
await store.preview("task-cleanup", { task_id: "TASK-001" });
assert.equal(store.canApply(), true);
const applied = await store.apply();
assert.equal(applied.verdict, "APPLIED");
assert.equal(store.state.preview, null);
await store.preview("workflow-reset", { preserve_settings: true });
assert.equal(store.state.preview.action, "workflow-reset");
store.reset();
assert.equal(store.state.project, null);
assert.equal(ACTIONS.length, 6);
assert.ok(calls.some(call => call.body?.plan_id === "plan"));
const component = await readFile(
  new URL("../frontend/project-lifecycle/project-management.mjs", import.meta.url),
  "utf8",
);
assert.match(component, /project-folder-requested/);
assert.match(component, /restore_product_baseline/);
assert.match(component, /История операций/);
assert.match(component, /restart_required/);

console.log(JSON.stringify({ verdict: "PASSED", scenarios: 14 }, null, 2));
