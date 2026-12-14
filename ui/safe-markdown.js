"use strict";

(() => {
  const MAX_TABLE_COLUMNS = 50;
  const MAX_TABLE_ROWS = 500;
  const DEFAULT_TABLE_MAX_LINES = 3;
  const DEFAULT_TABLE_MIN_COLUMN_WIDTH = 72;
  const DEFAULT_TABLE_COMPACT_COLUMN_CAP = 190;
  const DEFAULT_TABLE_ATOMIC_COLUMN_CAP = 320;
  const DEFAULT_TABLE_PROSE_COLUMN_CAP = 640;
  const DEFAULT_TABLE_TOTAL_WIDTH_CAP = 1800;
  const tableLayoutCache = new WeakMap();
  const tableResizeObservers = new WeakMap();
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[character]);

  function escapedAt(value, index) {
    let slashes = 0;
    for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) slashes += 1;
    return slashes % 2 === 1;
  }

  function hasTablePipe(value) {
    const text = String(value ?? "");
    let codeTicks = 0;
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === "`" && !escapedAt(text, index)) {
        let run = 1;
        while (text[index + run] === "`") run += 1;
        if (!codeTicks) codeTicks = run;
        else if (codeTicks === run) codeTicks = 0;
        index += run - 1;
        continue;
      }
      if (text[index] === "|" && !escapedAt(text, index) && !codeTicks) return true;
    }
    return false;
  }

  function splitTableRow(value) {
    let text = String(value ?? "").trim();
    if (text.startsWith("|")) text = text.slice(1);
    if (text.endsWith("|") && !escapedAt(text, text.length - 1)) text = text.slice(0, -1);
    const cells = [];
    let cell = "", codeTicks = 0;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (character === "\\" && text[index + 1] === "|") { cell += "|"; index += 1; continue; }
      if (character === "`" && !escapedAt(text, index)) {
        let run = 1;
        while (text[index + run] === "`") run += 1;
        if (!codeTicks) codeTicks = run;
        else if (codeTicks === run) codeTicks = 0;
        cell += "`".repeat(run);
        index += run - 1;
        continue;
      }
      if (character === "|" && !escapedAt(text, index) && !codeTicks) { cells.push(cell.trim()); cell = ""; continue; }
      cell += character;
    }
    cells.push(cell.trim());
    return cells;
  }

  function parseTableBlock(lines) {
    const source = Array.isArray(lines) ? lines.map(value => String(value ?? "")) : [];
    if (source.length < 2 || !hasTablePipe(source[0]) || !hasTablePipe(source[1])) return null;
    const headers = splitTableRow(source[0]);
    const divider = splitTableRow(source[1]);
    if (!headers.length || divider.length !== headers.length || !divider.every(cell => /^:?-{3,}:?$/.test(cell))) return null;
    const alignments = divider.map(cell => cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : "default");
    return {headers,alignments,rows:source.slice(2).map(splitTableRow)};
  }

  function renderInline(value, {resolveImage = null} = {}) {
    let text = String(value ?? "");
    const tokens = [];
    const token = html => { const key = `\u0000${tokens.length}\u0000`; tokens.push(html); return key; };
    text = text.replace(/`([^`\n]+)`/g, (_match, code) => token(`<code>${escapeHtml(code)}</code>`));
    text = text.replace(/!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^\s)\n]+))\)/g, (_match, label, bracketedTarget, plainTarget) => {
      const target=String(bracketedTarget||plainTarget||"").trim(),resolved=typeof resolveImage==="function"?resolveImage(target,label):null;
      return resolved?token(`<img src="${escapeHtml(resolved)}" alt="${escapeHtml(label)}" loading="lazy">`):token(`<span class="markdown-image-unavailable" title="${escapeHtml(target)}">Изображение недоступно${label?`: ${escapeHtml(label)}`:""}</span>`);
    });
    text = text.replace(/\[([^\]\n]+)\]\((?:<([^>\n]+)>|([^\s)\n]+))\)/g, (_match, label, bracketedTarget, plainTarget) => {
      const target = String(bracketedTarget || plainTarget || "").trim();
      const safeLabel = escapeHtml(label);
      if (/^(?:https?:\/\/|mailto:)/iu.test(target)) return token(`<a href="${escapeHtml(target)}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`);
      return token(`<span class="markdown-local-reference" title="${escapeHtml(target)}">${safeLabel}</span>`);
    });
    text = escapeHtml(text);
    text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
    text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>").replace(/\*([^*\n]+)\*/g, "<em>$1</em>").replace(/(^|\W)_([^_\n]+)_(?=\W|$)/g, "$1<em>$2</em>");
    return text.replace(/\u0000(\d+)\u0000/g, (_match, index) => tokens[Number(index)] || "");
  }

  const alignmentClass = value => value && value !== "default" ? ` class="align-${value}"` : "";
  const tableCell = (tag, value, alignment, options) => `<${tag}${alignmentClass(alignment)}><span class="markdown-table-cell-content">${renderInline(value,options)}</span></${tag}>`;
  function renderTable(parsed, {wrapperClass = "markdown-table-wrap",resolveImage=null} = {}) {
    const headers = parsed.headers.slice(0, MAX_TABLE_COLUMNS);
    const rows = parsed.rows.slice(0, MAX_TABLE_ROWS);
    const truncated = parsed.headers.length > headers.length || parsed.rows.length > rows.length;
    const head = headers.map((cell, index) => tableCell("th",cell,parsed.alignments[index],{resolveImage})).join("");
    const body = rows.map(row => `<tr>${headers.map((_header, index) => tableCell("td",row[index] || "",parsed.alignments[index],{resolveImage})).join("")}</tr>`).join("");
    const note = truncated ? `<div class="markdown-table-note">Показаны первые ${rows.length} строк и ${headers.length} столбцов. Полные данные доступны в исходном тексте.</div>` : "";
    return `<div class="${escapeHtml(wrapperClass)}"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${note}`;
  }

  function renderMarkdown(value, {emptyHtml = "", tableWrapperClass = "markdown-table-wrap",resolveImage=null} = {}) {
    const lines = String(value ?? "").replace(/\r\n?/g, "\n").split("\n"), html = [];
    let paragraph = [], list = null, quote = [], code = null;
    const closeList = () => { if (list) { html.push(`</${list}>`); list = null; } };
    const closeParagraph = () => { if (paragraph.length) { html.push(`<p>${paragraph.map(line=>renderInline(line,{resolveImage})).join("<br>")}</p>`); paragraph = []; } };
    const closeQuote = () => { if (quote.length) { html.push(`<blockquote>${renderMarkdown(quote.join("\n"),{tableWrapperClass,resolveImage})}</blockquote>`); quote = []; } };
    const closeBlocks = () => { closeParagraph(); closeList(); closeQuote(); };
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w.+#-]*)\s*$/);
      if (code) {
        if (fence && fence[1][0] === code.fence[0] && fence[1].length >= code.fence.length && !fence[2]) { html.push(`<pre${code.language ? ` data-code-language="${escapeHtml(code.language)}"` : ""}><code${code.language ? ` class="language-${escapeHtml(code.language)}"` : ""}>${escapeHtml(code.lines.join("\n"))}</code></pre>`); code = null; }
        else code.lines.push(line);
        continue;
      }
      if (fence) { closeBlocks(); code = {fence:fence[1],language:fence[2],lines:[]}; continue; }
      if (hasTablePipe(line) && index + 1 < lines.length) {
        const candidates = [line];
        let cursor = index + 1;
        while (cursor < lines.length && lines[cursor].trim() && hasTablePipe(lines[cursor])) { candidates.push(lines[cursor]); cursor += 1; }
        const table = parseTableBlock(candidates);
        if (table) { closeBlocks(); html.push(renderTable(table,{wrapperClass:tableWrapperClass,resolveImage})); index = cursor - 1; continue; }
      }
      if (!line.trim()) { closeBlocks(); continue; }
      const heading = line.match(/^\s*(#{1,6})\s+(.+)$/);
      if (heading) { closeBlocks(); const level = heading[1].length; html.push(`<h${level}>${renderInline(heading[2],{resolveImage})}</h${level}>`); continue; }
      if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) { closeBlocks(); html.push("<hr>"); continue; }
      const listItem = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
      if (listItem) {
        closeBlocks();
        const indent = listItem[1].length, ordered = /^\d/.test(listItem[2]), tag = ordered ? "ol" : "ul", items = [];
        let cursor = index, item = null, contentIndent = 0;
        while (cursor < lines.length) {
          const current = lines[cursor], match = current.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
          if (match && match[1].length === indent) {
            if (/^\d/.test(match[2]) !== ordered) break;
            item = [match[3]]; items.push(item); contentIndent = current.indexOf(match[3],indent + match[2].length); cursor++; continue;
          }
          if (!current.trim()) { item.push(""); cursor++; continue; }
          const leading = current.match(/^\s*/)[0].length;
          if (leading <= indent) break;
          item.push(current.slice(Math.min(leading,contentIndent))); cursor++;
        }
        const start = ordered ? parseInt(listItem[2],10) : 1;
        html.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>`);
        for (const lines of items) {
          const task = lines[0].match(/^\[([ xX])\]\s+(.*)$/);
          if (task) lines[0] = task[2];
          let body = renderMarkdown(lines.join("\n"),{tableWrapperClass,resolveImage});
          if (task) body = body.replace(/^<p>/,`<p><input class="markdown-task-checkbox" type="checkbox" disabled${task[1].toLowerCase() === "x" ? " checked" : ""} aria-label="${task[1].toLowerCase() === "x" ? "Выполнено" : "Не выполнено"}">`);
          html.push(`<li${task ? ' class="markdown-task-item"' : ""}>${body}</li>`);
        }
        html.push(`</${tag}>`); index = cursor - 1; continue;
      }
      const quoteLine = line.match(/^\s*>\s?(.*)$/);
      if (quoteLine) { closeParagraph(); closeList(); quote.push(quoteLine[1]); continue; }
      closeList(); closeQuote(); paragraph.push(line);
    }
    if (code) html.push(`<pre${code.language ? ` data-code-language="${escapeHtml(code.language)}"` : ""}><code${code.language ? ` class="language-${escapeHtml(code.language)}"` : ""}>${escapeHtml(code.lines.join("\n"))}</code></pre>`);
    closeBlocks();
    return html.join("") || emptyHtml;
  }

  function parseDelimited(value, delimiter = ",") {
    const text = String(value ?? ""), rows = [];
    let row = [], cell = "", quoted = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (character === '"') {
        if (quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
        else quoted = !quoted;
        continue;
      }
      if (character === delimiter && !quoted) { row.push(cell); cell = ""; continue; }
      if ((character === "\n" || character === "\r") && !quoted) {
        if (character === "\r" && text[index + 1] === "\n") index += 1;
        row.push(cell); rows.push(row); row = []; cell = ""; continue;
      }
      cell += character;
    }
    row.push(cell);
    if (row.length > 1 || row[0] || !rows.length) rows.push(row);
    return rows;
  }

  function renderDelimited(value, {delimiter = ",", tableWrapperClass = "markdown-table-wrap"} = {}) {
    const rows = parseDelimited(value, delimiter);
    if (!rows.length || !rows[0].some(cell => String(cell).trim())) return "<p>Пустая таблица.</p>";
    const width = Math.min(MAX_TABLE_COLUMNS, Math.max(...rows.map(row => row.length)));
    const parsed = {headers:Array.from({length:width}, (_item,index) => rows[0][index] || `Столбец ${index + 1}`),alignments:Array(width).fill("default"),rows:rows.slice(1)};
    return renderTable(parsed,{wrapperClass:tableWrapperClass});
  }

  function renderedLineCount(cell) {
    const content = cell?.querySelector?.(":scope > .markdown-table-cell-content");
    let rects = content ? [...content.getClientRects()] : [];
    if (!rects.length && cell?.ownerDocument?.createRange) {
      const range = cell.ownerDocument.createRange();
      range.selectNodeContents(cell);
      rects = [...range.getClientRects()];
      range.detach?.();
    }
    rects = rects.filter(rect => rect.width > 0 && rect.height > 0).sort((left,right) => left.top - right.top);
    const lineTops = [];
    for (const rect of rects) {
      const tolerance = Math.max(.5,Math.min(2,rect.height * .15));
      if (!lineTops.some(top => Math.abs(top - rect.top) < tolerance)) lineTops.push(rect.top);
    }
    return Math.max(1,lineTops.length);
  }

  const columnCells = (table,index) => [...table.rows].map(row => row.cells[index]).filter(Boolean);
  const cellText = cell => String(cell?.textContent || "").replace(/\s+/gu," ").trim();
  const number = (value,fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;

  function clearTableWidths(table) {
    table.style.width = "max-content";
    table.style.minWidth = "0";
    table.style.tableLayout = "auto";
    for (const cell of table.querySelectorAll("th,td")) {
      cell.style.removeProperty("width");
      cell.style.removeProperty("min-width");
      cell.style.removeProperty("max-width");
    }
  }

  function setColumnWidth(table,index,width) {
    const rounded = Math.max(1,Math.round(width));
    for (const cell of columnCells(table,index)) {
      cell.style.width = `${rounded}px`;
      cell.style.minWidth = `${rounded}px`;
      cell.style.maxWidth = `${rounded}px`;
    }
  }

  function naturalColumnWidths(table,columnCount) {
    const cells = [...table.querySelectorAll("th,td")];
    const whiteSpace = cells.map(cell => cell.style.whiteSpace);
    clearTableWidths(table);
    cells.forEach(cell => { cell.style.whiteSpace = "nowrap"; });
    void table.offsetWidth;
    const widths = Array.from({length:columnCount},(_item,index) => Math.max(...columnCells(table,index).map(cell => {
      const style = getComputedStyle(cell);
      const borders = parseFloat(style.borderLeftWidth || 0) + parseFloat(style.borderRightWidth || 0);
      return Math.max(cell.offsetWidth,cell.scrollWidth + borders);
    })));
    cells.forEach((cell,index) => { cell.style.whiteSpace = whiteSpace[index]; });
    table.style.tableLayout = "fixed";
    return widths;
  }

  function columnWidthForLines(table,index,targetLines,{min,max}) {
    let low = Math.max(1,Math.ceil(min)), high = Math.max(low,Math.ceil(max));
    for (let pass = 0; pass < 10 && low < high; pass += 1) {
      const candidate = Math.floor((low + high) / 2);
      setColumnWidth(table,index,candidate);
      void table.offsetWidth;
      const lines = Math.max(...columnCells(table,index).map(renderedLineCount));
      if (lines <= targetLines) high = candidate;
      else low = candidate + 1;
    }
    return high;
  }

  function atomicColumn(values) {
    return values.some(value => value.length > 34 && (
      !/\s/u.test(value)
      || /^(?:[a-z][a-z\d+.-]*:\/\/|[a-z]:[\\/]|\\\\)/iu.test(value)
      || /[\\/][^\s\\/]+[\\/]/u.test(value)
    ));
  }

  function tableLayoutSignature(table,targetLines,limits) {
    const firstCell = table.querySelector("th,td");
    const style = firstCell ? getComputedStyle(firstCell) : null;
    return [targetLines,...Object.values(limits),style?.font || "",style?.paddingLeft || "",style?.paddingRight || "",table.textContent || ""].join("\u0001");
  }

  function contentAwareBasis(table,columnCount,targetLines,limits) {
    const natural = naturalColumnWidths(table,columnCount), floors = [], desired = [], expansionCaps = [];
    for (let index = 0; index < columnCount; index += 1) {
      const values = columnCells(table,index).map(cellText);
      const compact = values.every(value => value.length <= 22) && natural[index] <= limits.compactCap;
      if (compact) {
        floors[index] = desired[index] = expansionCaps[index] = Math.max(limits.minColumn,Math.ceil(natural[index]));
        continue;
      }
      if (atomicColumn(values)) {
        floors[index] = Math.max(110,Math.min(200,natural[index]));
        desired[index] = expansionCaps[index] = Math.max(floors[index],Math.min(limits.atomicCap,natural[index]));
        continue;
      }
      floors[index] = columnWidthForLines(table,index,Math.max(targetLines + 3,6),{
        min:Math.max(90,limits.minColumn),
        max:Math.min(360,limits.proseCap)
      });
      desired[index] = columnWidthForLines(table,index,targetLines,{min:floors[index],max:limits.proseCap});
      expansionCaps[index] = Math.max(desired[index],Math.min(limits.proseCap,natural[index]));
    }
    return {floors,desired,expansionCaps};
  }

  function distributeWidth(widths,caps,extra) {
    const demand = widths.reduce((sum,width,index) => sum + Math.max(0,caps[index] - width),0);
    if (!demand || extra <= 0) return widths;
    const ratio = Math.min(1,extra / demand);
    return widths.map((width,index) => width + Math.max(0,caps[index] - width) * ratio);
  }

  function resolveContentAwareWidths(basis,availableWidth,limits) {
    const {floors,desired,expansionCaps} = basis;
    const floorTotal = floors.reduce((sum,width) => sum + width,0);
    const desiredTotal = desired.reduce((sum,width) => sum + width,0);
    const budget = Math.max(floorTotal,Math.min(desiredTotal,limits.totalCap));
    const demand = desired.reduce((sum,width,index) => sum + Math.max(0,width - floors[index]),0);
    const remaining = Math.max(0,budget - floorTotal);
    const widths = desired.map((width,index) => floors[index] + (demand ? remaining * Math.max(0,width - floors[index]) / demand : 0));
    const currentTotal = widths.reduce((sum,width) => sum + width,0);
    const spare = Math.max(0,Math.min(limits.totalCap,availableWidth) - currentTotal);
    return distributeWidth(widths,expansionCaps,spare);
  }

  function observeTableWidth(table,options) {
    if (typeof ResizeObserver !== "function") return;
    const wrapper = table.closest(".markdown-table-wrap,.ia-document-table-wrap");
    if (!wrapper || tableResizeObservers.get(table)?.wrapper === wrapper) return;
    tableResizeObservers.get(table)?.observer.disconnect();
    const observer = new ResizeObserver(() => {
      if (!table.isConnected) { observer.disconnect(); tableResizeObservers.delete(table); return; }
      const available = Math.round(wrapper.clientWidth);
      if (Math.abs(available - number(table.dataset.layoutAvailableWidth,0)) < 2) return;
      const record = tableResizeObservers.get(table);
      if (record?.frame) cancelAnimationFrame(record.frame);
      const frame = requestAnimationFrame(() => fitTableColumns(table,options));
      tableResizeObservers.set(table,{wrapper,observer,frame});
    });
    observer.observe(wrapper);
    tableResizeObservers.set(table,{wrapper,observer,frame:0});
  }

  function fitTableColumns(table, options = {}) {
    if (!(table instanceof Element) || !table.isConnected || table.offsetWidth <= 0) return false;
    const rows = [...table.rows];
    const columnCount = Math.max(0,...rows.map(row => row.cells.length));
    if (!columnCount) return true;
    if (options.layout === "document") {
      const wrapper = table.closest(".markdown-table-wrap"), available = wrapper?.clientWidth || 0;
      const font = parseFloat(getComputedStyle(table).fontSize) || 12;
      const natural = naturalColumnWidths(table,columnCount);
      // Scale with reading type size; ordinary tables fill the sheet, wide ones scroll locally.
      const floors = natural.map(width => Math.min(width,font * 9));
      const weights = natural.map(width => Math.max(font * 4,Math.min(width,font * 28)));
      const floorTotal = floors.reduce((sum,width) => sum + width,0);
      const total = Math.ceil(Math.max(available - 1,floorTotal)), extra = total - floorTotal;
      const demand = weights.reduce((sum,width) => sum + width,0);
      clearTableWidths(table); table.style.tableLayout = "fixed"; table.style.width = `${total}px`;
      let assigned = 0;
      floors.forEach((width,index) => {const column = index === columnCount - 1 ? total - assigned : Math.floor(width + extra * weights[index] / demand);assigned += column;setColumnWidth(table,index,column);});
      table.dataset.tableLayout = "document"; table.dataset.layoutAvailableWidth = String(available);
      observeTableWidth(table,options); return true;
    }
    const targetLines = Math.max(1,Math.floor(number(options.maxLines,DEFAULT_TABLE_MAX_LINES)));
    const limits = {
      minColumn:Math.max(48,number(options.minColumnWidth,DEFAULT_TABLE_MIN_COLUMN_WIDTH)),
      compactCap:Math.max(96,number(options.compactColumnCap,DEFAULT_TABLE_COMPACT_COLUMN_CAP)),
      atomicCap:Math.max(160,number(options.atomicColumnCap,DEFAULT_TABLE_ATOMIC_COLUMN_CAP)),
      proseCap:Math.max(240,number(options.proseColumnCap,DEFAULT_TABLE_PROSE_COLUMN_CAP)),
      totalCap:Math.max(640,number(options.totalWidthCap,DEFAULT_TABLE_TOTAL_WIDTH_CAP))
    };
    const signature = tableLayoutSignature(table,targetLines,limits);
    const cached = tableLayoutCache.get(table);
    const basis = cached?.signature === signature ? cached.basis : contentAwareBasis(table,columnCount,targetLines,limits);
    const wrapper = table.closest(".markdown-table-wrap,.ia-document-table-wrap");
    const availableWidth = Math.max(0,wrapper?.clientWidth || table.parentElement?.clientWidth || 0);
    const widths = resolveContentAwareWidths(basis,availableWidth,limits);
    const unchanged = cached?.signature === signature && cached.widths?.length === widths.length
      && cached.widths.every((width,index) => Math.abs(width - widths[index]) < 1);
    if (!unchanged) {
      clearTableWidths(table);
      table.style.tableLayout = "fixed";
      widths.forEach((width,index) => setColumnWidth(table,index,width));
    }
    tableLayoutCache.set(table,{signature,basis,widths});
    table.dataset.tableLayout = "content-aware";
    table.dataset.maxWrappedLines = String(targetLines);
    table.dataset.idealWidth = String(Math.ceil(widths.reduce((sum,width) => sum + width,0)));
    table.dataset.layoutAvailableWidth = String(Math.round(availableWidth));
    observeTableWidth(table,{...options,maxLines:targetLines});
    return true;
  }

  function fitTables(root = document, options = {}) {
    const apply = () => {
      const selector = ".markdown-table-wrap table,.ia-document-table-wrap table";
      const tables = root?.matches?.(selector)
        ? [root]
        : [...(root?.querySelectorAll?.(selector) || [])];
      tables.forEach(table => fitTableColumns(table,options));
    };
    requestAnimationFrame(apply);
  }

  const api = Object.freeze({escapeHtml,hasTablePipe,splitTableRow,parseTableBlock,renderInline,renderTable,render:renderMarkdown,parseDelimited,renderDelimited,fitTableColumns,fitTables});
  if (typeof module === "object" && module.exports) module.exports = api;
  else window.SafeMarkdown = api;
})();
