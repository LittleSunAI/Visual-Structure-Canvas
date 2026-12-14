const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const {fileURLToPath} = require("node:url");
const {randomUUID, createHash} = require("node:crypto");

const MANAGED_EVIDENCE_DIRECTORY = ".smart-memory-evidence";

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function projectRelative(value, label, extensions) {
  const text = String(value || "").trim();
  if (!text || path.isAbsolute(text) || path.win32.isAbsolute(text) || /^[A-Za-z]:/u.test(text)) {
    throw new Error(`${label} must be a relative path inside the attached project.`);
  }
  const normalized = path.normalize(text);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`${label} must stay inside the attached project.`);
  }
  if (!extensions.includes(path.extname(normalized).toLowerCase())) {
    throw new Error(`${label} must use ${extensions.join(" or ")}.`);
  }
  return normalized;
}

async function ensureProjectDirectory(rootReal, relativeDirectory, rejectAliases = false) {
  let current = rootReal;
  for (const segment of relativeDirectory.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
      await fs.mkdir(current);
      stat = await fs.lstat(current);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Screenshot output directory must be a real directory inside the attached project.");
    const currentReal = await fs.realpath(current);
    if(rejectAliases&&path.relative(current,currentReal)!=="")throw new Error("Screenshot output directory must be a real directory without aliases.");
    if (!inside(rootReal, currentReal)) throw new Error("Screenshot output directory resolves outside the attached project.");
  }
  return current;
}

async function ensureEvidenceDirectory(root, relativeDirectory) {
  const rootReal=await fs.realpath(path.resolve(root)),relative=String(relativeDirectory||"");
  if(!relative||path.isAbsolute(relative)||path.win32.isAbsolute(relative)||relative.split(/[\\/]/u).some(part=>part===".."||part===".")||!inside(rootReal,path.resolve(rootReal,relative)))throw new Error("Evidence directory must stay inside its native root.");
  return ensureProjectDirectory(rootReal,path.normalize(relative),true);
}

async function resolveCapturePaths({projectRoot, evidenceRoot, htmlPath, outputPath}) {
  const root = path.resolve(String(projectRoot || ""));
  const rootReal = await fs.realpath(root);
  const outputRootReal = evidenceRoot ? await fs.realpath(path.resolve(evidenceRoot)) : rootReal;
  if (evidenceRoot) {
    const stat = await fs.lstat(path.resolve(evidenceRoot));
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Screenshot evidence root must be an application-owned real directory.");
  }
  const htmlRelative = projectRelative(htmlPath, "htmlPath", [".html", ".htm"]);
  const requestedOutputRelative = projectRelative(outputPath, "outputPath", [".png"]);
  const outputRelative = requestedOutputRelative === MANAGED_EVIDENCE_DIRECTORY || requestedOutputRelative.startsWith(`${MANAGED_EVIDENCE_DIRECTORY}${path.sep}`)
    ? requestedOutputRelative
    : path.join(MANAGED_EVIDENCE_DIRECTORY, requestedOutputRelative);
  const htmlCandidate = path.resolve(rootReal, htmlRelative);
  const outputCandidate = path.resolve(outputRootReal, outputRelative);
  if (!inside(rootReal, htmlCandidate) || !inside(outputRootReal, outputCandidate)) throw new Error("Screenshot paths must stay inside their bound roots.");
  const htmlReal = await fs.realpath(htmlCandidate);
  const htmlStat = await fs.stat(htmlReal);
  if (!inside(rootReal, htmlReal) || !htmlStat.isFile()) throw new Error("HTML input must be a real file inside the attached project.");
  const outputDirectoryRelative = path.dirname(outputRelative) === "." ? "" : path.dirname(outputRelative);
  const outputDirectory = await ensureProjectDirectory(outputRootReal, outputDirectoryRelative);
  const outputReal = path.join(outputDirectory, path.basename(outputRelative));
  let outputStat = null;
  try { outputStat = await fs.lstat(outputReal); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  if (outputStat?.isSymbolicLink() || (outputStat && !outputStat.isFile())) throw new Error("Screenshot output must be a regular PNG file inside the attached project.");
  return {rootReal, htmlReal, outputReal, htmlRelative, outputRelative};
}

function boundedDimension(value, fallback, minimum, maximum, name) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`);
  return number;
}

function requestAllowed(url, rootReal) {
  if (/^(?:data|blob|about):/iu.test(url)) return true;
  if (!/^file:/iu.test(url)) return false;
  try {
    const requested = fsSync.realpathSync(fileURLToPath(url));
    return inside(rootReal, requested);
  } catch (_) { return false; }
}

function inspectionSource(value){
  if(value===undefined)return null;
  if(typeof value!=="string"||!value.trim()||value.length>16000)throw new Error("inspectionScript must be a nonempty DOM script of at most 16000 characters.");
  return `(async()=>{${value}\n})()`;
}

async function renderProjectHtml({BrowserWindow, projectRoot, evidenceRoot, htmlPath, outputPath, width, height, inspectionScript, inspectOnly=false, allowMarkdown=false, signal=null}) {
  if (typeof BrowserWindow !== "function") throw new Error("The application screenshot renderer is unavailable.");
  const script=inspectionSource(inspectionScript);
  let paths;
  if(inspectOnly){
    if(!script)throw new Error('DOM inspection requires an inspectionScript.');
    const rootReal=await fs.realpath(path.resolve(projectRoot)),htmlRelative=projectRelative(htmlPath,'htmlPath',allowMarkdown?['.html','.htm','.md','.markdown']:['.html','.htm']),htmlReal=await fs.realpath(path.resolve(rootReal,htmlRelative));
    if(!inside(rootReal,htmlReal)||!(await fs.stat(htmlReal)).isFile())throw new Error('HTML input must be a real file inside the attached project.');
    paths={rootReal,htmlReal,htmlRelative};
  }else paths = await resolveCapturePaths({projectRoot, evidenceRoot, htmlPath, outputPath});
  if(signal?.aborted)throw new Error('HTML inspection stopped.');
  const viewport = {
    width: boundedDimension(width, 1280, 320, 3840, "width"),
    height: boundedDimension(height, 800, 240, 2160, "height")
  };
  const window = new BrowserWindow({
    show: false,
    width: viewport.width,
    height: viewport.height,
    useContentSize: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      partition: `screenshot-${randomUUID()}`,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      disableDialogs: true
    }
  });
  const stop=()=>{if(!window.isDestroyed())window.destroy();};
  signal?.addEventListener('abort',stop,{once:true});
  const deadline=inspectOnly?setTimeout(stop,20000):null;
  try {
    const consoleMessages=[];
    if(script)window.webContents.on("console-message",(_event,details,legacyMessage)=>{const info=typeof details==="object"?details:{level:details,message:legacyMessage};if(consoleMessages.length<40)consoleMessages.push({level:info.level,message:String(info.message||"").slice(0,2000)});});
    const session = window.webContents.session;
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.webRequest.onBeforeRequest({urls: ["<all_urls>"]}, (details, callback) => callback({cancel: !requestAllowed(details.url, paths.rootReal)}));
    window.webContents.setWindowOpenHandler(() => ({action: "deny"}));
    window.webContents.on("will-navigate", event => event.preventDefault());
    let documentEvidence=null,markdownImages=null;
    if(inspectOnly&&allowMarkdown&&['.md','.markdown'].includes(path.extname(paths.htmlRelative).toLowerCase())){
      const handle=await fs.open(paths.htmlReal,'r');let bytes;
      try{const stat=await handle.stat();if(!stat.isFile()||stat.size>2*1024*1024)throw new Error('Markdown inspection exceeds its bounded document size.');bytes=await handle.readFile();if(bytes.length>2*1024*1024||bytes.includes(0))throw new Error('Markdown inspection requires a bounded text document.');}finally{await handle.close();}
      const sourceHash=createHash('sha256').update(bytes).digest('hex');
      // The same opt-in document renderer used by Canvas's viewer. This is a
      // view of the actual Markdown bytes, never a claim about another app or
      // decoded audio/video. Local references stay SafeMarkdown references.
      const renderer=await fs.readFile(path.join(__dirname,'../ui/safe-markdown.js'),'utf8'),css=await fs.readFile(path.join(__dirname,'../ui/content-viewer.css'),'utf8');
      markdownImages=await require('./markdown-local-images').readMarkdownImages({projectRoot:paths.rootReal,documentPath:paths.htmlReal,content:bytes.toString('utf8')});
      await window.loadURL('about:blank');await window.webContents.executeJavaScript(renderer,true);
      await window.webContents.executeJavaScript(`(()=>{const local=new Map(${JSON.stringify(markdownImages.images)}.map(image=>{const bytes=Uint8Array.from(atob(image.dataUrl.split(',')[1]),c=>c.charCodeAt(0));return [image.target,URL.createObjectURL(new Blob([bytes],{type:'image/'+image.container}))];}));const style=document.createElement('style');style.textContent=${JSON.stringify(css)};document.head.append(style);const article=document.createElement('article');article.className='content-viewer-markdown file-preview-markdown';article.innerHTML=window.SafeMarkdown.render(${JSON.stringify(bytes.toString('utf8'))},{resolveImage:target=>local.get(target)||null});document.body.append(article);for(const image of article.querySelectorAll('img'))image.loading='eager';})()`,true);
      await window.webContents.executeJavaScript("Promise.all([...document.images].map(image=>image.decode().catch(()=>{})))",true);
      documentEvidence={renderer:'Canvas SafeMarkdown',sourceHash:`sha256:${sourceHash}`,sourceBytes:bytes.length,images:markdownImages.images.map(({dataUrl,...evidence})=>evidence)};
    }else await window.loadFile(paths.htmlReal);
    await window.webContents.executeJavaScript("document.fonts && document.fonts.ready ? document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))) : new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))", true);
    let inspection,timer;
    if(script){
      try{inspection=await Promise.race([(async()=>{
        const result=await window.webContents.executeJavaScript(script,true);
        // DOM mutations can resolve before Chromium paints the changed frame.
        await window.webContents.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",true);
        return result;
      })(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("HTML inspection timed out after 15 seconds.")),15000);})]);}
      finally{clearTimeout(timer);}
      const serialized=JSON.stringify(inspection??null);
      if(serialized.length>32768)throw new Error("HTML inspection result exceeds 32768 characters.");
      inspection=JSON.parse(serialized);
    }
    if(signal?.aborted)throw new Error('HTML inspection stopped.');
    if(documentEvidence){if(!inside(paths.rootReal,await fs.realpath(paths.htmlReal))||`sha256:${createHash('sha256').update(await fs.readFile(paths.htmlReal)).digest('hex')}`!==documentEvidence.sourceHash)throw new Error('Markdown source changed during its DOM inspection.');}
    if(markdownImages)await markdownImages.verify();
    if(inspectOnly)return {htmlPath:paths.htmlRelative.split(path.sep).join('/'),width:viewport.width,height:viewport.height,inspection,consoleMessages,screenshots:0,...(documentEvidence?{documentEvidence}:{})};
    const image = await window.webContents.capturePage();
    const png = image.toPNG();
    await fs.writeFile(paths.outputReal, png);
    return {
      htmlPath: paths.htmlRelative.split(path.sep).join("/"),
      outputPath: paths.outputRelative.split(path.sep).join("/"),
      width: image.getSize().width,
      height: image.getSize().height,
      bytes: png.length,
      sha256: createHash("sha256").update(png).digest("hex"),
      ...(evidenceRoot ? {sourcePath: paths.outputReal} : {}),
      ...(script?{inspection,consoleMessages}: {})
    };
  } finally {
    clearTimeout(deadline);signal?.removeEventListener('abort',stop);
    if (!window.isDestroyed()) window.destroy();
  }
}

const captureProjectHtml=options=>renderProjectHtml(options);
const inspectProjectHtml=options=>renderProjectHtml({...options,inspectOnly:true});
module.exports = {MANAGED_EVIDENCE_DIRECTORY, captureProjectHtml, inspectProjectHtml, resolveCapturePaths, requestAllowed, inspectionSource,ensureEvidenceDirectory};
