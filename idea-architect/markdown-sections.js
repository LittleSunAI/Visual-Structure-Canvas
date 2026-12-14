"use strict";

// Markdown examples may contain headings of their own. They are content of the
// enclosing section, not headings in the technical document's section index.
function markdownHeadings(body, {includeFenced = false} = {}) {
  const lines = String(body || "").replace(/\r\n?/gu, "\n").split("\n");
  const result = [];
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (new RegExp(`^ {0,3}${fence.character}{${fence.length},}[ \\t]*$`, "u").test(line)) fence = null;
      else if (includeFenced) {
        const match = /^(#{1,6})\s+(.+?)\s*$/u.exec(line);
        if (match) result.push({level:match[1].length,title:match[2].trim(),index});
      }
      continue;
    }
    if (marker) {
      fence = {character:marker[0],length:marker.length};
      continue;
    }
    const match = /^(#{1,6})\s+(.+?)\s*$/u.exec(line);
    if (match) result.push({level:match[1].length,title:match[2].trim(),index});
  }
  return result;
}

function headingTitles(body) {
  return markdownHeadings(body).map(item => item.title);
}

function extractHeading(body, title) {
  const lines = String(body || "").replace(/\r\n?/gu, "\n").split("\n");
  const current = markdownHeadings(body);
  // Frozen plans created before fenced blocks were recognized can still cite
  // headings inside examples. Only use the old interpretation for those refs.
  const headings = current.some(item => item.title === title)
    ? current : markdownHeadings(body, {includeFenced:true});
  const sections = [];
  for (const match of headings.filter(item => item.title === title)) {
    const next = headings.find(item => item.index > match.index && item.level <= match.level);
    sections.push(lines.slice(match.index, next ? next.index : lines.length).join("\n").trimEnd());
  }
  return sections.filter(Boolean).join("\n\n");
}

module.exports = {markdownHeadings, headingTitles, extractHeading};
