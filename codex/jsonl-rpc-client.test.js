const test = require("node:test");
const assert = require("node:assert/strict");
const {PassThrough} = require("node:stream");
const {JsonlRpcClient} = require("./jsonl-rpc-client");

function createClient(timeoutMs = 50) {
  const input = new PassThrough();
  const output = new PassThrough();
  const client = new JsonlRpcClient(input, output, {defaultTimeoutMs: timeoutMs});
  return {input, output, client};
}

test("matches a JSON-RPC response with its request", async () => {
  const {input, output, client} = createClient();
  let outbound = "";
  output.on("data", chunk => {outbound += chunk;});
  const pending = client.request("account/read", {refreshToken: false});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(outbound).method, "account/read");
  input.write('{"id":1,"result":{"account":null}}\n');
  assert.deepEqual(await pending, {account: null});
  client.close();
});

test("reports invalid JSON without crashing the client", async () => {
  const {input, client} = createClient();
  const protocolError = new Promise(resolve => client.once("protocol-error", resolve));
  input.write("not-json\n");
  assert.equal((await protocolError).code, "invalid_json");
  client.close();
});

test("rejects a timed-out request and cancels requests when closing", async () => {
  const {client} = createClient(10);
  await assert.rejects(client.request("thread/start", {}), {code: "rpc_timeout"});
  const pending = client.request("turn/start", {});
  client.close();
  await assert.rejects(pending, {code: "process_stopped"});
});

test("exposes server-initiated approval requests and can respond to them", () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const client = new JsonlRpcClient(input, output, {defaultTimeoutMs: 100});
  let received = null;
  client.on("server-request", request => { received = request; });
  input.write(`${JSON.stringify({id: 77, method: "item/commandExecution/requestApproval", params: {reason: "need permission"}})}\n`);
  assert.equal(received.id, 77);
  client.respond(77, {decision: "decline"});
  assert.match(output.read().toString(), /"decision":"decline"/);
  client.close();
});
