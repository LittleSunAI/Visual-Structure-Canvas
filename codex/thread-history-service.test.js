const test = require("node:test");
const assert = require("node:assert/strict");
const {ThreadHistoryService, toMessage} = require("./thread-history-service");

test("history list relies on the application registry and keeps project filtering", async () => {
  let captured;
  const service = new ThreadHistoryService({
    rpcProvider: () => ({request: async (_method, params) => { captured = params; return {data: [{id: "ours"}, {id: "other"}], nextCursor: null}; }}),
    registry: {get: async () => ({threadIds: ["ours"]})},
    projectContextService: {getContext: () => ({
      currentProjectDirectory: "C:\\project",
      codexWorkingDirectory: "C:\\project\\Система памяти и управления"
    })}
  });
  const result = await service.list();
  assert.deepEqual(result.threads.map(thread => thread.id), ["ours"]);
  assert.deepEqual(captured.cwd, ["C:\\project", "C:\\project\\Система памяти и управления"]);
  assert.equal(captured.limit, 30);
});

test("resumes legacy threads inside the managed Codex working directory", async () => {
  let captured;
  const service = new ThreadHistoryService({
    rpcProvider: () => ({request: async (method, params) => { captured = {method, params}; return {thread: {id: params.threadId}}; }}),
    registry: {get: async () => ({threadIds: []})},
    projectContextService: {getContext: () => ({
      currentProjectDirectory: "C:\\project",
      codexWorkingDirectory: "C:\\project\\Система памяти и управления"
    })}
  });

  await service.resume("legacy-thread");
  assert.deepEqual(captured, {
    method: "thread/resume",
    params: {
      threadId: "legacy-thread",
      cwd: "C:\\project\\Система памяти и управления"
    }
  });
});

test("converts only user and agent history items into safe chat messages", () => {
  assert.deepEqual(toMessage({type: "agentMessage", id: "a", text: "answer"}), {id: "a", role: "assistant", text: "answer", createdAt: null});
  assert.deepEqual(toMessage({type: "userMessage", id: "u", content: [{type: "text", text: "question"}, {type: "localImage", path: "C:\\temp\\image.png"}]}), {id: "u", role: "user", text: "question", createdAt: null});
  assert.equal(toMessage({type: "commandExecution", id: "c"}), null);
});
