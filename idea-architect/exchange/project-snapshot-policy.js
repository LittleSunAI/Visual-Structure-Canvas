"use strict";

const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");
const {TextDecoder} = require("util");
const {minimatch} = require("minimatch");
const {LIMITS} = require("./limits");
const {canonicalArchivePath} = require("./archive-path-policy");
const {PATHS,compareCanonicalPaths,resultFingerprint} = require("./package-format");

const POLICY_VERSION = "1";
const TEXT_EXTENSIONS = new Set([
  ".md",".markdown",".txt",".json",".jsonc",".jsonl",".yaml",".yml",".xml",".csv",".tsv",
  ".js",".cjs",".mjs",".jsx",".ts",".tsx",".css",".scss",".less",".html",".htm",
  ".py",".rb",".php",".java",".kt",".kts",".cs",".fs",".fsx",".vb",".go",".rs",".c",".h",
  ".cc",".cpp",".hpp",".sql",".sh",".ps1",".bat",".cmd",".ini",".cfg",".conf",".toml",
  ".sln",".csproj",".props",".targets",".gitignore",".gitattributes",".editorconfig"
]);
const SECRET_NAME = /^(?:\.env(?:\..+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials?(?:\..+)?|secrets?(?:\..+)?|.*\.(?:pem|key|p12|pfx))$/iu;
const HIGH_CONFIDENCE = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/u,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/u,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/u,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/u,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/u,
  /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)\s*[:=]\s*["']?(?!example|sample|placeholder|changeme|your[_-])[^\s"']{8,}/iu
];
const HEURISTIC = /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)\s*[:=]/iu;
const PLACEHOLDER = /(?:example|sample|placeholder|changeme|your[_-]|<[^>]+>|\$\{[^}]+\})/iu;

function snapshotError(code,message,details={}) { const error=new Error(message); error.code=code; error.details=details; return error; }
function toPosix(value) { return value.split(path.sep).join("/").normalize("NFC"); }
function inside(root,target) {
  const relative=path.relative(root,target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
function identity(stat) {
  return {dev:String(stat.dev),ino:String(stat.ino),size:Number(stat.size),mtime_ns:String(stat.mtimeNs)};
}
function sameIdentity(left,right) {
  return left.dev===right.dev && left.ino===right.ino && left.size===right.size && left.mtime_ns===right.mtime_ns;
}
function mediaClass(relativePath) { return TEXT_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase()) ? "text" : "binary"; }
function sensitiveFileName(fileName) { return SECRET_NAME.test(String(fileName||"")); }

function objectiveExclusion(relativePath,isDirectory) {
  const parts=relativePath.toLocaleLowerCase("en-US").split("/");
  const name=parts.at(-1);
  if (parts.some(part=>[".git",".hg",".svn"].includes(part))) return {category:"generated",evidence:"version_control_metadata"};
  if (parts.some(part=>["node_modules","vendor",".venv","venv"].includes(part))) return {category:"dependency",evidence:"known_dependency_directory"};
  if (parts.some(part=>[".cache","cache",".next",".nuxt"].includes(part))) return {category:"cache",evidence:"known_cache_directory"};
  if (parts.some(part=>["dist","build","out","coverage"].includes(part))) return {category:"generated",evidence:"known_generated_directory"};
  if (parts.some(part=>["tmp","temp"].includes(part))) return {category:"temp",evidence:"known_temporary_directory"};
  if (!isDirectory && /\.log(?:\.\d+)?$/iu.test(name)) return {category:"log",evidence:"log_extension"};
  return null;
}

function parseIgnoreRules(text) {
  return String(text||"").replace(/\r\n?/g,"\n").split("\n").map(line=>line.trim()).filter(line=>line && !line.startsWith("#")).map(line=>{
    const negate=line.startsWith("!");
    let pattern=(negate?line.slice(1):line).replace(/\\/g,"/");
    const directoryOnly=pattern.endsWith("/");
    pattern=pattern.replace(/^\//,"").replace(/\/$/,"");
    if (!pattern.includes("/")) pattern="**/"+pattern;
    return {negate,pattern,directoryOnly};
  });
}

function ignoredByRules(relativePath,isDirectory,rules) {
  let ignored=false;
  const candidate=relativePath+(isDirectory?"/":"");
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory && !relativePath.startsWith(rule.pattern.replace(/^\*\*\//,"")+"/")) continue;
    if (minimatch(candidate,rule.pattern+(rule.directoryOnly?"/**":""),{dot:true,nocase:process.platform==="win32",matchBase:false})
      || minimatch(relativePath,rule.pattern,{dot:true,nocase:process.platform==="win32",matchBase:false})) ignored=!rule.negate;
  }
  return ignored;
}

function secretVerdict(text) {
  for (const [index,pattern] of HIGH_CONFIDENCE.entries()) {
    if (pattern.test(text) && (index< HIGH_CONFIDENCE.length-1 || !PLACEHOLDER.test(text))) return "high";
  }
  if (HEURISTIC.test(text) && !PLACEHOLDER.test(text)) return "heuristic";
  return "none";
}

async function inspectRegularFile({absolutePath,relativePath,expected,signal}) {
  const flags=fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW || 0);
  const handle=await fs.open(absolutePath,flags);
  try {
    const opened=identity(await handle.stat({bigint:true}));
    if (!sameIdentity(opened,expected)) throw snapshotError("snapshot_source_changed","Project file changed during inventory.");
    const hash=crypto.createHash("sha256");
    const decoder=new TextDecoder("utf-8",{fatal:true});
    const text=mediaClass(relativePath)==="text";
    let carry="";
    let verdict="none";
    let validTextEncoding=true;
    let bytes=0;
    const stream=handle.createReadStream({autoClose:false});
    for await (const chunk of stream) {
      if (signal?.aborted) throw snapshotError("operation_cancelled","Snapshot inventory was cancelled.");
      bytes+=chunk.length;
      if (bytes>expected.size || bytes>LIMITS.entry.hardBytes) throw snapshotError("snapshot_source_changed","Project file changed during inventory.");
      hash.update(chunk);
      if (text && validTextEncoding && verdict!=="high") {
        let decoded;
        try { decoded=decoder.decode(chunk,{stream:true}); }
        catch (_) { validTextEncoding=false;carry="";verdict="none"; }
        const sample=(carry+decoded).slice(-131072);
        const next=secretVerdict(sample);
        if (next==="high" || (next==="heuristic" && verdict==="none")) verdict=next;
        carry=sample.slice(-4096);
      }
    }
    if (text && validTextEncoding) {
      try { carry+=decoder.decode(); }
      catch (_) { validTextEncoding=false;carry="";verdict="none"; }
    }
    if (text && validTextEncoding) {
      const finalVerdict=secretVerdict(carry);
      if (finalVerdict==="high" || (finalVerdict==="heuristic" && verdict==="none")) verdict=finalVerdict;
    }
    const after=identity(await handle.stat({bigint:true}));
    if (bytes!==expected.size || !sameIdentity(after,expected)) throw snapshotError("snapshot_source_changed","Project file changed during inventory.");
    return {sha256:hash.digest("hex"),secret:verdict,valid_text_encoding:validTextEncoding};
  } finally { await handle.close(); }
}

async function inventoryProject({projectRoot,signal=null}={}) {
  const root=path.resolve(projectRoot);
  const rootStat=await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw snapshotError("snapshot_root_type","Connected project root must be a regular directory.");
  const realRoot=await fs.realpath(root);
  const ignoreText=await fs.readFile(path.join(root,".gitignore"),"utf8").catch(error=>error?.code==="ENOENT"?"":Promise.reject(error));
  const ignoreRules=parseIgnoreRules(ignoreText);
  const entries=[];
  const exclusions=[];
  const secretSummary={high_confidence:0,heuristic:0,path_based:0};
  let unsupportedTextEncoding=0;
  let totalBytes=0;
  async function walk(directory,relativeDirectory="") {
    const dir=await fs.opendir(directory);
    for await (const item of dir) {
      if (signal?.aborted) throw snapshotError("operation_cancelled","Snapshot inventory was cancelled.");
      const relative=toPosix(path.join(relativeDirectory,item.name));
      canonicalArchivePath(PATHS.programFiles+"/"+relative);
      const absolute=path.join(directory,item.name);
      const stat=await fs.lstat(absolute,{bigint:true});
      if (stat.isSymbolicLink()) { exclusions.push({category:"reparse",evidence:"symbolic_link",path:relative}); continue; }
      const isDirectory=stat.isDirectory();
      if (!isDirectory && !stat.isFile()) { exclusions.push({category:"generated",evidence:"special_file",path:relative}); continue; }
      const objective=objectiveExclusion(relative,isDirectory);
      if (objective) { exclusions.push({...objective,path:relative}); continue; }
      if (ignoredByRules(relative,isDirectory,ignoreRules)) { exclusions.push({category:"project_ignore",evidence:"gitignore",path:relative}); continue; }
      if (SECRET_NAME.test(item.name)) { secretSummary.path_based+=1; continue; }
      const real=await fs.realpath(absolute);
      if (!inside(realRoot,real)) { exclusions.push({category:"reparse",evidence:"containment",path:relative}); continue; }
      if (isDirectory) { await walk(absolute,relative); continue; }
      const numericSize=Number(stat.size);
      if (!Number.isSafeInteger(numericSize) || numericSize>LIMITS.entry.hardBytes) throw snapshotError("snapshot_file_limit","Project file exceeds the hard snapshot file limit.",{path:relative,hardBytes:LIMITS.entry.hardBytes});
      if (entries.length+1>LIMITS.entries.hard) throw snapshotError("snapshot_count_limit","Project snapshot exceeds the hard file-count limit.",{hardCount:LIMITS.entries.hard});
      totalBytes+=numericSize;
      if (totalBytes>LIMITS.cumulative.hardBytes) throw snapshotError("snapshot_total_limit","Project snapshot exceeds the hard cumulative-size limit.",{hardBytes:LIMITS.cumulative.hardBytes});
      const expected=identity(stat);
      const inspected=await inspectRegularFile({absolutePath:absolute,relativePath:relative,expected,signal});
      if (!inspected.valid_text_encoding) { unsupportedTextEncoding+=1;exclusions.push({category:"encoding",evidence:"invalid_utf8",path:relative});continue; }
      if (inspected.secret==="high") { secretSummary.high_confidence+=1; continue; }
      if (inspected.secret==="heuristic") { secretSummary.heuristic+=1; continue; }
      entries.push({path:relative,absolute_path:absolute,real_path:real,real_root:realRoot,byte_length:numericSize,sha256:inspected.sha256,media_class:mediaClass(relative),identity:expected});
    }
  }
  await walk(root);
  entries.sort((left,right)=>compareCanonicalPaths(left.path,right.path));
  if (secretSummary.heuristic) throw snapshotError("snapshot_secret_review_required","Possible credential assignments must be removed or program context disabled.",{count:secretSummary.heuristic});
  const fingerprint=resultFingerprint(entries.map(entry=>({path:entry.path,media_class:entry.media_class,byte_length:entry.byte_length,sha256:entry.sha256})));
  return {
    policy_version:POLICY_VERSION,entries,total_bytes:entries.reduce((sum,item)=>sum+item.byte_length,0),
    inventory_fingerprint:fingerprint,exclusions,secret_summary:secretSummary,
    warnings:{file_count:entries.length>LIMITS.entries.warning,total_bytes:totalBytes>LIMITS.cumulative.warningBytes,binary_residual:entries.some(item=>item.media_class==="binary"),unsupported_text_encoding:unsupportedTextEncoding}
  };
}

module.exports={POLICY_VERSION,TEXT_EXTENSIONS,parseIgnoreRules,ignoredByRules,secretVerdict,objectiveExclusion,inventoryProject,inspectRegularFile,snapshotError,sameIdentity,identity,mediaClass,sensitiveFileName};
