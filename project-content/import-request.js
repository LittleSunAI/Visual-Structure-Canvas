"use strict";
const path = require("node:path");
const {invariant} = require("../multi-project/errors");
const {clone} = require("./contracts");

// An explicit user import authorizes reading these files only; it does not
// grant a model arbitrary filesystem access, execute them or move originals.
function importRequest(payload) {
  invariant(payload && Array.isArray(payload.files) && payload.files.length > 0 && payload.files.length <= 100, "CONTENT_IMPORT_REQUEST_INVALID", "Choose between 1 and 100 local materials per import.");
  invariant(Object.keys(payload).every(key => key === "files"), "CONTENT_IMPORT_REQUEST_INVALID", "Import accepts local files only, not an unverified URL or execution profile.");
  const files = payload.files.map(file => {
    invariant(file && Object.keys(file).every(key => ["sourcePath", "type", "title", "usage"].includes(key)) && path.isAbsolute(file.sourcePath || "") && !file.sourcePath.includes("\0") && ["text", "image", "audio", "video"].includes(file.type), "CONTENT_IMPORT_REQUEST_INVALID", "A local material needs its absolute file address and selected content type.");
    for (const key of ["title", "usage"]) invariant(file[key] === undefined || typeof file[key] === "string" && file[key].length <= 2048, "CONTENT_IMPORT_REQUEST_INVALID", "Material title/usage must be bounded text.");
    return clone({...file, sourcePath: path.resolve(file.sourcePath)});
  });
  return {files};
}
module.exports = {importRequest};
