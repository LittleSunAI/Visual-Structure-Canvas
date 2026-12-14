"use strict";

const path = require("node:path");
const {requireCapability} = require("./model-capability");

const registrations = new Map();
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
function key(projectId, projectRoot) {
  if (typeof projectId !== "string" || !PROJECT.test(projectId) ||
    typeof projectRoot !== "string" || !path.isAbsolute(projectRoot))
    throw new TypeError("MODEL_CAPABILITY");
  return `${projectId}\0${projectRoot}`;
}

// Only trusted main-process code may register a model transport. A project
// authorization decision remains required for each connected project.
function registerApprovedImplementationAdapter({projectId, projectRoot, adapter, capability, authorizeProject} = {}) {
  if (!adapter || typeof adapter.invoke !== "function" ||
    typeof adapter.describeCapability !== "function" || typeof authorizeProject !== "function")
    throw new TypeError("MODEL_CAPABILITY");
  const registrationKey = key(projectId, projectRoot);
  const checked = requireCapability(capability);
  const models = registrations.get(registrationKey) || new Map();
  models.set(`${checked.capability.providerId}\0${checked.capability.modelId}`,
    {adapter, capability: checked.capability, authorizeProject});
  registrations.set(registrationKey, models);
}

function approvedAdaptersFor(projectId, projectRoot) {
  let models;
  try { models = registrations.get(key(projectId, projectRoot)); }
  catch { return []; }
  if (!models) return [];
  return [...models.values()].filter(registration => {
    try { return registration.authorizeProject(projectId, projectRoot,
      registration.capability.modelId, registration.capability.providerId) === true; }
    catch { return false; }
  }).map(({adapter, capability}) => ({adapter, capability}));
}

function approvedAdapterFor(projectId, projectRoot) {
  return approvedAdaptersFor(projectId, projectRoot)?.[0] || null;
}

module.exports = {registerApprovedImplementationAdapter, approvedAdapterFor, approvedAdaptersFor};
