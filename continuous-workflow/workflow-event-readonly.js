'use strict';
// Passive reader for the existing sanitized workflow journal only. No writer,
// timeline schema, recovery, SDK access, index or execution authority lives here.
const nativeFs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {createNativeReadBudget, readNativeBytes} = require('../multi-project/bounded-file-read');

const MAX_SCAN = 1024 * 1024, MAX_LINE = 256 * 1024, MAX_PAYLOAD = 512 * 1024;
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code, reason, byteOffset) {
  throw Object.assign(new Error('Native workflow journal read failed: ' + reason), {code, reason, ...(byteOffset === undefined ? {} : {byteOffset})});
}
const changed = () => fail('CENTER_READ_CHANGED', 'source-changed');
const storageId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(value);
const nativeRef = value => typeof value === 'string' && value.length > 0 && value.length <= 250 && !/[\s\x00-\x1f\x7f]/u.test(value);

function validateEventReadOptions({cursor = null, limit = 30, maxBytes = MAX_SCAN, maxLineBytes = MAX_LINE, maxPayloadBytes = MAX_PAYLOAD} = {}) {
  for (const [value, cap] of [[limit, 100], [maxBytes, MAX_SCAN], [maxLineBytes, MAX_LINE], [maxPayloadBytes, MAX_PAYLOAD]]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > cap) fail('CENTER_READ_LIMIT', 'invalid-page-budget');
  }
  if (cursor !== null && (!cursor || Object.getPrototypeOf(cursor) !== Object.prototype ||
      Object.keys(cursor).length !== 3 || !Object.keys(cursor).every(name => ['revision', 'scope', 'offset'].includes(name)) ||
      typeof cursor.revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(cursor.revision) ||
      typeof cursor.scope !== 'string' || !/^[a-f0-9]{64}$/u.test(cursor.scope) ||
      !Number.isSafeInteger(cursor.offset) || cursor.offset < 1)) fail('TARGET_MISMATCH', 'invalid-workflow-cursor');
}

function identity(stat) {
  if (!stat.isFile() || typeof stat.mtimeNs !== 'bigint' || typeof stat.ctimeNs !== 'bigint' ||
      stat.size < 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) fail('CENTER_DETAIL_UNAVAILABLE', 'file-identity-precision-unavailable');
  return ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(field => String(stat[field]));
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function parseRow(line, offset, projectId) {
  let text, row;
  try { text = new TextDecoder('utf-8', {fatal: true}).decode(line); }
  catch (_) { fail('MANAGED_EVENT_JOURNAL_CORRUPT', 'invalid-utf8', offset); }
  if (!text.trim()) return null;
  try { row = JSON.parse(text); }
  catch (_) { fail('MANAGED_EVENT_JOURNAL_CORRUPT', 'invalid-json', offset); }
  const corrupt = () => fail('MANAGED_EVENT_JOURNAL_CORRUPT', 'invalid-row-schema', offset);
  if (!row || Object.getPrototypeOf(row) !== Object.prototype ||
      typeof row.type !== 'string' || !row.type.trim() || typeof row.at !== 'string' || !row.at.trim()) corrupt();
  for (const name of ['projectId', 'taskId', 'runId', 'role', 'threadId', 'turnId', 'partId', 'operationId', 'transitionId']) {
    if (row[name] !== undefined && row[name] !== null && !( ['projectId', 'taskId', 'runId'].includes(name) ? storageId(row[name]) : nativeRef(row[name]))) corrupt();
  }
  if (row.projectId != null && row.projectId !== projectId) fail('TARGET_MISMATCH', 'journal-project-identity', offset);
  return row;
}

async function readWorkflowEventPage({storeRoot, eventsRoot, projectId, taskId, runId, sanitize,
  cursor = null, limit = 30, maxBytes = MAX_SCAN, maxLineBytes = MAX_LINE, maxPayloadBytes = MAX_PAYLOAD, signal, fs = nativeFs}) {
  validateEventReadOptions({cursor, limit, maxBytes, maxLineBytes, maxPayloadBytes});
  if (![projectId, taskId, runId].every(storageId)) fail('TARGET_MISMATCH', 'invalid-owner');
  const file = path.join(eventsRoot, 'workflow.jsonl'), relative = path.relative(storeRoot, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) fail('TARGET_MISMATCH', 'journal-outside-owner');
  signal?.throwIfAborted();
  const canonical = await fs.realpath(storeRoot), rootBefore = await fs.stat(storeRoot, {bigint: true});
  const rootIdentity = stat => [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
  // Check every existing component, including junctions detectable via realpath.
  // Root ctime/mtime may change on unrelated writes; its inode/birth identity may not.
  const check = async (allowMissing = false) => {
    signal?.throwIfAborted();
    if (key(await fs.realpath(storeRoot)) !== key(canonical) || !same(rootIdentity(rootBefore), rootIdentity(await fs.stat(storeRoot, {bigint: true})))) changed();
    let current = storeRoot;
    for (const part of ['', ...relative.split(path.sep)]) {
      if (part) current = path.join(current, part);
      try {
        if ((await fs.lstat(current)).isSymbolicLink() || key(await fs.realpath(current)) !== key(path.resolve(canonical, path.relative(storeRoot, current)))) fail('TARGET_MISMATCH', 'linked-journal-namespace');
      } catch (error) { if (allowMissing && error.code === 'ENOENT') return false; throw error; }
    }
    return true;
  };
  const source = {kind: 'native-workflow-journal', relativePath: relative, order: 'physical-append',
    policy: 'saved-sanitized-rows-resanitized-on-read', terminalProof: false,
    limits: {scanBytes: maxBytes, lineBytesIncludingLF: maxLineBytes, chunkBytes: 65536, payloadBytes: maxPayloadBytes, items: limit, metadataReserveBytes: 8192},
    identityPolicy: 'dev/ino/size/mtimeNs/ctimeNs; no detection of identity-preserving stealth rewrites',
    historyPolicy: 'retained observations only; best-effort writers, private and unrecorded events excluded'};
  const boundedResult = result => {
    signal?.throwIfAborted();
    if (Buffer.byteLength(JSON.stringify(result)) > maxPayloadBytes) fail('CENTER_READ_LIMIT', 'page-payload-too-large');
    return result;
  };
  const budget = createNativeReadBudget(maxBytes);
  return budget.run(async () => {
    let handle;
    let verifySource;
    try {
      const exists = await check(true);
      signal?.throwIfAborted();
      if (!exists) {
        if (cursor !== null) changed();
        return boundedResult({available: false, projectId, taskId, runId, source, items: [], cursor: null, total: null, sourceRevision: null, readBytes: 0,
          coverage: {complete: false, issues: [{code: 'MANAGED_EVENT_JOURNAL_NOT_RECORDED'}]}});
      }
      handle = await fs.open(file, 'r');
    } catch (error) { if (error.code === 'ENOENT') changed(); throw error; }
    // Every operation after open, including initial stat and cursor validation,
    // belongs to this finally. Never close the writer's or another reader's handle.
    try {
      signal?.throwIfAborted();
      const before = identity(await handle.stat({bigint: true}));
      if (!same(before, identity(await fs.stat(file, {bigint: true})))) changed();
      await check();
      const size = Number(before[2]), scope = hash([projectId, taskId, runId, 'workflow', 'selected-run-and-task-across-runs']);
      const sourceRevision = 'sha256:' + hash([key(canonical), rootIdentity(rootBefore), relative, before]);
      verifySource = async () => {
        signal?.throwIfAborted();
        if (!same(before, identity(await handle.stat({bigint: true})))) changed();
        await check();
        if (!same(before, identity(await fs.stat(file, {bigint: true})))) changed();
        await check();
        signal?.throwIfAborted();
      };
      if (cursor !== null && (cursor.revision !== sourceRevision || cursor.scope !== scope || cursor.offset >= size)) changed();
      const read = async (buffer, position) => {
        signal?.throwIfAborted();
        const result = await readNativeBytes(handle, buffer, 0, buffer.length, position);
        signal?.throwIfAborted();
        if (!result.bytesRead) changed();
        return result.bytesRead;
      };
      const start = cursor?.offset ?? 0;
      if (start) {
        const guard = Buffer.alloc(1);
        await read(guard, start - 1);
        if (guard[0] !== 10) fail('TARGET_MISMATCH', 'cursor-not-row-boundary');
      }
      const items = [], counters = {selectedRun: 0, taskAcrossRuns: 0, projectUnbound: 0, otherTask: 0, otherRun: 0, blank: 0};
      let position = start, consumed = start, pending = Buffer.alloc(0), payloadBytes = 2, stopped = false;
      while (position < size && !stopped) {
        const remaining = maxBytes - budget.snapshot().bytesRead;
        if (!remaining) break;
        const buffer = Buffer.alloc(Math.min(65536, size - position, remaining));
        const bytes = await read(buffer, position);
        position += bytes;
        let chunk = buffer.subarray(0, bytes), end;
        while ((end = chunk.indexOf(10)) >= 0) {
          const length = pending.length + end + 1;
          if (length > maxLineBytes) fail('CENTER_READ_LIMIT', 'line-too-large', consumed);
          const line = pending.length ? Buffer.concat([pending, chunk.subarray(0, end)]) : chunk.subarray(0, end);
          const row = parseRow(line.length && line[line.length - 1] === 13 ? line.subarray(0, -1) : line, consumed, projectId);
          let item = null, counter;
          if (!row) counter = 'blank';
          else if (row.taskId == null) counter = 'projectUnbound';
          else if (row.taskId !== taskId) counter = 'otherTask';
          else if (row.runId != null && row.runId !== runId) counter = 'otherRun';
          else {
            counter = row.runId == null ? 'taskAcrossRuns' : 'selectedRun';
            item = {row: sanitize(row), eventScope: counter === 'selectedRun' ? 'selected-run' : 'task-across-runs',
              binding: counter === 'selectedRun' ? 'recorded-task-run' : 'run-not-recorded',
              sourceRef: {revision: sourceRevision, byteOffset: consumed, displayOnly: true}};
            const bytes = Buffer.byteLength(JSON.stringify(item)) + (items.length ? 1 : 0);
            // Fixed bounded metadata reserve; final serialized size is checked too.
            if (payloadBytes + bytes + 8192 > maxPayloadBytes) {
              if (!items.length) fail('CENTER_READ_LIMIT', 'page-payload-too-large', consumed);
              stopped = true; break;
            }
            payloadBytes += bytes;
          }
          if (item) items.push(item);
          counters[counter]++;
          consumed += length;
          pending = Buffer.alloc(0);
          chunk = chunk.subarray(end + 1);
          if (items.length === limit) { stopped = true; break; }
        }
        if (!stopped) {
          if (pending.length + chunk.length >= maxLineBytes) fail('CENTER_READ_LIMIT', 'line-too-large', consumed);
          pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
        }
      }
      if (!stopped && position === size && pending.length) fail('MANAGED_EVENT_JOURNAL_PARTIAL_TAIL', 'unterminated-tail', consumed);
      if (consumed === start && consumed < size) fail('CENTER_READ_LIMIT', 'no-complete-row-in-budget', start);
      const more = consumed < size;
      await verifySource();
      const historyComplete = start === 0 && !more;
      const result = {available: true, projectId, taskId, runId, source, items,
        cursor: more ? {revision: sourceRevision, scope, offset: consumed} : null,
        total: historyComplete ? items.length : null, sourceRevision, readBytes: budget.snapshot().bytesRead,
        coverage: {complete: historyComplete, issues: more ? [{code: 'MANAGED_EVENT_JOURNAL_MORE_RANGE'}] : start ? [{code: 'MANAGED_EVENT_JOURNAL_RANGE_ONLY'}] : [],
          start, end: consumed, sourceBytes: size, scanLimited: more && !stopped, hasMore: more, pageValidated: true, historyComplete,
          counters, counterScope: 'scanned-row-range', executionCompleteness: false}};
      return boundedResult(result);
    } catch (error) {
      // A racing truncate/replace must not masquerade as durable corruption or
      // a partial tail that the section adapter is allowed to isolate.
      if (['MANAGED_EVENT_JOURNAL_CORRUPT', 'MANAGED_EVENT_JOURNAL_PARTIAL_TAIL'].includes(error.code)) {
        try { await verifySource?.(); } catch (validation) { if (validation.code === 'ENOENT') changed(); throw validation; }
      }
      if (error.code === 'ENOENT') changed(); throw error;
    }
    finally { await handle.close(); }
  });
}

module.exports = {readWorkflowEventPage, validateEventReadOptions};
