"use strict";

const {
  prepareProjectDocumentWrite,
  preparePlanPackageWrite,
  validateDispatchBoundary
} = require("./strict-json-documents");

function boundaryError(message) {
  const error = new Error(message);
  error.code = "PROJECT_BOUNDARY_CONFIGURATION_INVALID";
  return error;
}

class ProjectBoundaryService {
  #commitDocumentAdapter;
  #commitPlanPackageAdapter;
  #dispatchAdapter;

  constructor({commitDocument, commitPlanPackage, dispatch}) {
    if (typeof commitDocument !== "function") throw boundaryError("commitDocument adapter is required.");
    if (typeof commitPlanPackage !== "function") throw boundaryError("commitPlanPackage adapter is required.");
    if (typeof dispatch !== "function") throw boundaryError("dispatch adapter is required.");
    this.#commitDocumentAdapter = commitDocument;
    this.#commitPlanPackageAdapter = commitPlanPackage;
    this.#dispatchAdapter = dispatch;
  }

  async commitDocument(request, context = null) {
    if (request?.kind === "PLAN_MANIFEST") {
      throw boundaryError("PLAN_MANIFEST must be committed atomically through commitPlanPackage().");
    }
    const prepared = prepareProjectDocumentWrite(request);
    return this.#commitDocumentAdapter(prepared, context);
  }

  async commitPlanPackage(request, context = null) {
    const prepared = preparePlanPackageWrite(request);
    return this.#commitPlanPackageAdapter(prepared, context);
  }

  async dispatch(request, context = null) {
    const validated = validateDispatchBoundary(request);
    return this.#dispatchAdapter(validated, context);
  }
}

module.exports = {ProjectBoundaryService};
