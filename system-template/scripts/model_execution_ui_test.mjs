import assert from "node:assert/strict";
import { ModelExecutionStore } from "../frontend/model-execution/store.mjs";

const roles = Object.fromEntries(
  Array.from({ length: 15 }, (_, index) => [
    `role_${index}`,
    { model: "terra", reasoning: "high" },
  ]),
);
const templates = {
  ordinary: {
    id: "builtin-ordinary",
    name: "Обычный",
    roles,
    escalation: {
      enabled: true,
      ceiling: "terra",
      max_hops: 1,
      preserve_reasoning: true,
    },
  },
  complex: {
    id: "builtin-complex",
    name: "Сложный",
    roles: structuredClone(roles),
    escalation: {
      enabled: true,
      ceiling: "sol",
      max_hops: 2,
      preserve_reasoning: true,
    },
  },
};

const store = new ModelExecutionStore();
store.load({
  templates,
  profiles: {},
  effective: {
    execution_mode: "agent-routing",
    effective_profile: {
      profile_id: "builtin-ordinary",
      roles,
    },
    escalation: templates.ordinary.escalation,
  },
});

assert.equal(store.dirty, false);
store.selectTemplate("complex");
assert.equal(store.draft.profile_id, "builtin-complex");
assert.equal(store.dirty, true);
store.editAsCustom();
store.editRole("role_0", "model", "luna");
assert.equal(store.draft.profile_id, null);
assert.match(store.draft.label, /^Свой/);
assert.equal(store.previewPayload().roles.role_0.model, "luna");
assert.equal(store.profilePayload({ id: "mine", name: "Mine" }).id, "mine");
store.cancel();
assert.equal(store.draft.profile_id, "builtin-ordinary");
store.setMode(true);
assert.equal(store.previewPayload().execution_mode, "current-chat-only");
store.setScope("task", "TASK-101");
assert.equal(store.previewPayload().target, "TASK-101");
assert.deepEqual(store.previewPayload({ reset: true }), {
  action: "reset",
  scope: "task",
  target: "TASK-101",
});

console.log(JSON.stringify({
  verdict: "PASSED",
  scenarios: 10,
}, null, 2));
