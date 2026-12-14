"use strict";

const {hasUnpairedSurrogate} = require("./canonical");

// One definition supplies both the model-facing JSON Schemas and runtime checks.
const PROFILE_LIMITS = Object.freeze({small: {mechanisms: 75, relations: 600}, medium: {mechanisms: 600, relations: 6000}, large: {mechanisms: 2000, relations: 20000}});
const JSON_LIMITS = Object.freeze({small: {bytes: 2 * 1024 * 1024, items: 20000, depth: 24}, medium: {bytes: 4 * 1024 * 1024, items: 100000, depth: 32}, large: {bytes: 8 * 1024 * 1024, items: 300000, depth: 32}});
const SAFE_ID = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$";
const RELATIONS = Object.freeze(["contains", "depends-on", "calls", "publishes", "consumes", "coordinates-with"]);
const string = (maxLength, minLength = 1, pattern = null) => ({type: "string", minLength, maxLength, ...(pattern ? {pattern} : {})});
const array = (items, maxItems, minItems = 0) => ({type: "array", items, minItems, maxItems});
const object = properties => ({type: "object", additionalProperties: false, required: Object.keys(properties), properties});
const enumeration = values => ({type: "string", enum: values});
const id = string(128, 1, SAFE_ID);
// A title is one trim-stable line in both the model-facing schema and runtime.
const title = string(160, 1, "^(?![\\s\\S]*[\\r\\n])\\S(?:[^\\r\\n]*\\S)?$");
const evidenceKeys = (max = 8, min = 1) => ({...array(id, max, min), uniqueItems: true});
const decision = values => object({candidateKey: id, verdict: enumeration(values), evidenceKeys: evidenceKeys(), reason: string(500)});
const issue = object({problem: string(500), evidenceKey: {type: ["string", "null"], pattern: SAFE_ID, maxLength: 128}, requiredChange: string(500)});

function modelSchemas(profile = "small") {
  const limits = PROFILE_LIMITS[profile];
  if (!limits) throw new TypeError("Unknown resource profile.");
  const relation = object({kind: enumeration(RELATIONS), toKey: id, evidenceKeys: evidenceKeys()});
  const mechanism = object({
    key: id, title, purpose: string(4000),
    behavior: array(string(1000), 64, 1), boundaries: array(string(1000), 64, 1),
    parts: array(object({key: id, title, summary: string(2000)}), 64),
    relations: array(relation, 256), evidenceKeys: evidenceKeys(64)
  });
  const review = object({verdict: enumeration(["pass", "revise", "blocked"]), issues: array(issue, 16)});
  review.allOf = [["pass", 0, 0], ["revise", 1, 16], ["blocked", 1, 1]].map(([verdict, minItems, maxItems]) => ({
    if: {properties: {verdict: {const: verdict}}, required: ["verdict"]},
    then: {properties: {issues: {type: "array", minItems, maxItems}}}
  }));
  const root = (name, schema) => ({$schema: "https://json-schema.org/draft/2020-12/schema", $id: `vsc://implementation-map/model/${name}/${profile}/v1`, ...schema});
  return {
    outline: root("outline", object({mechanisms: array(mechanism, limits.mechanisms)})),
    match: root("match", object({results: array(decision(["same", "different", "uncertain"]), 200)})),
    transition: root("transition", object({results: array(decision(["split", "merge", "not_transition", "uncertain"]), 200)})),
    presence: root("presence", object({results: array(decision(["present", "absent", "uncertain"]), 200)})),
    review: root("review", review)
  };
}

function fail(location) { throw new TypeError(`Invalid model output at ${location}.`); }

function parseModelJson(raw, {profile = "small"} = {}) {
  const limits = JSON_LIMITS[profile];
  if (!limits || typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > limits.bytes) fail("JSON size");
  let offset = 0, items = 0;
  const white = () => { while (/\s/u.test(raw[offset] || "") && offset < raw.length) offset += 1; };
  const quoted = () => {
    if (raw[offset] !== '"') fail("JSON string");
    const start = offset++;
    let escaped = false;
    while (offset < raw.length) {
      const char = raw[offset++];
      if (escaped) { escaped = false; continue; }
      if (char === "\\") { escaped = true; continue; }
      if (char === '"') {
        try { return JSON.parse(raw.slice(start, offset)); } catch (_) { fail("JSON string"); }
      }
    }
    fail("JSON string");
  };
  const value = depth => {
    if (++items > limits.items || depth > limits.depth) fail("JSON limits");
    white();
    const char = raw[offset];
    if (char === '"') { quoted(); return; }
    if (char === "{") {
      offset += 1; white();
      const keys = new Set();
      if (raw[offset] === "}") { offset += 1; return; }
      while (offset < raw.length) {
        white();
        const key = quoted();
        if (keys.has(key)) fail("duplicate JSON key");
        keys.add(key); white();
        if (raw[offset++] !== ":") fail("JSON object");
        value(depth + 1); white();
        const delimiter = raw[offset++];
        if (delimiter === "}") return;
        if (delimiter !== ",") fail("JSON object");
      }
      fail("JSON object");
    }
    if (char === "[") {
      offset += 1; white();
      if (raw[offset] === "]") { offset += 1; return; }
      while (offset < raw.length) {
        value(depth + 1); white();
        const delimiter = raw[offset++];
        if (delimiter === "]") return;
        if (delimiter !== ",") fail("JSON array");
      }
      fail("JSON array");
    }
    const tail = raw.slice(offset);
    const token = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u.exec(tail)?.[0];
    if (!token) fail("JSON value");
    offset += token.length;
  };
  value(0); white();
  if (offset !== raw.length) fail("JSON trailing content");
  try { return JSON.parse(raw); } catch (_) { fail("JSON syntax"); }
}

function validateAgainstSchema(schema, value, location = "$") {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (!types.includes(actual)) fail(location);
  if (actual === "null") return;
  if (actual === "string") {
    const length = [...value].length;
    if ((schema.minLength !== undefined && length < schema.minLength) || (schema.maxLength !== undefined && length > schema.maxLength) || (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) || (schema.enum && !schema.enum.includes(value))) fail(location);
    if (hasUnpairedSurrogate(value) || value !== value.normalize("NFC") || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail(location);
    return;
  }
  if (actual === "array") {
    if (value.length < schema.minItems || value.length > schema.maxItems) fail(location);
    value.forEach((item, index) => validateAgainstSchema(schema.items, item, `${location}[${index}]`));
    return;
  }
  if (actual === "object") {
    const keys = Object.keys(value);
    if (keys.some(key => !Object.hasOwn(schema.properties, key)) || schema.required.some(key => !Object.hasOwn(value, key))) fail(location);
    for (const key of keys) validateAgainstSchema(schema.properties[key], value[key], `${location}.${key}`);
  }
}

function unique(values, location) {
  if (new Set(values).size !== values.length) fail(location);
}

function validateEvidenceKeys(keys, allowed, location) {
  unique(keys, location);
  if (keys.some(key => !allowed.has(key))) fail(location);
}

function validateOutline(answer, allowed, profile) {
  const limits = PROFILE_LIMITS[profile];
  const mechanisms = answer.mechanisms;
  unique(mechanisms.map(item => item.key), "$.mechanisms.key");
  const keys = new Set(mechanisms.map(item => item.key));
  let relationCount = 0;
  const contains = new Map();
  for (const mechanism of mechanisms) {
    if (mechanism.title.trim() !== mechanism.title || /[\r\n]/u.test(mechanism.title)) fail("$.mechanisms.title");
    validateEvidenceKeys(mechanism.evidenceKeys, allowed, "$.mechanisms.evidenceKeys");
    unique(mechanism.parts.map(part => part.key), "$.mechanisms.parts.key");
    for (const part of mechanism.parts) if (part.title.trim() !== part.title || /[\r\n]/u.test(part.title)) fail("$.mechanisms.parts.title");
    const tuples = [];
    for (const relation of mechanism.relations) {
      relationCount += 1;
      if (!keys.has(relation.toKey)) fail("$.mechanisms.relations.toKey");
      validateEvidenceKeys(relation.evidenceKeys, allowed, "$.mechanisms.relations.evidenceKeys");
      tuples.push(`${relation.kind}\0${relation.toKey}`);
      if (relation.kind === "contains") {
        const children = contains.get(mechanism.key) || [];
        children.push(relation.toKey);
        contains.set(mechanism.key, children);
      }
    }
    unique(tuples, "$.mechanisms.relations");
  }
  if (relationCount > limits.relations) fail("$.mechanisms.relations");
  const active = new Set(), done = new Set();
  const walk = key => {
    if (active.has(key)) fail("$.mechanisms.relations.contains");
    if (done.has(key)) return;
    active.add(key);
    for (const child of contains.get(key) || []) walk(child);
    active.delete(key); done.add(key);
  };
  for (const key of keys) walk(key);
}

function validateModelAnswer(kind, answer, {profile = "small", evidenceKeys: availableKeys = [], candidateKeys = []} = {}) {
  const schemas = modelSchemas(profile);
  const schema = schemas[kind];
  if (!schema) throw new TypeError("Unknown model answer kind.");
  if (typeof answer === "string") answer = parseModelJson(answer, {profile});
  validateAgainstSchema(schema, answer);
  const allowed = new Set(availableKeys);
  if (kind === "outline") validateOutline(answer, allowed, profile);
  else if (kind === "review") {
    const count = answer.issues.length;
    if ((answer.verdict === "pass" && count !== 0) || (answer.verdict === "revise" && (count < 1 || count > 16)) || (answer.verdict === "blocked" && count !== 1)) fail("$.issues");
    for (const item of answer.issues) if (item.evidenceKey !== null && !allowed.has(item.evidenceKey)) fail("$.issues.evidenceKey");
  } else {
    const expected = new Set(candidateKeys);
    if (expected.size !== candidateKeys.length || answer.results.length !== expected.size) fail("$.results");
    unique(answer.results.map(item => item.candidateKey), "$.results.candidateKey");
    for (const item of answer.results) {
      if (!expected.has(item.candidateKey)) fail("$.results.candidateKey");
      validateEvidenceKeys(item.evidenceKeys, allowed, "$.results.evidenceKeys");
    }
  }
  return answer;
}

module.exports = {PROFILE_LIMITS, JSON_LIMITS, modelSchemas, parseModelJson, validateModelAnswer};
