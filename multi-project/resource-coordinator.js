"use strict";

const crypto = require("crypto");
const path = require("node:path");
const {EventEmitter} = require("events");
const {invariant} = require("./errors");
const {notifyObservers} = require("./notify-observers");

const CLAIM_MODES = new Set(["read", "write"]);
const BASELINE = "project-baseline";
const SYSTEM_WIDE = "system-wide";
const DEFAULT_DOMAIN = "source";
const EXCHANGE_LANES = new Set(["idea-exchange-snapshots", "idea-exchange-transfers"]);

function claimKey(claim) {
  const namespace = String(claim.namespace || claim.kind || "").trim().replace(/\\/g, "/").replace(/\/+$/g, "");
  invariant(namespace, "INVALID_RESOURCE_CLAIM", "Resource claim namespace is required.");
  return namespace.toLowerCase();
}

function normalizeClaim(projectId, raw) {
  const mode = String(raw?.mode || "");
  const domain = String(raw?.domain || DEFAULT_DOMAIN).trim().toLowerCase();
  invariant(CLAIM_MODES.has(mode), "INVALID_RESOURCE_CLAIM", "Resource claim mode must be read or write.");
  invariant(domain, "INVALID_RESOURCE_CLAIM", "Resource claim domain is required.");
  return {
    projectId: String(projectId),
    domain,
    ...(raw.resourceRoot ? {resourceRoot: (path.win32.isAbsolute(String(raw.resourceRoot)) ? path.win32.normalize(String(raw.resourceRoot)) : path.resolve(String(raw.resourceRoot))).replace(/\\/g,"/").replace(/\/+$/g,"").toLowerCase()} : {}),
    namespace: claimKey(raw),
    mode,
    ...(raw.baseRevision !== undefined ? {baseRevision: raw.baseRevision} : {}),
    confidence: raw.confidence || "exact"
  };
}

function namespaceOverlaps(left, right) {
  if (left === BASELINE || right === BASELINE) return true;
  if (left === right) return true;
  // A retained lease from an older Canvas version covered both exchange lanes.
  // Preserve that conservative recovery barrier until its native reconciliation.
  if (left === "idea-exchange" && EXCHANGE_LANES.has(right) || right === "idea-exchange" && EXCHANGE_LANES.has(left)) return true;
  const prefixed = value => /^(source-path|document|capsule-document|settings):/.test(value);
  if (!prefixed(left) || !prefixed(right)) return false;
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function claimsConflict(left, right) {
  const bothRoots = left.resourceRoot && right.resourceRoot;
  const nestedRoots = bothRoots && left.resourceRoot !== right.resourceRoot && (left.resourceRoot.startsWith(right.resourceRoot+"/") || right.resourceRoot.startsWith(left.resourceRoot+"/"));
  const systemWide = left.namespace === SYSTEM_WIDE || right.namespace === SYSTEM_WIDE;
  const sameResource = systemWide || (bothRoots ? left.resourceRoot === right.resourceRoot || nestedRoots : left.projectId === right.projectId);
  // Relative namespaces use different origins for nested project roots. Until
  // exact physical paths are supplied, overlap must be treated conservatively.
  const physicalSourceScope=(bothRoots||systemWide)&&(left.domain==="source"&&[BASELINE,SYSTEM_WIDE].includes(left.namespace)||right.domain==="source"&&[BASELINE,SYSTEM_WIDE].includes(right.namespace));
  return sameResource && (left.domain === right.domain||physicalSourceScope) && (left.mode === "write" || right.mode === "write") && (physicalSourceScope||systemWide || nestedRoots || namespaceOverlaps(left.namespace, right.namespace));
}

function normalizeClaims(project,claims) {
  const normalized=Array.isArray(claims)?claims.map(item=>normalizeClaim(project,item)):[];
  invariant(normalized.length>0,"RESOURCE_CLAIM_REQUIRED","Work requires at least one resource claim.");
  // Uncertain reads also need the whole requested domain: a guessed path
  // cannot establish that a different path is safe to mutate concurrently.
  return normalized.map(item=>item.confidence==="exact"?item:{...item,namespace:BASELINE,confidence:"fallback"});
}

class ResourceCoordinator extends EventEmitter {
  constructor({clock = Date.now, ttlMs = 30000, idFactory = crypto.randomUUID, persist = async () => {}} = {}) {
    super();
    invariant(Number.isFinite(ttlMs) && ttlMs > 0, "INVALID_RESOURCE_CONFIGURATION", "ttlMs must be positive.");
    this.clock = clock;
    this.ttlMs = ttlMs;
    this.idFactory = idFactory;
    this.persist = persist;
    this.leases = new Map();
    this.ownerGeneration = new Map();
    this.serial = Promise.resolve();
  }

  restore(snapshot) {
    return this.#serialize(async () => {
    invariant(!snapshot || snapshot.schemaVersion === 1, "RESOURCE_SCHEMA_UNSUPPORTED", "Resource snapshot schema is unsupported.");
    this.leases.clear(); this.ownerGeneration.clear();
    const recovered = [];
    for (const raw of Array.isArray(snapshot?.leases) ? snapshot.leases : []) {
      invariant(raw.leaseId && raw.projectId && raw.ownerType && raw.ownerId && Array.isArray(raw.claims) && raw.claims.length, "RESOURCE_SNAPSHOT_INVALID", "Resource snapshot has an incomplete owner.");
      const lease = {...raw,claims:raw.claims.map(item=>normalizeClaim(raw.projectId,item)),outcome:"unconfirmed",requiresReconciliation:true};
      const ownerKey = `${lease.projectId}/${lease.ownerType}/${lease.ownerId}`;
      this.ownerGeneration.set(ownerKey, Math.max(this.ownerGeneration.get(ownerKey) || 0, Number(lease.generation) || 0));
      this.leases.set(lease.leaseId,lease);
      recovered.push(structuredClone(lease));
    }
    await this.#changed("restored", {leases:recovered});
    return {snapshot:this.snapshot(),recovered};
    });
  }

  acquire({projectId, ownerType, ownerId, claims, generation = null}) {
    return this.#serialize(async () => {
      const project = String(projectId || "");
      const owner = String(ownerId || "");
      invariant(project && owner && ownerType, "INVALID_RESOURCE_OWNER", "Resource owner binding is required.");
      let normalized = normalizeClaims(project,claims);
      const isMutating = normalized.some(item => item.mode === "write");
      if (isMutating && normalized.some(item => item.confidence !== "exact")) {
        const exact = normalized.filter(item => item.confidence === "exact");
        const fallbackDomains = [...new Set(normalized.filter(item => item.confidence !== "exact").map(item => item.domain))];
        normalized = [...exact, ...fallbackDomains.flatMap(domain => {
          const roots=[...new Set(normalized.filter(item=>item.domain===domain&&item.confidence!=="exact").map(item=>item.resourceRoot))];
          return roots.map(resourceRoot=>({projectId:project,domain,namespace:BASELINE,mode:"write",confidence:"fallback",...(resourceRoot?{resourceRoot}:{})}));
        })];
      }
      this.#expire();
      // An equal short owner ID is not delegation. Full-cycle inheritance is
      // requested explicitly by trusted adapters, never inferred from a name.
      const blocker = [...this.leases.values()].find(lease => normalized.some(next => lease.claims.some(held => claimsConflict(next, held))));
      if (blocker) return {granted: false, status: "queued-resource", blocker: {leaseId: blocker.leaseId, ownerType: blocker.ownerType, ownerId: blocker.ownerId}, claims: normalized};
      const ownerKey = `${project}/${ownerType}/${owner}`;
      const nextGeneration = (this.ownerGeneration.get(ownerKey) || 0) + 1;
      this.ownerGeneration.set(ownerKey, nextGeneration);
      const lease = {
        leaseId: this.idFactory(), projectId: project, ownerType: String(ownerType), ownerId: owner,
        generation: nextGeneration, accountGeneration: generation, claims: normalized,
        acquiredAt: this.clock(), expiresAt: this.clock() + this.ttlMs
      };
      this.leases.set(lease.leaseId, lease);
      await this.#changed("acquired", lease);
      return {granted: true, status: "ready", lease: {...lease, claims: lease.claims.map(item => ({...item}))}};
    });
  }

  expand(leaseId, claims) {
    return this.#serialize(async () => {
      const lease = this.#lease(leaseId);
      invariant(!lease.requiresReconciliation,"RESOURCE_RECONCILIATION_REQUIRED","An unknown owner cannot expand its scope.");
      const additions = normalizeClaims(lease.projectId,claims);
      const blocker = [...this.leases.values()].find(other => other.leaseId !== lease.leaseId && additions.some(next => other.claims.some(held => claimsConflict(next, held))));
      if (blocker) return {expanded: false, status: "queued-resource", blocker: {leaseId: blocker.leaseId, ownerId: blocker.ownerId}};
      lease.claims = [...lease.claims, ...additions.filter(next => !lease.claims.some(current => current.domain === next.domain && current.resourceRoot === next.resourceRoot && current.namespace === next.namespace && current.mode === next.mode))];
      lease.expiresAt = this.clock() + this.ttlMs;
      await this.#changed("expanded", lease);
      return {expanded: true, lease: {...lease, claims: lease.claims.map(item => ({...item}))}};
    });
  }

  narrow(leaseId,generation,claims){
    return this.#serialize(async()=>{
      const lease=this.#lease(leaseId);
      this.validateDelegation({leaseId,generation,projectId:lease.projectId,parentOwnerType:lease.ownerType,parentOwnerId:lease.ownerId,claims});
      lease.claims=normalizeClaims(lease.projectId,claims);await this.#changed("narrowed",lease);return structuredClone(lease);
    });
  }

  validateDelegation({leaseId,generation,projectId,parentOwnerType,parentOwnerId,claims}) {
    const lease=this.leases.get(String(leaseId));
    invariant(lease && !lease.requiresReconciliation && lease.expiresAt>this.clock(),"RESOURCE_RECONCILIATION_REQUIRED","Delegation requires a confirmed live parent.");
    invariant(lease.generation===Number(generation)&&lease.projectId===String(projectId)&&lease.ownerType===String(parentOwnerType)&&lease.ownerId===String(parentOwnerId),"TARGET_MISMATCH","Delegation belongs to another parent.");
    const requested=normalizeClaims(lease.projectId,claims);
    const covers=(held,next)=>held.domain===next.domain&&(held.namespace===SYSTEM_WIDE||held.resourceRoot===next.resourceRoot)&&(held.mode==="write"||next.mode==="read")&&(held.namespace===SYSTEM_WIDE||held.namespace===BASELINE||held.namespace===next.namespace||/^(source-path|document|capsule-document|settings):/.test(held.namespace)&&next.namespace.startsWith(held.namespace+"/"));
    invariant(requested.every(next=>lease.claims.some(held=>covers(held,next))),"RESOURCE_DELEGATION_OUT_OF_SCOPE","Child scope exceeds the parent cycle.");
    return structuredClone(lease);
  }

  reconcileOwner({leaseId,generation,projectId,ownerType,ownerId,stopped=false,accountGeneration=undefined,expectedClaims=undefined,expectedAccountGeneration=undefined}) {
    return this.#serialize(async()=>{
      const lease=this.leases.get(String(leaseId));
      invariant(lease&&lease.generation===Number(generation)&&lease.projectId===String(projectId)&&lease.ownerType===String(ownerType)&&lease.ownerId===String(ownerId),"TARGET_MISMATCH","Reconciliation belongs to another resource owner.");
      if(expectedClaims!==undefined)invariant(ownerType==='smart-memory'&&Array.isArray(expectedClaims)&&JSON.stringify(lease.claims)===JSON.stringify(expectedClaims)&&lease.accountGeneration===expectedAccountGeneration,"TARGET_MISMATCH","Native Managed resource settlement requires unchanged exact claims/account.");
      if(accountGeneration!==undefined){invariant(!stopped&&ownerType==='smart-memory'&&Number.isSafeInteger(accountGeneration)&&accountGeneration>=0&&Array.isArray(expectedClaims)&&JSON.stringify(lease.claims)===JSON.stringify(expectedClaims)&&lease.accountGeneration===expectedAccountGeneration,"TARGET_MISMATCH","Account rebind requires unchanged exact native Managed parent claims/account.");lease.accountGeneration=accountGeneration;}
      if(stopped)this.leases.delete(lease.leaseId);
      else {delete lease.requiresReconciliation;delete lease.outcome;lease.expiresAt=this.clock()+this.ttlMs;}
      await this.#changed("reconciled",lease);return structuredClone(lease);
    });
  }

  heartbeat(leaseId, generation, expectedOwner = null) {
    expectedOwner=expectedOwner===null?null:structuredClone(expectedOwner);
    return this.#serialize(async () => {
      const lease = this.#lease(leaseId);
      invariant(lease.generation === Number(generation), "STALE_RESOURCE_LEASE", "Resource lease generation changed.");
      invariant(!lease.requiresReconciliation, "RESOURCE_RECONCILIATION_REQUIRED", "An unknown resource owner must be reconciled before heartbeat.");
      if(expectedOwner)invariant(['projectId','ownerType','ownerId','accountGeneration'].every(key=>lease[key]===expectedOwner[key])&&JSON.stringify(lease.claims)===JSON.stringify(expectedOwner.claims),'TARGET_MISMATCH','Original resource heartbeat owner, account or claims changed.');
      lease.expiresAt = this.clock() + this.ttlMs;
      await this.#changed("heartbeat", lease);
      return {...lease, claims: lease.claims.map(item => ({...item}))};
    });
  }

  release(leaseId, generation) {
    return this.#serialize(async () => {
      const lease = this.#lease(leaseId);
      invariant(lease.generation === Number(generation), "STALE_RESOURCE_LEASE", "Resource lease generation changed.");
      this.leases.delete(lease.leaseId);
      await this.#changed("released", lease);
      return {released: true, leaseId: lease.leaseId};
    });
  }

  reconcileExpired() {
    return this.#serialize(async () => {
      const expired = this.#expire();
      if (expired.length) await this.#changed("expired", {leases: expired});
      return expired.map(lease => ({...lease, outcome: "unconfirmed", requiresReconciliation: true}));
    });
  }

  activeForProject(projectId) {
    return [...this.leases.values()].filter(lease => lease.projectId === String(projectId)).map(lease => ({...lease, ...(lease.expiresAt <= this.clock()?{outcome:"unconfirmed",requiresReconciliation:true}:{}), claims: lease.claims.map(item => ({...item}))}));
  }

  #lease(leaseId) {
    this.#expire();
    const lease = this.leases.get(String(leaseId));
    invariant(lease, "RESOURCE_LEASE_NOT_FOUND", "Resource lease is absent.");
    return lease;
  }

  #expire() {
    const expired = [];
    for (const lease of this.leases.values()) if (lease.expiresAt <= this.clock() && !lease.requiresReconciliation) {
      lease.outcome="unconfirmed";lease.requiresReconciliation=true;expired.push(structuredClone(lease));
    }
    return expired;
  }

  async #changed(type, payload) {
    const snapshot = this.snapshot();
    await this.persist(snapshot);
    notifyObservers(this,"changed",{type,payload:structuredClone(payload),snapshot});
  }

  snapshot() {
    return {schemaVersion: 1, leases: [...this.leases.values()].map(lease => ({...lease, claims: lease.claims.map(item => ({...item}))}))};
  }

  #serialize(operation) {
    const result = this.serial.catch(() => {}).then(async()=>{
      const leases=new Map([...this.leases].map(([id,lease])=>[id,structuredClone(lease)]));
      const generations=new Map(this.ownerGeneration);
      try{return await operation();}catch(error){this.leases=leases;this.ownerGeneration=generations;throw error;}
    });
    this.serial = result;
    return result;
  }
}

module.exports = {ResourceCoordinator, normalizeClaim, normalizeClaims, claimsConflict, namespaceOverlaps, BASELINE, DEFAULT_DOMAIN};
