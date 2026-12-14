"use strict";
const fs = require('node:fs/promises');
const path = require('node:path');
const {StringDecoder} = require('node:string_decoder');
const {mailboxPayload}=require('./thread-mailbox-payload');

const samePath = (left, right) => process.platform === 'win32'
  ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
  : path.resolve(left) === path.resolve(right);
const confirm = (condition, message) => {
  if (!condition) throw Object.assign(new Error(message), {code: 'NATIVE_MAILBOX_UNCONFIRMED'});
};

// The SDK's turn item list omits turnless injected messages. Its own rollout
// is the durable history, not a second Canvas chat store. Use only the path
// returned for the owned thread; never search projects or infer a rollout path.
async function readNativeMailboxMessage({rpc, projectRoot, threadId, match, check}) {
  await check();
  const {thread} = await rpc.request('thread/read', {threadId, includeTurns: false});
  await check();
  confirm(thread?.id === threadId && typeof thread.cwd === 'string' && samePath(thread.cwd, projectRoot)
    && typeof thread.path === 'string' && path.isAbsolute(thread.path), 'Native mailbox journal identity is unavailable.');
  const file = await fs.open(thread.path, 'r');
  try {
    await check();
    const size = (await file.stat()).size;
    confirm(size > 0 && size <= 128 * 1024 * 1024, 'Native mailbox journal is unavailable or too large for bounded reconciliation.');
    const decoder = new StringDecoder('utf8'), chunk = Buffer.alloc(32768);
    let position = 0, pending = '', first = true;
    const matches = [];
    const record = line => {
      confirm(line.length <= 2 * 1024 * 1024, 'Native mailbox journal record is too large.');
      const entry = JSON.parse(line), item = entry.payload;
      if (first) {
        confirm(entry.type === 'session_meta' && item?.id === threadId
          && typeof item.cwd === 'string' && samePath(item.cwd, projectRoot), 'Native mailbox journal belongs to a different thread or project.');
        first = false;
      } else if (entry.type === 'response_item' && item?.type === 'message' && item.role === 'user'
        && Array.isArray(item.content) && item.content.every(part => part.type === 'input_text' && typeof part.text === 'string')) {
        const value=match(item.content.map(part => part.text).join('\n'));if(!value)return;
        confirm(typeof item.id === 'string' && item.id, 'Native mailbox journal message has no identity.');
        matches.push({itemId: item.id, turnId: item.internal_chat_message_metadata_passthrough?.turn_id || null, journal: true,...value});
        confirm(matches.length <= 1, 'Mailbox delivery is ambiguous in native journal.');
      }
    };
    while (position < size) {
      await check();
      const {bytesRead} = await file.read(chunk, 0, Math.min(chunk.length, size - position), position);
      confirm(bytesRead > 0, 'Native mailbox journal changed during reconciliation.');
      position += bytesRead; pending += decoder.write(chunk.subarray(0, bytesRead));
      let end;
      while ((end = pending.indexOf('\n')) >= 0) { record(pending.slice(0, end)); pending = pending.slice(end + 1); }
      confirm(pending.length <= 2 * 1024 * 1024, 'Native mailbox journal record is too large.');
    }
    pending += decoder.end();
    // An incomplete append cannot prove delivery or authorize another send.
    confirm(!first && !pending, 'Native mailbox journal has an incomplete record.');
    await check();
    return matches[0] || null;
  } finally { await file.close(); }
}
const findInjectedMailboxMessage=({text,...request})=>readNativeMailboxMessage({...request,match:value=>value===text?{}:null});
const findNativeMailboxPayload=({messageId,textHash,...request})=>readNativeMailboxMessage({...request,match:value=>mailboxPayload(value,messageId,textHash)});
module.exports = {findInjectedMailboxMessage,findNativeMailboxPayload};
