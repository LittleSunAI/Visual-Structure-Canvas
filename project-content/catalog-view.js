(function(root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("../ui/code-map-view-model") : root.CodeMapViewModel);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ContentCatalogView = api;
})(typeof globalThis === "undefined" ? this : globalThis, function(codeMap) {
  "use strict";
  const SETS = Object.freeze(["found", "selected", "plan"]), GROUPINGS = Object.freeze(["folders", "usage", "types"]);
  const VIEWS = Object.freeze(["table", "list", "small", "medium", "large"]);
  const CARDS = Object.freeze({small: Object.freeze({width: 152, height: 76}), medium: Object.freeze({width: 208, height: 124}), large: Object.freeze({width: 288, height: 204})});
  const normalized = value => String(value || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const unique = values => [...new Set(values.filter(value => typeof value === "string" && value))];
  function instructionIds(materialId, instructions, groups) {
    return instructions.filter(item => ["material", "fragment"].includes(item.scope?.kind) ? item.scope.materialId === materialId
      : item.scope?.kind === "group" && groups.some(group => group.id === item.scope.groupId && group.materialIds?.includes(materialId))).map(item => item.id);
  }
  function groupingPaths(material, grouping) {
    if (grouping === "types") return [String(material.type || "other")];
    if (grouping === "usage") return unique((material.usages || []).map(value => normalized(typeof value === "string" ? value : value.path || value.title))).length
      ? unique(material.usages.map(value => normalized(typeof value === "string" ? value : value.path || value.title))) : ["Без назначения"];
    const sourcePath = normalized(material.source?.relativePath || material.source?.path || material.path);
    // Reuse the code-map path grammar, with no writes to the code graph/layout.
    return [codeMap.folderPathIds(sourcePath).at(-1)?.slice("folder:".length) || ""];
  }
  function project({materials, task, instructions = [], set = "found", grouping = "folders", path = "", query = "", types = []}) {
    if (!SETS.includes(set) || !GROUPINGS.includes(grouping) || !Array.isArray(materials) || !task) throw new TypeError("Invalid content projection.");
    const selected = new Set(task.selectedMaterialIds || []), prefix = normalized(path), search = String(query).trim().toLocaleLowerCase("ru-RU");
    const groups = task.groups || [], folders = new Map(), items = new Map();
    for (const material of materials) {
      const plan = instructionIds(material.materialId, instructions, groups);
      if (set === "selected" && !selected.has(material.materialId) || set === "plan" && !plan.length || types.length && !types.includes(material.type)) continue;
      if (search && ![material.title, material.path, material.source?.relativePath, material.preview].some(value => String(value || "").toLocaleLowerCase("ru-RU").includes(search))) continue;
      for (const groupPath of groupingPaths(material, grouping)) {
        if (prefix && groupPath !== prefix && !groupPath.startsWith(prefix + "/")) continue;
        const remaining = prefix ? groupPath.slice(prefix.length).replace(/^\//, "") : groupPath;
        if (remaining) {
          const segment = remaining.split("/")[0], childPath = prefix ? `${prefix}/${segment}` : segment;
          if (!folders.has(childPath)) folders.set(childPath, {id: `folder:${childPath}`, kind: "folder", title: segment, path: childPath, materialIds: new Set()});
          folders.get(childPath).materialIds.add(material.materialId);
        } else items.set(material.materialId, {id: material.materialId, kind: "material", material, title: material.title || material.materialId, selected: selected.has(material.materialId), instructionIds: plan});
      }
    }
    const compare = (a, b) => a.title.localeCompare(b.title, "ru") || a.id.localeCompare(b.id);
    return [...folders.values()].map(folder => ({...folder, materialIds: [...folder.materialIds], count: folder.materialIds.size})).sort(compare).concat([...items.values()].sort(compare));
  }
  function select(current, ids, {additive = false, toggle = false} = {}) {
    const selected = new Set(additive || toggle ? current : []);
    for (const id of unique(ids)) {if (toggle && selected.has(id)) selected.delete(id); else selected.add(id);}
    return [...selected];
  }
  function intersect(rect, cards) {
    const x1 = Math.min(rect.x1, rect.x2), x2 = Math.max(rect.x1, rect.x2), y1 = Math.min(rect.y1, rect.y2), y2 = Math.max(rect.y1, rect.y2);
    return unique(cards.filter(card => card.x < x2 && card.x + card.width > x1 && card.y < y2 && card.y + card.height > y1).map(card => card.materialId));
  }
  function selectGroup(current, ids) {
    const members = unique(ids), selected = new Set(current);
    if (!members.length) return [...selected];
    const remove = members.every(id => selected.has(id));
    for (const id of members) {if (remove) selected.delete(id); else selected.add(id);}
    return [...selected];
  }
  function normalizeLayout(value, defaults) {
    const saved = value && typeof value === "object" && !Array.isArray(value) ? value : {}, result = {...defaults, ...saved};
    const number = (value, fallback) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
    if (!SETS.includes(result.set)) result.set = defaults.set;
    if (!GROUPINGS.includes(result.grouping)) result.grouping = defaults.grouping;
    if (!VIEWS.includes(result.view)) result.view = defaults.view;
    result.query = typeof result.query === "string" ? result.query : "";
    result.selectedIds = unique(Array.isArray(result.selectedIds) ? result.selectedIds : []);
    result.filterTypes = unique(Array.isArray(result.filterTypes) ? result.filterTypes : []);
    result.viewport = {x: number(saved.viewport?.x, 0), y: number(saved.viewport?.y, 0), zoom: Math.max(.05, Math.min(1.7, number(saved.viewport?.zoom, 1)))};
    const ids = new Set();
    result.groups = (Array.isArray(saved.groups) ? saved.groups : defaults.groups).filter(group => {
      if (!group || typeof group.id !== "string" || !group.id || ids.has(group.id)) return false; ids.add(group.id); return true;
    }).map(group => ({...group, path: normalized(group.path), grouping: GROUPINGS.includes(group.grouping) ? group.grouping : result.grouping,
      x: number(group.x, 24), y: number(group.y, 68), width: Math.max(340, Math.min(6000, number(group.width, defaults.groups[0].width))),
      height: Math.max(180, Math.min(6000, number(group.height, defaults.groups[0].height))), scrollTop: Math.max(0, number(group.scrollTop, 0))}));
    if (!ids.has("main")) result.groups.unshift({...defaults.groups[0], grouping: result.grouping});
    return result;
  }
  return {SETS, GROUPINGS, VIEWS, CARDS, project, select, selectGroup, intersect, normalizeLayout};
});
