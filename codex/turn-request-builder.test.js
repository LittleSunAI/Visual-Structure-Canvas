const test = require("node:test");
const assert = require("node:assert/strict");
const {buildTurnRequest} = require("./turn-request-builder");

const policy = {cwd: "C:\\project", approvalPolicy: "on-request", sandboxPolicy: {type: "workspaceWrite", writableRoots: ["C:\\project"], networkAccess: false}};
const model = {id: "model-a", inputModalities: ["text", "image"]};

test("builds a turn with selected model, effort, policy, manifest, and images", () => {
  const request = buildTurnRequest({threadId: "thread-1", text: "Проверь", model, effort: "high", policy, attachments: [
    {name: "notes.md", kind: "text", stagedPath: "C:\\tmp\\notes.md"},
    {name: "diagram.png", kind: "image", stagedPath: "C:\\tmp\\diagram.png"}
  ]});
  assert.equal(request.model, "model-a");
  assert.equal(request.effort, "high");
  assert.equal(request.cwd, "C:\\project");
  assert.match(request.input[0].text, /notes\.md/);
  assert.deepEqual(request.input[1], {type: "localImage", path: "C:\\tmp\\diagram.png"});
});

test("refuses image attachments when the selected model lacks image input", () => {
  assert.throws(() => buildTurnRequest({threadId: "thread-1", text: "", model: {id: "text-only", inputModalities: ["text"]}, effort: null, policy, attachments: [{name: "diagram.png", kind: "image", stagedPath: "C:\\tmp\\diagram.png"}]}), {code: "image_not_supported"});
});
