"use strict";

const path = require("node:path");
const {Worker} = require("node:worker_threads");

const LAYOUTS = Object.freeze(["domains", "dependencies", "compact"]);
// Existing capsule styles reach 336+84 by 52+62 at the largest text setting.
// Reserve that footprint in graph coordinates; CSS text size must not create
// collisions in an otherwise valid system layout.
const CELL = Object.freeze({width: 420, height: 114});
const GAP = Object.freeze({x: 64, y: 64});
const COMPACT_GAP = 24;

function freeImplementationPosition(occupied) {
  if (!Array.isArray(occupied) || occupied.some(point => !Number.isFinite(point?.x) || !Number.isFinite(point?.y)))
    throw new TypeError("Invalid technical placement geometry.");
  for (let row = 0; row < 10000; row += 1) for (let column = 0; column < 20; column += 1) {
    const point = {x: 40 + column * (CELL.width + COMPACT_GAP), y: 40 + row * (CELL.height + COMPACT_GAP)};
    if (occupied.every(other => Math.abs(other.x - point.x) >= CELL.width + COMPACT_GAP ||
      Math.abs(other.y - point.y) >= CELL.height + COMPACT_GAP)) return point;
  }
  throw new RangeError("Technical layout has no free placement.");
}

function createImplementationPlacer(occupied) {
  if (!Array.isArray(occupied) || occupied.some(point => !Number.isFinite(point?.x) || !Number.isFinite(point?.y)))
    throw new TypeError("Invalid technical placement geometry.");
  const pitchX = CELL.width + COMPACT_GAP, pitchY = CELL.height + COMPACT_GAP;
  const blocked = new Set();
  const mark = point => {
    const column = Math.floor((point.x - 40) / pitchX);
    const row = Math.floor((point.y - 40) / pitchY);
    for (let y = row - 1; y <= row + 1; y += 1) {
      if (y < 0 || y >= 10000) continue;
      for (let x = column - 1; x <= column + 1; x += 1) {
        if (x < 0 || x >= 20) continue;
        const candidateX = 40 + x * pitchX, candidateY = 40 + y * pitchY;
        if (Math.abs(point.x - candidateX) < pitchX && Math.abs(point.y - candidateY) < pitchY)
          blocked.add(y * 20 + x);
      }
    }
  };
  occupied.forEach(mark);
  let cursor = 0;
  return () => {
    while (cursor < 200000 && blocked.has(cursor)) cursor += 1;
    if (cursor >= 200000) throw new RangeError("Technical layout has no free placement.");
    const point = {x: 40 + (cursor % 20) * pitchX, y: 40 + Math.floor(cursor / 20) * pitchY};
    mark(point);
    cursor += 1;
    return point;
  };
}

function implementationGroupFrame(memberIds, positions) {
  if (!Array.isArray(memberIds) || !memberIds.length || !(positions instanceof Map))
    throw new TypeError("Invalid technical group members.");
  const members = memberIds.map(id => positions.get(id));
  if (members.some(point => !Number.isFinite(point?.x) || !Number.isFinite(point?.y)))
    throw new TypeError("Invalid technical group position.");
  const left = Math.min(...members.map(point => point.x)) - 24;
  const top = Math.min(...members.map(point => point.y)) - 40;
  const right = Math.max(...members.map(point => point.x + CELL.width)) + 24;
  const bottom = Math.max(...members.map(point => point.y + CELL.height)) + 24;
  return {position: {x: left, y: top}, size: {width: right - left, height: bottom - top}};
}

function refreshImplementationGroupFrames(index, groupIds = index?.spaces?.implementation?.groupIds) {
  const space = index?.spaces?.implementation;
  if (!space || !Array.isArray(space.capsuleIds) || !Array.isArray(groupIds))
    throw new TypeError("Invalid implementation group projection.");
  const positions = new Map(space.capsuleIds.map(id => [id, index.capsules[id]?.position]));
  for (const groupId of groupIds) {
    if (!space.groupIds.includes(groupId) || !index.groups[groupId])
      throw new TypeError("Unknown implementation group.");
    const members = space.capsuleIds.filter(id => index.capsules[id]?.groupIds?.includes(groupId));
    if (!members.length) continue;
    const frame = implementationGroupFrame(members, positions);
    index.groups[groupId].position = frame.position;
    index.groups[groupId].size = frame.size;
  }
}

function sorted(values) { return [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0); }

function dependencyOrder(ids, connections) {
  const members = new Set(ids), outgoing = new Map(ids.map(id => [id, []]));
  for (const edge of connections) if (members.has(edge.from.id) && members.has(edge.to.id)) outgoing.get(edge.from.id).push(edge.to.id);
  for (const edges of outgoing.values()) edges.sort();
  let sequence = 0;
  const indices = new Map(), low = new Map(), stack = [], onStack = new Set(), components = [];
  const visit = id => {
    indices.set(id, sequence); low.set(id, sequence++); stack.push(id); onStack.add(id);
    for (const next of outgoing.get(id)) {
      if (!indices.has(next)) { visit(next); low.set(id, Math.min(low.get(id), low.get(next))); }
      else if (onStack.has(next)) low.set(id, Math.min(low.get(id), indices.get(next)));
    }
    if (low.get(id) === indices.get(id)) {
      const component = [];
      let next;
      do { next = stack.pop(); onStack.delete(next); component.push(next); } while (next !== id);
      components.push(sorted(component));
    }
  };
  for (const id of ids) if (!indices.has(id)) visit(id);
  components.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const componentOf = new Map();
  components.forEach((component, index) => component.forEach(id => componentOf.set(id, index)));
  const next = components.map(() => new Set()), indegree = components.map(() => 0);
  for (const [id, edges] of outgoing) for (const destination of edges) {
    const from = componentOf.get(id), to = componentOf.get(destination);
    if (from !== to && !next[from].has(to)) { next[from].add(to); indegree[to] += 1; }
  }
  let frontier = components.map((_, index) => index).filter(index => !indegree[index]);
  const layers = [];
  while (frontier.length) {
    frontier.sort((a, b) => a - b);
    layers.push(frontier.flatMap(index => components[index]));
    const following = [];
    for (const index of frontier) for (const to of next[index]) if (--indegree[to] === 0) following.push(to);
    frontier = following;
  }
  if (layers.flat().length !== ids.length) throw new TypeError("Invalid dependency graph.");
  return layers;
}

function layoutImplementationGraph(index, layout) {
  if (!LAYOUTS.includes(layout) || index?.schemaVersion !== 2 || index.spaces?.implementation?.lifecycle !== "ready") throw new TypeError("Invalid implementation layout request.");
  const space = index.spaces.implementation, ids = sorted(space.capsuleIds);
  if (ids.length > 2000) throw new RangeError("Implementation layout exceeds the v1 graph limit.");
  if (ids.some(id => !index.capsules[id])) throw new TypeError("Missing technical capsule.");
  const positions = new Map();
  if (layout === "dependencies") {
    const connectionIds = new Set(space.connectionIds);
    const edges = index.connections.filter(edge => connectionIds.has(edge.id));
    dependencyOrder(ids, edges).forEach((layer, column) => layer.forEach((id, row) => positions.set(id, {x: 40 + column * (CELL.width + GAP.x), y: 40 + row * (CELL.height + GAP.y)})));
  } else {
    const domains = layout === "domains" ? sorted(new Set(ids.map(id => index.capsules[id].groupIds[0] || ""))) : [""];
    let baseY = 40;
    for (const domain of domains) {
      const domainIds = ids.filter(id => layout !== "domains" || (index.capsules[id].groupIds[0] || "") === domain);
      const columns = layout === "compact" ? Math.max(1, Math.ceil(Math.sqrt(ids.length))) : Math.max(1, Math.min(5, Math.ceil(Math.sqrt(domainIds.length))));
      domainIds.forEach((id, indexInDomain) => positions.set(id, {
        x: 40 + (indexInDomain % columns) * (CELL.width + (layout === "compact" ? COMPACT_GAP : GAP.x)),
        y: baseY + Math.floor(indexInDomain / columns) * (CELL.height + (layout === "compact" ? COMPACT_GAP : GAP.y))
      }));
      baseY += Math.ceil(domainIds.length / columns) * (CELL.height + (layout === "compact" ? COMPACT_GAP : GAP.y)) + GAP.y;
    }
  }
  return positions;
}

function layoutWorkerPath(directory = __dirname, resourcesPath = process.resourcesPath) {
  const archived = typeof resourcesPath === "string" && path.join(resourcesPath, "app.asar", "implementation-map");
  if (archived && directory === archived)
    return path.join(resourcesPath, "app.asar.unpacked", "implementation-map", "layout-worker.js");
  return path.join(directory, "layout-worker.js");
}

async function layoutImplementationGraphAsync(index, layout) {
  const space = index?.spaces?.implementation;
  if (!Array.isArray(space?.capsuleIds) || space.capsuleIds.length <= 500)
    return layoutImplementationGraph(index, layout);
  if (!LAYOUTS.includes(layout) || index.schemaVersion !== 2 || space.lifecycle !== "ready" ||
    space.capsuleIds.length > 2000 || !Array.isArray(index.connections) ||
    space.capsuleIds.some(id => !index.capsules?.[id]))
    throw new TypeError("Invalid implementation layout request.");
  const ids = [...space.capsuleIds];
  const idSet = new Set(ids);
  if (idSet.size !== ids.length || !Array.isArray(space.connectionIds))
    throw new TypeError("Invalid implementation layout request.");
  const connectionIds = new Set(space.connectionIds);
  const projection = {schemaVersion: 2,
    spaces: {implementation: {lifecycle: "ready", capsuleIds: ids,
      connectionIds: [...connectionIds]}},
    capsules: Object.fromEntries(ids.map(id => [id, {groupIds: index.capsules[id].groupIds || []}])),
    connections: index.connections.filter(item => connectionIds.has(item.id))};
  const positions = await new Promise((resolve, reject) => {
    const worker = new Worker(layoutWorkerPath(), {workerData: {index: projection, layout}});
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (error) reject(error); else resolve(result);
    };
    worker.once("message", message => {
      if (message?.ok !== true) { finish(new TypeError("Technical layout worker failed.")); return; }
      finish(null, message.positions);
    });
    worker.once("error", error => finish(error));
    worker.once("exit", code => { if (!settled) finish(new Error(`Technical layout worker exited: ${code}`)); });
  });
  if (!Array.isArray(positions) || positions.length !== ids.length ||
    positions.some(row => !Array.isArray(row) || row.length !== 2 ||
      !idSet.has(row[0]) || !Number.isFinite(row[1]?.x) || !Number.isFinite(row[1]?.y)) ||
    new Set(positions.map(row => row[0])).size !== ids.length)
    throw new TypeError("Technical layout worker returned invalid positions.");
  return new Map(positions);
}

module.exports = {LAYOUTS, CELL, COMPACT_GAP, dependencyOrder, freeImplementationPosition,
  createImplementationPlacer, implementationGroupFrame, refreshImplementationGroupFrames, layoutImplementationGraph, layoutWorkerPath,
  layoutImplementationGraphAsync};
