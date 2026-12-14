'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {LOCALES:interfaceLocales,assertLocale} = require('./locale-contract');

const LOCALES = Object.freeze(interfaceLocales.filter(locale=>locale!=='ru'));
const INSTRUCTION_MANIFEST_VERSION = 6;
const PROJECT_DOMAINS = Object.freeze(['project', 'smart-memory', 'content']);
const PLAN_DOMAINS = Object.freeze([...PROJECT_DOMAINS, 'idea-plan']);
const INSTRUCTION_DOMAINS = Object.freeze([...PLAN_DOMAINS, 'map-authoring']);
const LEGACY_DOMAINS = Object.freeze({1:['project'],2:['project','smart-memory'],3:PROJECT_DOMAINS,4:PROJECT_DOMAINS,5:PLAN_DOMAINS});
const MANIFEST_LIMIT = 128 * 1024;
const DOMAIN_LIMIT = 512 * 1024;
const MAX_DOMAIN_KEYS = 512;
const CATALOG_VERSION = /^instructions-project-[a-f0-9]{20}$/u;
const PROMPT_ID = /^project-(?:spec|plan|map|role|content|platform)\.[A-Za-z0-9._-]+$/u;
const SHA = /^[a-f0-9]{64}$/u;
const BODY_HASH = /^sha256:[a-f0-9]{64}$/u;

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const bodyHash = value => 'sha256:' + sha(Buffer.from(value, 'utf8'));
function domainForInstruction(id, version = INSTRUCTION_MANIFEST_VERSION) {
  if (version === 1) return 'project';
  if (id.startsWith('project-platform.smart-memory-phase-')) return 'smart-memory';
  if (version >= 3 && /^project-platform\.content-(?:preparation|discovery|evaluation|search|application-review|discussion)-/u.test(id)) return 'content';
  if (version >= 5 && id.startsWith('project-platform.idea-plan-')) return 'idea-plan';
  if (version >= 6 && id.startsWith('project-platform.map-authoring-')) return 'map-authoring';
  return 'project';
}
const instructionResourcePath = (locale, domain) => 'locales/' + locale + '/instructions-' + domain + '.json';

function invalid(message, code = 'INSTRUCTION_CATALOG_INVALID') {
  return Object.assign(Error(message), {code});
}

function exact(value, fields) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join('\0') === [...fields].sort().join('\0'));
}

function read(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw invalid('Instruction resource exceeds its byte budget.');
    const bytes = Buffer.alloc(Math.min(maxBytes + 1, stat.size + 1));
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw invalid('Instruction resource changed while being read.');
    return bytes.subarray(0, length);
  } catch (error) {
    if (error.code === 'INSTRUCTION_CATALOG_INVALID') throw error;
    throw invalid('Instruction resource could not be read.');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function parse(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
  } catch {
    throw invalid('Instruction resource is not valid UTF-8 JSON.');
  }
}

function validateResource(resource, locale, domain) {
  if (!exact(resource, ['path','sha256']) ||
      resource.path !== instructionResourcePath(locale, domain) ||
      typeof resource.sha256 !== 'string' || !SHA.test(resource.sha256)) {
    throw invalid('Invalid instruction resource path or checksum.');
  }
  Object.freeze(resource);
}

function readManifest(file) {
  const value = parse(read(file, MANIFEST_LIMIT));
  const version = value?.schemaVersion;
  const current=version===INSTRUCTION_MANIFEST_VERSION;
  const domains=current?INSTRUCTION_DOMAINS:Number.isInteger(version)&&LEGACY_DOMAINS[version];
  const fields=['schemaVersion','catalogVersion','sources','resources'];
  // Compact manifests enumerate their keys through source identities.
  const compact=version===4||version===5||current;
  const keys=compact?Object.keys(value.sources??{}).sort():value?.keys;
  if (!exact(value, compact?fields:[...fields,'keys']) ||
      !domains ||
      typeof value.catalogVersion !== 'string' || !CATALOG_VERSION.test(value.catalogVersion) ||
      !Array.isArray(keys) || !keys.length || keys.length > MAX_DOMAIN_KEYS * domains.length ||
      keys.some(id => typeof id !== 'string' || !PROMPT_ID.test(id)) ||
      keys.join('\0') !== [...new Set(keys)].sort().join('\0') ||
      !exact(value.sources, keys) || !exact(value.resources, LOCALES)) {
    throw invalid('Invalid instruction manifest.');
  }
  const partition = Object.fromEntries(domains.map(name => [name,[]]));
  for (const id of keys) {
    const source = value.sources[id];
    if (!exact(source,['version','hash']) || typeof source.version !== 'string' ||
        !source.version || source.version.length > 100 ||
        typeof source.hash !== 'string' || !BODY_HASH.test(source.hash)) {
      throw invalid('Invalid instruction source identity.');
    }
    const owner = domainForInstruction(id, version);
    partition[owner].push(id);
    Object.freeze(source);
  }
  for (const ids of Object.values(partition)) {
    if (!ids.length || ids.length > MAX_DOMAIN_KEYS) throw invalid('Invalid instruction resource key budget.');
    Object.freeze(ids);
  }
  for (const locale of LOCALES) {
    const resource = value.resources[locale];
    if (value.schemaVersion === 1) validateResource(resource, locale, 'project');
    else {
      if (!exact(resource, domains)) throw invalid('Invalid instruction resource domains.');
      for (const domain of domains) validateResource(resource[domain], locale, domain);
      Object.freeze(resource);
    }
  }
  Object.freeze(value.sources);
  Object.freeze(value.resources);
  return {manifest:Object.freeze({...value,keys:Object.freeze(keys)}), partition:Object.freeze(partition)};
}

function loadResource(root, resource, keys) {
  const bytes = read(path.join(root, resource.path), DOMAIN_LIMIT);
  if (sha(bytes) !== resource.sha256) throw invalid('Instruction catalog checksum mismatch.');
  const data = parse(bytes);
  if (!exact(data, keys)) throw invalid('Instruction key set does not match the manifest.');
  for (const id of keys) {
    const value = data[id];
    if (!exact(value, ['revision','body','hash']) || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
        typeof value.body !== 'string' || !value.body.trim() || Buffer.byteLength(value.body) > 65536 ||
        typeof value.hash !== 'string' || !BODY_HASH.test(value.hash) || bodyHash(value.body) !== value.hash) {
      throw invalid('Invalid instruction translation body.');
    }
    Object.freeze(value);
  }
  return data;
}

class InstructionCatalog {
  constructor({root = path.resolve(__dirname, '..')} = {}) {
    this.root = path.resolve(root);
    this.cache = new Map();
    this.manifest = null;
    this.partition = null;
  }

  #manifest() {
    if (!this.manifest) {
      const {manifest, partition} = readManifest(path.join(this.root, 'localization/instruction-manifest.json'));
      this.manifest = manifest;
      this.partition = partition;
    }
    return this.manifest;
  }

  load(locale) {
    assertLocale(locale);
    if (locale === 'ru') throw invalid('Russian instructions come from the native source.');
    if (this.cache.has(locale)) return this.cache.get(locale);
    const manifest = this.#manifest();
    const resources = manifest.schemaVersion === 1 ? {project:manifest.resources[locale]} : manifest.resources[locale];
    const data = {};
    for (const [domain, ids] of Object.entries(this.partition)) {
      Object.assign(data, loadResource(this.root, resources[domain], ids));
    }
    const result = Object.freeze(data);
    this.cache.set(locale, result);
    return result;
  }

  resolve(source,{locale,translationRevision=null}={}) {
    assertLocale(locale);
    if (!source || typeof source.promptId !== 'string' || typeof source.version !== 'string' ||
        typeof source.body !== 'string' || typeof source.hash !== 'string' || source.hash !== bodyHash(source.body)) {
      throw invalid('The selected source instruction or its hash is invalid.', 'INSTRUCTION_SOURCE_INVALID');
    }
    if (locale === 'ru') {
      if (translationRevision !== null) throw invalid('Russian source has no translation revision.');
      return Object.freeze({schemaVersion:'LocalizedInstruction.v1',promptId:source.promptId,locale,sourceVersion:source.version,sourceHash:source.hash,translationRevision:null,body:source.body,bodyHash:source.hash,catalogVersion:null});
    }
    if (source.isDefault !== true) throw invalid('Only a recorded built-in instruction can be translated.', 'INSTRUCTION_OVERRIDE_OPAQUE');
    const data = this.load(locale);
    const manifest = this.#manifest();
    const expected = manifest.sources[source.promptId];
    const translated = data[source.promptId];
    if (!expected || !translated || expected.version !== source.version || expected.hash !== source.hash) {
      throw invalid('Translation does not match the selected source revision.', 'INSTRUCTION_SOURCE_CHANGED');
    }
    if (translationRevision !== null && translationRevision !== translated.revision) {
      throw invalid('The requested translation revision is unavailable.', 'INSTRUCTION_TRANSLATION_CHANGED');
    }
    return Object.freeze({schemaVersion:'LocalizedInstruction.v1',promptId:source.promptId,locale,sourceVersion:source.version,sourceHash:source.hash,translationRevision:translated.revision,body:translated.body,bodyHash:translated.hash,catalogVersion:manifest.catalogVersion});
  }
}

module.exports = {InstructionCatalog, bodyHash, domainForInstruction, instructionResourcePath, INSTRUCTION_MANIFEST_VERSION, INSTRUCTION_DOMAINS, LOCALES, DOMAIN_LIMIT, MANIFEST_LIMIT, MAX_DOMAIN_KEYS};
