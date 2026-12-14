"use strict";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

const EXCHANGE_POLICY_VERSION = "1";

const LIMITS = Object.freeze({
  archive: Object.freeze({warningBytes: 200 * MiB, hardBytes: 512 * MiB}),
  entries: Object.freeze({warning: 5_000, hard: 20_000}),
  path: Object.freeze({hardUtf8Bytes: 512, hardDepth: 16}),
  entry: Object.freeze({warningBytes: 20 * MiB, hardBytes: 256 * MiB}),
  cumulative: Object.freeze({warningBytes: 512 * MiB, hardBytes: 2 * GiB}),
  ratio: Object.freeze({warning: 50, hard: 200}),
  parser: Object.freeze({
    manifestBytes: 24 * MiB,
    snapshotManifestBytes: 24 * MiB,
    readmeBytes: 8 * MiB,
    overviewBytes: 8 * MiB,
    coreMarkdownBytes: 8 * MiB,
    coreMarkdownAggregateBytes: 32 * MiB,
    extraTextBytes: 20 * MiB
  }),
  attachments: Object.freeze({count: 12, entryBytes: 20 * MiB, cumulativeBytes: 60 * MiB}),
  previewRows: 200
});

function limitError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  return error;
}

function compressionRatio(uncompressedBytes, compressedBytes) {
  if (uncompressedBytes === 0) return 0;
  if (compressedBytes === 0) return Number.POSITIVE_INFINITY;
  return uncompressedBytes / compressedBytes;
}

function enforceDeclaredEntry({path, uncompressedBytes, compressedBytes}, limits = LIMITS) {
  if (!Number.isSafeInteger(uncompressedBytes) || uncompressedBytes < 0 || !Number.isSafeInteger(compressedBytes) || compressedBytes < 0) {
    throw limitError("invalid_entry_size", "ZIP entry contains an invalid declared size.", {path});
  }
  if (uncompressedBytes > limits.entry.hardBytes) {
    throw limitError("entry_too_large", "ZIP entry exceeds the hard uncompressed-size limit.", {path, uncompressedBytes, hardBytes: limits.entry.hardBytes});
  }
  const ratio = compressionRatio(uncompressedBytes, compressedBytes);
  if (ratio > limits.ratio.hard) {
    throw limitError("entry_ratio_exceeded", "ZIP entry exceeds the hard compression-ratio limit.", {path, ratio, hardRatio: limits.ratio.hard});
  }
  return {large: uncompressedBytes > limits.entry.warningBytes, highRatio: ratio > limits.ratio.warning, ratio};
}

module.exports = {MiB, GiB, EXCHANGE_POLICY_VERSION, LIMITS, compressionRatio, enforceDeclaredEntry, limitError};
