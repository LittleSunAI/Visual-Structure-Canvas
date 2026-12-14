"use strict";
const yauzl = require("yauzl");
const decode = text => String(text).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, code) => code[0] === "#" ? String.fromCodePoint(code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1))) : ({amp: "&", lt: "<", gt: ">", quot: '"', apos: "'"})[code]);
const plain = xml => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(match => decode(match[1])).join("");
async function readXlsxText(filename) {
  const entries = await new Promise((resolve, reject) => yauzl.open(filename, {lazyEntries: true}, (error, zip) => {
    if (error) return reject(error);
    const result = new Map(); let bytes = 0;
    const fail = error => {zip.close(); reject(error);}; zip.on("error", fail);
    zip.on("entry", entry => {
      if (!/^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(entry.fileName)) return zip.readEntry();
      bytes += entry.uncompressedSize;
      if (bytes > 32 * 1024 * 1024) return fail(new Error("Таблица слишком велика для текстового просмотра."));
      zip.openReadStream(entry, (error, stream) => {
        if (error) return fail(error); const chunks = [];
        stream.on("data", chunk => chunks.push(chunk)); stream.on("error", fail);
        stream.on("end", () => {result.set(entry.fileName, Buffer.concat(chunks).toString("utf8")); zip.readEntry();});
      });
    }); zip.on("end", () => resolve(result)); zip.readEntry();
  }));
  const strings = [...(entries.get("xl/sharedStrings.xml") || "").matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map(match => plain(match[1]));
  return [...entries].filter(([name]) => name.includes("worksheets/")).map(([name, xml]) => {
    const rows = [...xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)].map(row => [...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map(cell => {
      const value = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cell[2])?.[1] || "";
      return /\bt="s"/.test(cell[1]) ? strings[Number(value)] || "" : /\bt="inlineStr"/.test(cell[1]) ? plain(cell[2]) : decode(value);
    }).join("\t"));
    return `## ${name}\n${rows.join("\n")}`;
  }).join("\n\n") + "\n\nФормулы не вычисляются; показаны сохранённые значения ячеек.";
}
module.exports = {readXlsxText};
