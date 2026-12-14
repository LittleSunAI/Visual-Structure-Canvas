"use strict";

const crypto = require("node:crypto");

class AuditMapLayer {
  project({inventory, implementationMap, findings}) {
    const fileNodes = (inventory?.entries || []).filter(item => item.kind === "file").map(item => ({id:`file:${item.path}`, kind:"file", path:item.path, fileHash:item.hash || null, coverage:item.coverage}));
    const fileByPath=new Map(fileNodes.map(item=>[item.path,item]));
    const symbols = (implementationMap?.symbols || []).filter(item=>item.kind!=="file").map(item => ({...item,id:String(item.id||`symbol:${item.filePath||item.path}:${item.qualifiedName||item.name}`),kind:"symbol",path:item.filePath||item.path,fileHash:fileByPath.get(item.filePath||item.path)?.fileHash||null}));
    const nodes=[...fileNodes,...symbols];
    const connections = (implementationMap?.connections || []).map(item => ({...item, kind:"connection"}));
    const nodeByPath = new Map(fileNodes.map(item => [item.path, item])),symbolById=new Map(symbols.map(item=>[item.id,item]));
    const markers = [];
    for (const finding of findings || []) {
      for (const source of finding.anchors || [{kind:"project", state:"unmapped"}]) {
        const node = source.kind==="symbol"?(symbolById.get(source.symbolId||source.id)||symbols.find(item=>item.path===source.path&&(item.qualifiedName===source.symbol||item.name===source.symbol))):source.path ? nodeByPath.get(source.path) : null;
        const current = Boolean(node && (!source.fileHash || node.fileHash === source.fileHash));
        markers.push({markerId:`marker-${crypto.createHash("sha256").update(`${finding.findingId}:${JSON.stringify(source)}`).digest("hex").slice(0, 16)}`, findingId:finding.findingId, severity:finding.severity, status:finding.state, anchor:{...source, state:source.state === "unmapped" ? "unmapped" : current ? "current" : "stale"}, nodeId:current ? node.id : null});
      }
    }
    return {generation:inventory?.fingerprint || null, nodes, symbols, connections, markers};
  }
}

module.exports = {AuditMapLayer};
