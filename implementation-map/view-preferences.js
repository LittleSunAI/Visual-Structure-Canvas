"use strict";

const {validateViewPatch} = require("./ipc-contract");

const DEFAULTS = Object.freeze({
  revision: 0,
  activeIdeaSpace: "ideas",
  visibleLeftTab: "elements",
  lastToolTab: "elements",
  rightTab: {ideas: "details", implementation: "details"},
  implementationSearch: {query: "", states: [], domainIds: []},
  accordions: {
    leftImplementation: {update: true, search: false, layout: false, advanced: false},
    rightDetails: {overview: true, structure: false, evidence: false},
    rightSearchExpandedDomainIds: [],
    rightUpdate: {progress: false, summary: true, created: false, updated: false, removed: false, unchanged: false, attention: false},
    rightUpdateTouched: []
  },
  selectedCapsule: {ideas: null, implementation: null}
});

function defaults() { return structuredClone(DEFAULTS); }
function invalid() { const error = new TypeError("Invalid implementation view preferences."); error.code = "INVALID_REQUEST"; throw error; }
function exact(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) invalid();
}

function validate(preferences) {
  exact(preferences, Object.keys(DEFAULTS));
  if (!Number.isSafeInteger(preferences.revision) || preferences.revision < 0) invalid();
  exact(preferences.rightTab, ["ideas", "implementation"]);
  exact(preferences.implementationSearch, ["query", "states", "domainIds"]);
  exact(preferences.accordions, ["leftImplementation", "rightDetails", "rightSearchExpandedDomainIds", "rightUpdate", "rightUpdateTouched"]);
  exact(preferences.accordions.leftImplementation, Object.keys(DEFAULTS.accordions.leftImplementation));
  exact(preferences.accordions.rightDetails, Object.keys(DEFAULTS.accordions.rightDetails));
  exact(preferences.accordions.rightUpdate, Object.keys(DEFAULTS.accordions.rightUpdate));
  exact(preferences.selectedCapsule, ["ideas", "implementation"]);
  validateViewPatch({
    activeIdeaSpace: preferences.activeIdeaSpace,
    visibleLeftTab: preferences.visibleLeftTab,
    lastToolTab: preferences.lastToolTab,
    rightTab: preferences.rightTab,
    implementationSearch: preferences.implementationSearch,
    accordions: preferences.accordions,
    selectedCapsule: preferences.selectedCapsule
  });
  const tool = preferences.activeIdeaSpace === "ideas" ? "elements" : "implementation";
  if (preferences.lastToolTab !== tool || preferences.visibleLeftTab !== "codex" && preferences.visibleLeftTab !== tool) invalid();
  return preferences;
}

function applyViewPatch(current, patch, expectedRevision) {
  validate(current);
  validateViewPatch(patch);
  if (patch.viewport !== undefined) invalid(); // The viewport belongs to the Canvas index.
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== current.revision) {
    const error = new Error("View preferences changed."); error.code = "CONFLICT"; error.current = structuredClone(current); throw error;
  }
  const next = structuredClone(current);
  const explicitSpace = Object.hasOwn(patch, "activeIdeaSpace");
  const explicitTab = Object.hasOwn(patch, "visibleLeftTab");
  if (explicitSpace) next.activeIdeaSpace = patch.activeIdeaSpace;
  if (explicitTab && patch.visibleLeftTab !== "codex") {
    const tabSpace = patch.visibleLeftTab === "elements" ? "ideas" : "implementation";
    if (explicitSpace && patch.activeIdeaSpace !== tabSpace) invalid();
    next.activeIdeaSpace = tabSpace;
  }
  const tool = next.activeIdeaSpace === "ideas" ? "elements" : "implementation";
  next.lastToolTab = tool;
  if (patch.lastToolTab !== undefined && patch.lastToolTab !== tool) invalid();
  if (explicitTab) next.visibleLeftTab = patch.visibleLeftTab;
  else if (explicitSpace && next.visibleLeftTab !== "codex") next.visibleLeftTab = tool;
  for (const name of ["rightTab", "implementationSearch", "selectedCapsule"]) if (patch[name]) Object.assign(next[name], patch[name]);
  if (patch.accordions) for (const [name, value] of Object.entries(patch.accordions)) {
    if (Array.isArray(value)) next.accordions[name] = [...value];
    else Object.assign(next.accordions[name], value);
  }
  next.revision += 1;
  return validate(next);
}

module.exports = {defaults, validateViewPreferences: validate, applyViewPatch};
