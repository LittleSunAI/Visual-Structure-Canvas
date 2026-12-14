"use strict";

const crypto = require("node:crypto");

const KINDS = new Set(["contains", "depends-on", "calls", "publishes", "consumes", "coordinates-with"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function connectionId(from, to, relation) {
  if (!ID.test(from) || !ID.test(to) || !KINDS.has(relation)) throw new TypeError("Invalid technical relation.");
  return `technical_link_${crypto.createHash("sha256").update(`${from}\0${to}\0${relation}`).digest("hex").slice(0, 24)}`;
}

function connectionFor(mutation) {
  if (!mutation || mutation.kind !== "put-connection" || mutation.connectionId !== connectionId(mutation.from, mutation.to, mutation.relation)) throw new TypeError("Invalid technical connection mutation.");
  return {id: mutation.connectionId, from: {id: mutation.from, port: "right"}, to: {id: mutation.to, port: "left"}, label: mutation.relation};
}

module.exports = {KINDS, connectionId, connectionFor};
