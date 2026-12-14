"use strict";

const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");
const {TextDecoder} = require("util");
const {Readable} = require("node:stream");
const yauzl = require("yauzl");
const yazl = require("yazl");
const {ArchivePathRegistry, GenericArchivePathRegistry, safeDestination} = require("./archive-path-policy");
const {LIMITS, compressionRatio, enforceDeclaredEntry, limitError} = require("./limits");
const {compareCanonicalPaths} = require("./package-format");

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const FIXED_MTIME = new Date("2020-01-01T00:00:00.000Z");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    table[index] = value >>> 0;
  }
  return table;
})();

function zipError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  return error;
}

function crc32Update(state, buffer) {
  let value = state >>> 0;
  for (const byte of buffer) value = (value >>> 8) ^ CRC_TABLE[(value ^ byte) & 0xff];
  return value >>> 0;
}

function parseExtraFields(buffer, label) {
  const fields = [];
  let offset = 0;
  while (offset < buffer.length) {
    if (offset + 4 > buffer.length) throw zipError("zip_extra_field_truncated", label + " extra field header is truncated.");
    const id = buffer.readUInt16LE(offset);
    const length = buffer.readUInt16LE(offset + 2);
    offset += 4;
    if (offset + length > buffer.length) throw zipError("zip_extra_field_truncated", label + " extra field payload is truncated.");
    fields.push({id, data: buffer.subarray(offset, offset + length)});
    offset += length;
  }
  return fields;
}

async function readExactly(handle, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const {bytesRead} = await handle.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw zipError("zip_truncated", "ZIP structure is truncated.");
    offset += bytesRead;
  }
  return buffer;
}

function decodeUtf8Name(raw, flags) {
  if ((flags & 0x0800) === 0) {
    if ([...raw].some(byte => byte > 0x7f)) throw zipError("zip_filename_encoding", "Non-ASCII ZIP entry name is missing the UTF-8 flag.");
    return raw.toString("ascii");
  }
  try { return new TextDecoder("utf-8", {fatal: true}).decode(raw); }
  catch (_) { throw zipError("zip_filename_encoding", "ZIP entry name is not valid UTF-8."); }
}

async function parseCentralDirectory(handle, fileSize, limits = LIMITS) {
  if (fileSize > limits.archive.hardBytes) throw limitError("archive_too_large", "ZIP exceeds the hard compressed-size limit.", {fileSize, hardBytes: limits.archive.hardBytes});
  if (fileSize < 22) throw zipError("zip_eocd_missing", "ZIP end-of-central-directory record is missing.");
  const tailLength = Math.min(fileSize, 65_557);
  const tail = await readExactly(handle, tailLength, fileSize - tailLength);
  let relativeEocd = -1;
  for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
    if (tail.readUInt32LE(offset) !== EOCD_SIGNATURE) continue;
    const commentLength = tail.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength === tail.length) { relativeEocd = offset; break; }
  }
  if (relativeEocd < 0) throw zipError("zip_eocd_missing", "ZIP end-of-central-directory record is missing or ambiguous.");
  if (tail.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])) || tail.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07]))) throw zipError("zip64_unsupported", "ZIP64 is not supported by exchange profile v1.");
  const eocd = tail.subarray(relativeEocd, relativeEocd + 22);
  const disk = eocd.readUInt16LE(4);
  const centralDisk = eocd.readUInt16LE(6);
  const entriesOnDisk = eocd.readUInt16LE(8);
  const entryCount = eocd.readUInt16LE(10);
  const centralSize = eocd.readUInt32LE(12);
  const centralOffset = eocd.readUInt32LE(16);
  if (disk !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount) throw zipError("zip_multidisk_unsupported", "Multi-disk ZIP archives are not supported.");
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw zipError("zip64_unsupported", "ZIP64 is not supported by exchange profile v1.");
  if (entryCount > limits.entries.hard) throw limitError("archive_entry_count", "ZIP exceeds the hard entry-count limit.", {entryCount, hardCount: limits.entries.hard});
  const eocdOffset = fileSize - tailLength + relativeEocd;
  if (centralOffset + centralSize !== eocdOffset) throw zipError("zip_central_bounds", "ZIP central directory bounds are inconsistent.");
  const central = await readExactly(handle, centralSize, centralOffset);
  const entries = [];
  let offset = 0;
  while (offset < central.length) {
    if (offset + 46 > central.length || central.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw zipError("zip_central_invalid", "ZIP central directory entry is invalid.");
    const flags = central.readUInt16LE(offset + 8);
    const method = central.readUInt16LE(offset + 10);
    const crc32 = central.readUInt32LE(offset + 16);
    const compressedSize = central.readUInt32LE(offset + 20);
    const uncompressedSize = central.readUInt32LE(offset + 24);
    const nameLength = central.readUInt16LE(offset + 28);
    const extraLength = central.readUInt16LE(offset + 30);
    const commentLength = central.readUInt16LE(offset + 32);
    const diskStart = central.readUInt16LE(offset + 34);
    const externalAttributes = central.readUInt32LE(offset + 38);
    const localOffset = central.readUInt32LE(offset + 42);
    const totalLength = 46 + nameLength + extraLength + commentLength;
    if (offset + totalLength > central.length) throw zipError("zip_central_truncated", "ZIP central directory entry is truncated.");
    if (diskStart !== 0) throw zipError("zip_multidisk_unsupported", "Multi-disk ZIP archives are not supported.");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw zipError("zip64_unsupported", "ZIP64 is not supported by exchange profile v1.");
    const rawName = central.subarray(offset + 46, offset + 46 + nameLength);
    const rawExtra = central.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
    const extraFields = parseExtraFields(rawExtra, "Central");
    if (extraFields.some(field => field.id === 0x0001)) throw zipError("zip64_unsupported", "ZIP64 is not supported by exchange profile v1.");
    if (flags & 0x0001 || flags & 0x0040) throw zipError("zip_encrypted", "Encrypted ZIP entries are not supported.");
    if (![0, 8].includes(method)) throw zipError("zip_compression_unsupported", "ZIP entry compression method is not supported.", {method});
    const name = decodeUtf8Name(rawName, flags);
    enforceDeclaredEntry({path: name, uncompressedBytes: uncompressedSize, compressedBytes: compressedSize}, limits);
    entries.push({flags, method, crc32, compressedSize, uncompressedSize, externalAttributes, localOffset, rawName, name, extraFields});
    offset += totalLength;
  }
  if (offset !== central.length || entries.length !== entryCount) throw zipError("zip_central_count", "ZIP central directory count is inconsistent.");
  return {entries, entryCount, centralOffset, centralSize, warning: fileSize > limits.archive.warningBytes || entryCount > limits.entries.warning};
}

function validateEntryType(entry, pathEntry) {
  const unixMode = (entry.externalAttributes >>> 16) & 0xffff;
  const unixType = unixMode & 0xf000;
  const dosDirectory = Boolean(entry.externalAttributes & 0x10);
  if (pathEntry.isDirectory) {
    if (entry.uncompressedSize !== 0 || (unixType && unixType !== 0x4000) || (!dosDirectory && unixType !== 0x4000)) throw zipError("zip_entry_type", "ZIP directory metadata is inconsistent.");
    return;
  }
  if (dosDirectory || (unixType && unixType !== 0x8000)) throw zipError("zip_special_entry", "ZIP symlink or special filesystem entry is not supported.");
}

async function validateLocalHeader(handle, entry) {
  const fixed = await readExactly(handle, 30, entry.localOffset);
  if (fixed.readUInt32LE(0) !== LOCAL_SIGNATURE) throw zipError("zip_local_header", "ZIP local header signature is invalid.");
  const flags = fixed.readUInt16LE(6);
  const method = fixed.readUInt16LE(8);
  const crc32 = fixed.readUInt32LE(14);
  const compressedSize = fixed.readUInt32LE(18);
  const uncompressedSize = fixed.readUInt32LE(22);
  const nameLength = fixed.readUInt16LE(26);
  const extraLength = fixed.readUInt16LE(28);
  const variable = await readExactly(handle, nameLength + extraLength, entry.localOffset + 30);
  const rawName = variable.subarray(0, nameLength);
  const extraFields = parseExtraFields(variable.subarray(nameLength), "Local");
  if (extraFields.some(field => field.id === 0x0001)) throw zipError("zip64_unsupported", "ZIP64 is not supported by exchange profile v1.");
  if (flags !== entry.flags || method !== entry.method || !rawName.equals(entry.rawName)) throw zipError("zip_header_mismatch", "ZIP local and central headers disagree.");
  const usesDescriptor = Boolean(flags & 0x0008);
  if (!usesDescriptor && (crc32 !== entry.crc32 || compressedSize !== entry.compressedSize || uncompressedSize !== entry.uncompressedSize)) throw zipError("zip_header_mismatch", "ZIP local and central sizes or CRC disagree.");
  if (usesDescriptor && !([0, entry.crc32].includes(crc32) && [0, entry.compressedSize].includes(compressedSize) && [0, entry.uncompressedSize].includes(uncompressedSize))) throw zipError("zip_header_mismatch", "ZIP data-descriptor local metadata is inconsistent.");
  return {fileDataStart: entry.localOffset + 30 + nameLength + extraLength, usesDescriptor};
}

async function validateDescriptor(handle, entry, fileDataStart) {
  let buffer = await readExactly(handle, 16, fileDataStart + entry.compressedSize);
  let offset = 0;
  if (buffer.readUInt32LE(0) === DATA_DESCRIPTOR_SIGNATURE) offset = 4;
  const crc32 = buffer.readUInt32LE(offset);
  const compressedSize = buffer.readUInt32LE(offset + 4);
  const uncompressedSize = buffer.readUInt32LE(offset + 8);
  if (crc32 !== entry.crc32 || compressedSize !== entry.compressedSize || uncompressedSize !== entry.uncompressedSize) throw zipError("zip_descriptor_mismatch", "ZIP data descriptor disagrees with the central directory.");
}

function openZipFromHandle(handle, size) {
  // fromFd takes ownership when zipfile.close() is called, even with
  // autoClose:false. Borrow the existing handle through a non-owning reader
  // instead: inspectArchive alone closes it after all ZIP streams finish.
  const reader = new yauzl.RandomAccessReader();
  reader.read = (buffer, offset, length, position, callback) => {
    handle.read(buffer, offset, length, position).then(
      result => callback(null, result.bytesRead, result.buffer), callback);
  };
  reader._readStreamForRange = (start, end) => Readable.from((async function* () {
    for (let position = start; position < end;) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, end - position));
      const {bytesRead} = await handle.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break; // yauzl reports an unexpected EOF via its byte counter.
      position += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  })(), {objectMode: false});
  return new Promise((resolve, reject) => {
    yauzl.fromRandomAccessReader(reader, size, {autoClose: false, lazyEntries: true, decodeStrings: true, validateEntrySizes: true, strictFileNames: false}, (error, zipfile) => error ? reject(error) : resolve(zipfile));
  });
}

function openEntryStream(zipfile, entry) {
  return new Promise((resolve, reject) => zipfile.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream)));
}

async function inspectArchive({archivePath, materializeRoot = null, shouldMaterialize = () => true, signal = null, limits = LIMITS, pathProfile = "package"} = {}) {
  const archive = path.resolve(archivePath);
  const stat = await fs.lstat(archive);
  if (!stat.isFile() || stat.isSymbolicLink()) throw zipError("zip_source_type", "Selected ZIP must be a regular file.");
  const handle = await fs.open(archive, "r");
  let zipfile = null;
  try {
    const central = await parseCentralDirectory(handle, stat.size, limits);
    if (!["package","generic"].includes(pathProfile)) throw zipError("zip_path_profile", "Unknown ZIP path profile.");
    const registry = pathProfile === "generic" ? new GenericArchivePathRegistry(limits) : new ArchivePathRegistry(limits);
    const registered = central.entries.map(entry => {
      const pathEntry = registry.add(entry.name);
      validateEntryType(entry, pathEntry);
      return pathEntry;
    });
    zipfile = await openZipFromHandle(handle, stat.size);
    const results = [];
    let cumulativeActual = 0;
    let cumulativeCompressed = 0;
    let index = 0;
    for await (const yauzlEntry of zipfile.eachEntry()) {
      if (signal?.aborted) throw zipError("operation_cancelled", "ZIP inspection was cancelled.");
      const entry = central.entries[index];
      const pathEntry = registered[index];
      if (!entry || yauzlEntry.relativeOffsetOfLocalHeader !== entry.localOffset || yauzlEntry.crc32 !== entry.crc32 || yauzlEntry.compressedSize !== entry.compressedSize || yauzlEntry.uncompressedSize !== entry.uncompressedSize) throw zipError("zip_central_mismatch", "ZIP parser view disagrees with the verified central directory.");
      const local = await validateLocalHeader(handle, entry);
      if (local.usesDescriptor) await validateDescriptor(handle, entry, local.fileDataStart);
      const entryLimits=enforceDeclaredEntry({path:pathEntry.canonical,uncompressedBytes:entry.uncompressedSize,compressedBytes:entry.compressedSize},limits);
      const result = {path: pathEntry.canonical, directory: pathEntry.isDirectory, compressed_bytes: entry.compressedSize, uncompressed_bytes: entry.uncompressedSize, sha256: null, crc32: entry.crc32,warnings:{large_entry:entryLimits.large,high_ratio:entryLimits.highRatio}};
      if (!pathEntry.isDirectory) {
        const stream = await openEntryStream(zipfile, yauzlEntry);
        const hash = crypto.createHash("sha256");
        let crc = 0xffffffff;
        let actual = 0;
        let output = null;
        let outputPath = null;
        if (materializeRoot && shouldMaterialize(pathEntry.canonical,{compressed_bytes:entry.compressedSize,uncompressed_bytes:entry.uncompressedSize,directory:false})) {
          outputPath = safeDestination(materializeRoot, pathEntry.canonical);
          await fs.mkdir(path.dirname(outputPath), {recursive: true});
          output = await fs.open(outputPath, "wx");
        }
        try {
          for await (const chunk of stream) {
            if (signal?.aborted) throw zipError("operation_cancelled", "ZIP inspection was cancelled.");
            actual += chunk.length;
            cumulativeActual += chunk.length;
            if (actual > entry.uncompressedSize || actual > limits.entry.hardBytes) throw limitError("entry_actual_size", "ZIP entry exceeded its verified uncompressed size.", {path: pathEntry.canonical});
            if (cumulativeActual > limits.cumulative.hardBytes) throw limitError("archive_actual_size", "ZIP exceeded the hard cumulative uncompressed-size limit.");
            crc = crc32Update(crc, chunk);
            hash.update(chunk);
            if (output) await output.write(chunk);
          }
        } finally {
          if (output) await output.close();
        }
        crc = (~crc) >>> 0;
        if (actual !== entry.uncompressedSize) throw zipError("zip_actual_size", "ZIP entry actual size differs from the central directory.", {path: pathEntry.canonical});
        if (crc !== entry.crc32) throw zipError("zip_crc_mismatch", "ZIP entry CRC validation failed.", {path: pathEntry.canonical});
        result.sha256 = hash.digest("hex");
        result.materialized_path = outputPath;
      }
      cumulativeCompressed += entry.compressedSize;
      results.push(result);
      index += 1;
    }
    if (index !== central.entryCount) throw zipError("zip_entry_count", "ZIP parser did not read the declared number of entries.");
    const aggregateRatio = compressionRatio(cumulativeActual, cumulativeCompressed);
    if (aggregateRatio > limits.ratio.hard) throw limitError("archive_ratio_exceeded", "ZIP exceeds the hard aggregate compression-ratio limit.", {ratio: aggregateRatio});
    const largestEntries=results.filter(item=>!item.directory).sort((left,right)=>right.uncompressed_bytes-left.uncompressed_bytes||left.path.localeCompare(right.path)).slice(0,20).map(({path,uncompressed_bytes,compressed_bytes,warnings})=>({path,uncompressed_bytes,compressed_bytes,warnings}));
    return {
      archive_bytes: stat.size,
      entry_count: results.length,
      total_uncompressed_bytes: cumulativeActual,
      aggregate_ratio: aggregateRatio,
      warnings: {
        archive_size: stat.size > limits.archive.warningBytes,
        entry_count: results.length > limits.entries.warning,
        cumulative_size: cumulativeActual > limits.cumulative.warningBytes,
        aggregate_ratio: aggregateRatio > limits.ratio.warning
      },
      largest_entries:largestEntries,
      entries: results
    };
  } catch (error) {
    if (materializeRoot) await fs.rm(materializeRoot, {recursive: true, force: true}).catch(() => {});
    throw error;
  } finally {
    try {
      if (zipfile) await new Promise((resolve, reject) => {
        zipfile.once("close", resolve);
        zipfile.once("error", reject);
        zipfile.close();
      });
    } finally { await handle.close(); }
  }
}

function normalizeWriteEntries(entries) {
  const registry = new ArchivePathRegistry();
  return [...entries].map(entry => {
    const pathEntry = registry.add(entry.path);
    if (pathEntry.isDirectory) return {...entry, path: pathEntry.canonical, directory: true, size: 0};
    if (Buffer.isBuffer(entry.bytes)) return {...entry, path: pathEntry.canonical, size: entry.bytes.length};
    if (entry.filePath && Number.isSafeInteger(entry.size) && entry.size >= 0) return {...entry, path: pathEntry.canonical};
    throw zipError("zip_write_entry", "ZIP write entry must provide bytes or a file path with a verified size.");
  }).sort((left, right) => compareCanonicalPaths(left.path, right.path));
}

async function writeArchiveFile({outputPath, entries, signal = null, limits = LIMITS} = {}) {
  const normalized = normalizeWriteEntries(entries);
  if (normalized.length > limits.entries.hard) throw limitError("archive_entry_count", "ZIP plan exceeds the hard entry-count limit.");
  let cumulative = 0;
  for (const entry of normalized) {
    cumulative += entry.size || 0;
    enforceDeclaredEntry({path: entry.path, uncompressedBytes: entry.size || 0, compressedBytes: entry.size || 0}, limits);
  }
  if (cumulative > limits.cumulative.hardBytes) throw limitError("archive_actual_size", "ZIP plan exceeds the hard cumulative uncompressed-size limit.");
  const target = path.resolve(outputPath);
  await fs.mkdir(path.dirname(target), {recursive: true});
  const outputFd=fsSync.openSync(target,"wx");
  const zip = new yazl.ZipFile();
  const sourceIdentities=new Map();
  const output = fsSync.createWriteStream(null,{fd:outputFd,autoClose:true});
  const outputClosed = new Promise(resolve => output.once("close", resolve));
  const finished = new Promise((resolve, reject) => {
    output.once("close", resolve);
    output.on("error", reject);
    zip.outputStream.on("error", reject);
  });
  zip.outputStream.pipe(output);
  try {
    for (const entry of normalized) {
      if (signal?.aborted) throw zipError("operation_cancelled", "ZIP writing was cancelled.");
      const options = {mtime: FIXED_MTIME, mode: entry.directory ? 0o40755 : 0o100644, compress: false, forceZip64Format: false};
      if (entry.directory) zip.addEmptyDirectory(entry.path + "/", {mtime: FIXED_MTIME, mode: 0o40755});
      else if (entry.bytes) zip.addBuffer(entry.bytes, entry.path, options);
      else {
        const source = path.resolve(entry.filePath);
        const before = await fs.lstat(source);
        if (!before.isFile() || before.isSymbolicLink() || before.size !== entry.size) throw zipError("zip_source_changed", "ZIP source file changed before streaming.");
        if(entry.sha256&&await hashFile(source)!==entry.sha256)throw zipError("zip_source_changed","ZIP source hash changed before streaming.");
        sourceIdentities.set(source,{size:before.size,mtimeMs:before.mtimeMs,ino:String(before.ino),dev:String(before.dev),sha256:entry.sha256||null});
        zip.addReadStreamLazy(entry.path, {...options, size: entry.size}, callback => {
          if (signal?.aborted) return callback(zipError("operation_cancelled", "ZIP writing was cancelled."));
          const sourceStream=fsSync.createReadStream(source),abort=()=>sourceStream.destroy(zipError("operation_cancelled", "ZIP writing was cancelled."));
          sourceStream.on("error",error=>{if(!zip.outputStream.destroyed)zip.outputStream.destroy(error);});
          signal?.addEventListener?.("abort",abort,{once:true});
          sourceStream.once("close",()=>signal?.removeEventListener?.("abort",abort));
          callback(null, sourceStream);
        });
      }
    }
    zip.end({forceZip64Format: false});
    await finished;
    for (const entry of normalized.filter(item => item.filePath)) {
      const source=path.resolve(entry.filePath),after = await fs.lstat(source),before=sourceIdentities.get(source);
      if (!after.isFile() || after.isSymbolicLink() || after.size !== entry.size||after.mtimeMs!==before.mtimeMs||String(after.ino)!==before.ino||String(after.dev)!==before.dev||(before.sha256&&await hashFile(source)!==before.sha256)) throw zipError("zip_source_changed", "ZIP source file changed while streaming.");
    }
    const stat = await fs.lstat(target);
    if (stat.size > limits.archive.hardBytes) throw limitError("archive_too_large", "Generated ZIP exceeds the hard compressed-size limit.");
    const verification = await inspectArchive({archivePath: target, signal, limits});
    return {path: target, byte_length: stat.size, sha256: await hashFile(target), verification};
  } catch (error) {
    zip.outputStream.destroy();
    output.destroy();
    await outputClosed;
    await fs.rm(target, {force: true}).catch(() => {});
    if(signal?.aborted&&error?.code!=="operation_cancelled")throw zipError("operation_cancelled", "ZIP writing was cancelled.");
    throw error;
  }
}

async function hashFile(file) {
  const hash = crypto.createHash("sha256");
  const handle=await fs.open(file,fsSync.constants.O_RDONLY|(fsSync.constants.O_NOFOLLOW||0));
  try{
    const stat=await handle.stat();if(!stat.isFile())throw zipError("file_hash_type","Only a regular file can be hashed.");
    for await (const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
    return hash.digest("hex");
  }finally{await handle.close().catch(()=>{});}
}

module.exports = {
  inspectArchive, writeArchiveFile, parseCentralDirectory, parseExtraFields,
  crc32Update, hashFile, zipError, FIXED_MTIME
};
