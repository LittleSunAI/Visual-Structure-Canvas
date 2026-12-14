const path = require("path");
const crypto = require("crypto");
const {timestamp, assert} = require("./smart-memory-domain");

const CLAIM_KINDS = new Set(["file", "component", "data", "config", "build", "external", "unknown"]);
const CLAIM_MODES = new Set(["read", "write", "exclusive"]);

function normalizeSegments(value) {
  return String(value || "").replace(/\\/g, "/").split("/").filter(Boolean).filter(segment => segment !== ".");
}

function normalizeSemanticParents(projectRoot, values = []) {
  const result = [];
  for (const raw of values || []) {
    const text = String(raw || "").trim();
    if (!text) continue;
    const match = text.match(/^(component|data|config|build|external|unknown)\s*[:/]\s*(.+)$/iu);
    const kind = match ? match[1].toLowerCase() : "component";
    const value = match ? match[2] : text;
    const normalized = normalizeClaim(projectRoot, {kind, mode:"write", value, semanticParents:[]});
    result.push(`${normalized.kind}:${normalized.value}`);
  }
  return [...new Set(result)].sort();
}

function normalizeClaim(projectRoot, input = {}) {
  const kind = CLAIM_KINDS.has(input.kind) ? input.kind : "unknown";
  const mode = CLAIM_MODES.has(input.mode) ? input.mode : "write";
  let value = String(input.value || input.resource || "").trim();
  if (kind === "file") {
    if (!value) return {kind: "unknown", mode, value: "project", confidence: "low", reason: "empty-file-claim"};
    const root = path.resolve(projectRoot);
    if (!path.isAbsolute(value)) {
      const segments = normalizeSegments(value);
      if (segments.length > 1 && segments[0].toLocaleLowerCase("en-US") === path.basename(root).toLocaleLowerCase("en-US")) value = segments.slice(1).join("/");
    }
    const absolute = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
    if (!(absolute === root || absolute.startsWith(`${root}${path.sep}`))) return {kind: "unknown", mode, value: "project", confidence: "low", reason: "outside-project"};
    value = path.relative(root, absolute).replace(/\\/g, "/") || ".";
  } else {
    const segments = normalizeSegments(value);
    if (!segments.length || segments.some(segment => segment === "..")) return {kind: "unknown", mode, value: "project", confidence: "low", reason: "uncanonicalizable"};
    value = segments.join("/").toLowerCase();
  }
  return {kind, mode, value, confidence: ["high", "medium", "low"].includes(input.confidence) ? input.confidence : "medium", semanticParents: normalizeSemanticParents(projectRoot, input.semanticParents)};
}

function isAncestor(left, right) {
  return left === right || right.startsWith(`${left}/`) || left === ".";
}

function claimsConflict(left, right) {
  if (left.mode === "read" && right.mode === "read") return false;
  const leftParents = new Set(left.semanticParents || []);
  if ((right.semanticParents || []).some(parent => leftParents.has(parent))) return true;
  if (left.kind === "unknown" || right.kind === "unknown") return left.value === "project" || right.value === "project" || isAncestor(left.value, right.value) || isAncestor(right.value, left.value);
  if (left.kind !== right.kind) {
    return (right.semanticParents || []).some(parent => leftParents.has(parent));
  }
  return isAncestor(left.value, right.value) || isAncestor(right.value, left.value);
}

function blockersFor(claims, leases, owner = {}) {
  const blockers = [];
  for (const lease of leases || []) {
    if (lease.releasedAt || lease.taskId === owner.taskId && lease.partId === owner.partId) continue;
    const areas = [];
    for (const desired of claims) for (const held of lease.claims || []) if (claimsConflict(desired, held)) areas.push({desired, held});
    if (areas.length) blockers.push({taskId: lease.taskId, runId: lease.runId, partId: lease.partId, leaseId: lease.leaseId, areas});
  }
  return blockers;
}

class WorkflowCoordinator {
  constructor({loadMap, saveMap, projectRoot, leaseTtlMs = 120000, clock = Date.now}) { this.loadMap = loadMap; this.saveMap = saveMap; this.projectRoot = projectRoot; this.leaseTtlMs = Math.max(1000, Number(leaseTtlMs) || 120000); this.clock = clock; this.queue = Promise.resolve(); }
  mutex(operation) { const next = this.queue.catch(() => {}).then(operation); this.queue = next; return next; }
  async map() { return await this.loadMap() || {schemaVersion: 2, revision: 0, coordinationGeneration: 0, leases: [], waiters: [], updatedAt: timestamp()}; }
  async acquire({taskId, runId, partId, claims, expectedMapRevision = null}) {
    return this.mutex(async () => {
      const current = await this.map();
      if (expectedMapRevision != null) assert(current.revision === expectedMapRevision, "Coordination map уже изменена.", "REVISION_CONFLICT");
      const cutoff = this.clock(), releasedAt = new Date(cutoff).toISOString();
      const expiredIds = new Set((current.leases || [])
        .filter(item => !item.releasedAt && Number.isFinite(Date.parse(item.expiresAt)) && Date.parse(item.expiresAt) <= cutoff)
        .map(item => item.leaseId));
      const liveLeases = (current.leases || []).map(item => expiredIds.has(item.leaseId)
        ? {...item, releasedAt, releaseReason: "lease-expired", successful: false}
        : item);
      const normalized = claims.map(claim => normalizeClaim(this.projectRoot, claim));
      const owned = liveLeases.find(item => !item.releasedAt && item.taskId === taskId && item.runId === runId && item.partId === partId);
      if (owned) return {acquired: true, replay: true, mapRevision: current.revision, lease: owned, blockers: [], claims: owned.claims};
      const blockers = blockersFor(normalized, liveLeases, {taskId, partId});
      const waiterKey = `${taskId}:${runId}:${partId}`;
      if (blockers.length) {
        const previous = (current.waiters || []).find(item => item.waiterKey === waiterKey);
        const waiter = {waiterKey, taskId, runId, partId, claims: normalized, blockers, waitingSince: previous?.waitingSince || timestamp(), updatedAt: timestamp()};
        const next = {...current, schemaVersion:2, revision:current.revision + 1, coordinationGeneration:Number(current.coordinationGeneration||0)+1, leases:liveLeases, waiters:[...(current.waiters||[]).filter(item=>item.waiterKey!==waiterKey),waiter],updatedAt:timestamp()};
        await this.saveMap(next);
        return {acquired: false, mapRevision: next.revision, blockers, claims: normalized, waitingSince:waiter.waitingSince, expiredLeases:[...expiredIds]};
      }
      const acquiredAt = new Date(this.clock()).toISOString();
      const lease = {leaseId: `lease-${crypto.randomUUID()}`, taskId, runId, partId, claims: normalized, ownerEpoch:Number(current.coordinationGeneration||0)+1, acquiredAt, renewedAt: acquiredAt, expiresAt:new Date(this.clock()+this.leaseTtlMs).toISOString(), releasedAt: null, releaseReason: null};
      const next = {...current, schemaVersion: 2, revision: current.revision + 1, coordinationGeneration:Number(current.coordinationGeneration||0)+1, leases: [...liveLeases, lease], waiters:(current.waiters||[]).filter(item=>item.waiterKey!==waiterKey), updatedAt: timestamp()};
      await this.saveMap(next);
      return {acquired: true, mapRevision: next.revision, lease, blockers: [], expiredLeases:[...expiredIds]};
    });
  }
  async renew(leaseId, owner = {}) {
    return this.mutex(async () => {
      const current=await this.map(),lease=(current.leases||[]).find(item=>item.leaseId===leaseId&&!item.releasedAt);
      assert(lease,"Active resource lease not found.","REVISION_CONFLICT");
      for(const key of ["taskId","runId","partId"])if(owner[key]!=null)assert(lease[key]===owner[key],`Resource lease ${key} binding is stale.`,"STALE_BINDING");
      assert(!Number.isFinite(Date.parse(lease.expiresAt)) || Date.parse(lease.expiresAt) > this.clock(), "Resource lease already expired.", "RECONCILE_REQUIRED");
      const renewedAt=new Date(this.clock()).toISOString(),expiresAt=new Date(this.clock()+this.leaseTtlMs).toISOString();
      const next={...current,revision:current.revision+1,coordinationGeneration:Number(current.coordinationGeneration||0)+1,leases:current.leases.map(item=>item.leaseId===leaseId?{...item,renewedAt,expiresAt}:item),updatedAt:timestamp()};
      await this.saveMap(next);return {renewed:true,mapRevision:next.revision,lease:next.leases.find(item=>item.leaseId===leaseId)};
    });
  }
  async expireLeases({at = this.clock()} = {}) {
    return this.mutex(async()=>{
      const current=await this.map(),cutoff=Number(at),expired=(current.leases||[]).filter(item=>!item.releasedAt&&Number.isFinite(Date.parse(item.expiresAt))&&Date.parse(item.expiresAt)<=cutoff);
      if(!expired.length)return {expired:[],mapRevision:current.revision};
      const ids=new Set(expired.map(item=>item.leaseId)),releasedAt=new Date(cutoff).toISOString();
      const next={...current,revision:current.revision+1,coordinationGeneration:Number(current.coordinationGeneration||0)+1,leases:current.leases.map(item=>ids.has(item.leaseId)?{...item,releasedAt,releaseReason:"lease-expired",successful:false}:item),updatedAt:timestamp()};
      await this.saveMap(next);return {expired:next.leases.filter(item=>ids.has(item.leaseId)),mapRevision:next.revision};
    });
  }
  async mutationOwners() {
    const current=await this.map(),active=(current.leases||[]).filter(item=>!item.releasedAt&&item.claims?.some(claim=>["write","exclusive"].includes(claim.mode)));
    for(let i=0;i<active.length;i+=1)for(let j=i+1;j<active.length;j+=1)assert(!active[i].claims.some(left=>active[j].claims.some(right=>claimsConflict(left,right))),"Conflicting mutating owners detected.","RECONCILE_REQUIRED");
    return active;
  }
  async expand({leaseId, taskId, runId, partId, claims}) {
    return this.mutex(async () => {
      const current = await this.map();
      const lease = (current.leases || []).find(item => item.leaseId === leaseId && !item.releasedAt);
      assert(lease && lease.taskId === taskId && lease.runId === runId && lease.partId === partId, "Active resource lease для расширения не найден.", "REVISION_CONFLICT");
      const normalized = claims.map(claim => normalizeClaim(this.projectRoot, claim));
      const blockers = blockersFor(normalized, current.leases, {taskId, partId});
      const waiterKey = `${taskId}:${runId}:${partId}`;
      if (blockers.length) {
        const previous = (current.waiters || []).find(item => item.waiterKey === waiterKey);
        const waitingSince = previous?.waitingSince || timestamp();
        const waiter = {waiterKey, taskId, runId, partId, claims: normalized, blockers, waitingSince, updatedAt: timestamp(), reason: "scope-expansion"};
        const next = {
          ...current,
          revision: current.revision + 1,
          coordinationGeneration: Number(current.coordinationGeneration || 0) + 1,
          leases: current.leases.map(item => item.leaseId === leaseId ? {...item, releasedAt: timestamp(), releaseReason: "scope-expansion-wait"} : item),
          waiters: [...(current.waiters || []).filter(item => item.waiterKey !== waiterKey), waiter],
          updatedAt: timestamp()
        };
        await this.saveMap(next);
        return {acquired: false, mapRevision: next.revision, blockers, claims: normalized, waitingSince, releasedPreviousLease: true};
      }
      const expandedLease = {...lease, claims: normalized, expandedAt: timestamp(), expansionCount: Number(lease.expansionCount || 0) + 1};
      const next = {
        ...current,
        revision: current.revision + 1,
        coordinationGeneration: Number(current.coordinationGeneration || 0) + 1,
        leases: current.leases.map(item => item.leaseId === leaseId ? expandedLease : item),
        waiters: (current.waiters || []).filter(item => item.waiterKey !== waiterKey),
        updatedAt: timestamp()
      };
      await this.saveMap(next);
      return {acquired: true, mapRevision: next.revision, lease: expandedLease, blockers: [], claims: normalized, expanded: true};
    });
  }
  async release(leaseId, {successful, reason = null} = {}) {
    return this.mutex(async () => {
      const current = await this.map();
      const lease = (current.leases || []).find(item => item.leaseId === leaseId);
      assert(lease, "Resource lease не найден.");
      assert(!lease.releasedAt, "Resource lease уже освобождён.");
      if (!successful) return {released: false, mapRevision: current.revision, retained: true};
      const next = {...current, revision: current.revision + 1, coordinationGeneration:Number(current.coordinationGeneration||0)+1, leases: current.leases.map(item => item.leaseId === leaseId ? {...item, releasedAt: timestamp(), releaseReason: reason || "part-clean"} : item), updatedAt: timestamp()};
      await this.saveMap(next);
      return {released: true, mapRevision: next.revision};
    });
  }
  async abandon(leaseId, {reason}) {
    return this.mutex(async () => {
      const current = await this.map();
      const lease = (current.leases || []).find(item => item.leaseId === leaseId);
      if (!lease || lease.releasedAt) return {released:false,mapRevision:current.revision};
      assert(["explicit-close","explicit-restart","explicit-reanalysis","manual-step-selection","plan-revision","named-verification","cancelled","lease-expired","lost","redispatch"].includes(reason), "Lease abandon требует точную lifecycle-причину.");
      const next={...current,revision:current.revision+1,coordinationGeneration:Number(current.coordinationGeneration||0)+1,leases:current.leases.map(item=>item.leaseId===leaseId?{...item,releasedAt:timestamp(),releaseReason:reason,successful:false}:item),updatedAt:timestamp()};
      await this.saveMap(next);
      return {released:true,mapRevision:next.revision};
    });
  }
  async cancelWaiter({taskId,runId=null,partId=null}) {
    return this.mutex(async()=>{
      const current=await this.map(),waiters=current.waiters||[],nextWaiters=waiters.filter(item=>!(item.taskId===taskId&&(!runId||item.runId===runId)&&(!partId||item.partId===partId)));
      if(nextWaiters.length===waiters.length)return {cancelled:false,mapRevision:current.revision};
      const next={...current,revision:current.revision+1,coordinationGeneration:Number(current.coordinationGeneration||0)+1,waiters:nextWaiters,updatedAt:timestamp()};
      await this.saveMap(next);return {cancelled:true,mapRevision:next.revision};
    });
  }
}

module.exports = {WorkflowCoordinator, normalizeClaim, normalizeSemanticParents, claimsConflict, blockersFor};
