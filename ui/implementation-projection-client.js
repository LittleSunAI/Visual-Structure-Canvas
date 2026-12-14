(function (root) {
  "use strict";

  const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
  const KINDS = ["capsules", "groups", "connections"];
  const MAXIMUM = {capsules: 2000, groups: 2000, connections: 20000};

  function invalid() { throw new TypeError("Invalid technical graph projection."); }
  function cancelled(signal) {
    if (!signal?.aborted) return;
    const error = new Error("Technical graph read was cancelled."); error.code = "CANCELLED"; throw error;
  }
  function revision(value) { return Number.isSafeInteger(value) && value >= 0; }
  function identity(value) { return typeof value === "string" && ID.test(value); }

  function checkPage(page, kind, expected, offset) {
    if (!page || page.spaceId !== "implementation" || page.kind !== kind ||
      !["absent", "ready"].includes(page.lifecycle) || !revision(page.semanticRevision) || !revision(page.layoutRevision) ||
      page.lifecycle === "ready" && !/^[a-f0-9]{64}$/u.test(page.implementationDigest) ||
      page.lifecycle === "absent" && page.implementationDigest !== null ||
      page.projectRevision !== null && !revision(page.projectRevision) ||
      !revision(page.total) || page.total > MAXIMUM[kind] || !Array.isArray(page.items) || page.items.length > 50 ||
      offset + page.items.length > page.total ||
      page.nextOffset !== (offset + page.items.length < page.total ? offset + page.items.length : null) ||
      page.nextOffset !== null && !page.items.length) invalid();
    if (expected && (page.semanticRevision !== expected.semanticRevision || page.layoutRevision !== expected.layoutRevision ||
      page.lifecycle !== expected.lifecycle || page.implementationDigest !== expected.implementationDigest)) {
      const error = new Error("Technical graph changed while reading."); error.code = "CONFLICT"; throw error;
    }
    if (page.lifecycle === "absent" && (page.total || page.items.length || page.nextOffset !== null)) invalid();
  }

  function checkGraph(graph) {
    const capsuleIds = new Set(), mechanismIds = new Set(), groupIds = new Set(), connectionIds = new Set(), connectionTuples = new Set();
    for (const item of graph.capsules) {
      if (!identity(item?.id) || capsuleIds.has(item.id) || typeof item.title !== "string" || !item.title ||
        [...item.title].length > 160 || item.title !== item.title.normalize("NFC") ||
        !identity(item.mechanismId) || !item.mechanismId.startsWith("imm_") || mechanismIds.has(item.mechanismId) ||
        !/^[a-f0-9]{64}$/u.test(item.documentSha256) || !Array.isArray(item.groupIds) ||
        new Set(item.groupIds).size !== item.groupIds.length || !Number.isFinite(item.position?.x) ||
        !Number.isFinite(item.position?.y)) invalid();
      capsuleIds.add(item.id); mechanismIds.add(item.mechanismId);
    }
    for (const item of graph.groups) {
      if (!identity(item?.id) || groupIds.has(item.id) || capsuleIds.has(item.id) ||
        typeof item.title !== "string" || !item.title ||
        !Number.isFinite(item.position?.x) || !Number.isFinite(item.position?.y) ||
        !Number.isFinite(item.size?.width) || item.size.width <= 0 ||
        !Number.isFinite(item.size?.height) || item.size.height <= 0 ||
        !Array.isArray(item.parentGroupIds) || new Set(item.parentGroupIds).size !== item.parentGroupIds.length) invalid();
      groupIds.add(item.id);
    }
    for (const item of graph.capsules) if (item.groupIds.some(id => !groupIds.has(id))) invalid();
    for (const item of graph.groups) if (item.parentGroupIds.some(id => !groupIds.has(id) || id === item.id)) invalid();
    const parentById = new Map(graph.groups.map(item => [item.id, item.parentGroupIds]));
    const visited = new Set(), active = new Set();
    const visit = id => {
      if (active.has(id)) invalid();
      if (visited.has(id)) return;
      active.add(id);
      for (const parent of parentById.get(id)) visit(parent);
      active.delete(id); visited.add(id);
    };
    for (const id of groupIds) visit(id);
    for (const item of graph.connections) {
      if (!identity(item?.id) || connectionIds.has(item.id) || !identity(item.from?.id) || !identity(item.to?.id) ||
        !(capsuleIds.has(item.from.id) && capsuleIds.has(item.to.id) || groupIds.has(item.from.id) && groupIds.has(item.to.id))) invalid();
      const tuple = `${item.from.id}\0${item.to.id}\0${item.label || ""}`;
      if (connectionTuples.has(tuple)) invalid();
      connectionIds.add(item.id); connectionTuples.add(tuple);
    }
    return graph;
  }

  async function loadImplementationProjection({api, projectId, signal} = {}) {
    if (typeof api?.getProjectionPage !== "function" || !identity(projectId)) throw new TypeError("Invalid technical graph reader.");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const graph = {spaceId: "implementation", lifecycle: "absent", semanticRevision: 0,
          layoutRevision: 0, implementationDigest: null, capsules: [], groups: [], connections: []};
        let expected = null;
        for (const kind of KINDS) {
          if (kind !== "capsules" && graph.lifecycle === "absent") break;
          let offset = 0;
          do {
            cancelled(signal);
            const response = await api.getProjectionPage({projectId, kind, offset, limit: 50,
              ...(expected ? {expectedSemanticRevision: expected.semanticRevision,
                expectedLayoutRevision: expected.layoutRevision} : {})});
            cancelled(signal);
            if (!response?.ok) {
              const error = new Error(response?.error?.message || "Technical graph read failed.");
              error.code = response?.error?.code || "INTERNAL";
              throw error;
            }
            const page = response.value;
            checkPage(page, kind, expected, offset);
            if (!expected) {
              expected = {lifecycle: page.lifecycle, semanticRevision: page.semanticRevision,
                layoutRevision: page.layoutRevision, implementationDigest: page.implementationDigest};
              Object.assign(graph, expected);
            }
            graph[kind].push(...page.items);
            offset = page.nextOffset;
          } while (offset !== null);
        }
        return checkGraph(graph);
      } catch (error) {
        if (error.code !== "CONFLICT" || attempt === 1) throw error;
      }
    }
  }

  function projectImplementationView(graph, {query = "", states = [], domainIds = [], markers = new Map(), revealCapsuleId = null} = {}) {
    checkGraph(graph);
    if (typeof query !== "string" || !Array.isArray(states) || !Array.isArray(domainIds) ||
      states.some(value => !["new", "old", "changed", "attention"].includes(value)) ||
      domainIds.some(value => !identity(value)) || !(markers instanceof Map) ||
      revealCapsuleId !== null && !identity(revealCapsuleId)) invalid();
    const needle = query.trim().toLocaleLowerCase();
    const stateSet = new Set(states), domainSet = new Set(domainIds);
    const parents = new Map(graph.groups.map(group => [group.id, group.parentGroupIds]));
    const ancestry = id => {
      const found = new Set(), pending = [id];
      while (pending.length) {
        const current = pending.pop();
        if (found.has(current)) continue;
        found.add(current);
        pending.push(...(parents.get(current) || []));
      }
      return found;
    };
    const visibleGroups = new Set();
    const capsules = graph.capsules.filter(capsule => {
      const domains = new Set(capsule.groupIds.flatMap(id => [...ancestry(id)]));
      const visible = capsule.id === revealCapsuleId ||
        (!stateSet.size || stateSet.has(markers.get(capsule.id))) &&
        (!domainSet.size || [...domainSet].some(id => domains.has(id)));
      if (visible) for (const id of domains) visibleGroups.add(id);
      return visible;
    }).map(capsule => {
      const searchMatched = Boolean(needle) && capsule.title.toLocaleLowerCase().includes(needle);
      return {...capsule, searchMatched, searchDimmed: Boolean(needle) && !searchMatched};
    });
    const visibleCapsules = new Set(capsules.map(capsule => capsule.id));
    const groups = graph.groups.filter(group => visibleGroups.has(group.id));
    const connections = graph.connections.filter(connection =>
      visibleCapsules.has(connection.from.id) && visibleCapsules.has(connection.to.id) ||
      visibleGroups.has(connection.from.id) && visibleGroups.has(connection.to.id));
    const matchCount = needle ? capsules.filter(capsule => !capsule.searchDimmed).length : 0;
    return {spaceId: "implementation", lifecycle: graph.lifecycle,
      semanticRevision: graph.semanticRevision, layoutRevision: graph.layoutRevision,
      capsules, groups, connections, matchCount};
  }

  const exported = {loadImplementationProjection, projectImplementationView};
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.ImplementationProjectionClient = exported;
})(typeof window === "undefined" ? null : window);
