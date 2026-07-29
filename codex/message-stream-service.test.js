const test = require("node:test");
const assert = require("node:assert/strict");
const {MessageStreamService} = require("./message-stream-service");

test("streams exact deltas, completes a turn, and can interrupt it", async () => {
  const calls = [];
  const rpc = {request: async (method, params) => {
    calls.push({method, params});
    return method === "turn/start" ? {turn: {id: "turn_1"}} : {};
  }};
  const streamService = new MessageStreamService({rpc, timeoutMs: 100});
  const received = [];
  streamService.on("delta", delta => received.push(delta.text));
  const stream = await streamService.start({threadId: "thread_1", text: "Привет"});
  streamService.handleNotification({method: "item/agentMessage/delta", params: {turnId: "turn_1", delta: "Прив"}});
  streamService.handleNotification({method: "item/agentMessage/delta", params: {turnId: "turn_1", delta: "ет"}});
  streamService.handleNotification({method: "turn/completed", params: {turn: {id: "turn_1", status: "completed", items: []}}});
  assert.deepEqual(received, ["Прив", "Привет"]);
  assert.equal(await stream.completion, "Привет");

  const second = await streamService.start({threadId: "thread_1", text: "Стоп"});
  await streamService.interrupt();
  assert.deepEqual(calls.at(-1), {method: "turn/interrupt", params: {threadId: "thread_1", turnId: "turn_1"}});
  streamService.cancel(Object.assign(new Error("cancelled"), {code: "cancelled"}));
  await assert.rejects(second.completion, {code: "cancelled"});
});
