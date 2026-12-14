(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ContentFragmentLocator = api;
})(typeof globalThis === "undefined" ? this : globalThis, function() {
  "use strict";
  function occurrences(text, quote) {
    const result = []; if (!quote) return result;
    for (let from = 0; from <= text.length;) {const start = text.indexOf(quote, from); if (start < 0) break; result.push(start); from = start + 1;}
    return result;
  }
  function locate({sourceText, displayText, start, end, sourceVersion}) {
    if (typeof sourceText !== "string" || typeof displayText !== "string" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > displayText.length || end <= start) return {status: "empty"};
    const quote = displayText.slice(start, end);
    let sourceStart = start, sourceEnd = end;
    if (sourceText !== displayText) {
      // Map only the simple paragraph/ATX-heading subset of SafeMarkdown.
      // Equal occurrence counts alone cannot prove the source of a quotation.
      if (/[<>&`\[\]*_~|\\\u0000]/u.test(sourceText)) return {status: "ambiguous", quote, sourceVersion};
      const positions = [], visible = []; let offset = 0;
      for (const chunk of sourceText.match(/[^\r\n]*(?:\r\n|\r|\n|$)/gu) || []) {
        const line = chunk.replace(/[\r\n]+$/u, "");
        if (/^\s*(?:[-+]\s|\d+[.)]\s|>)/u.test(line) || /^\s*-{3,}\s*$/u.test(line)) return {status: "ambiguous", quote, sourceVersion};
        if (line.trim()) {
          const heading = line.match(/^\s*#{1,6}\s+(.+)$/u), text = heading ? heading[1] : line, prefix = line.length - text.length;
          for (let index = 0; index < text.length; index++) {visible.push(text[index]); positions.push(offset + prefix + index);}
        }
        offset += chunk.length;
      }
      if (visible.join("") !== displayText) return {status: "ambiguous", quote, sourceVersion};
      sourceStart = positions[start]; sourceEnd = positions[end - 1] + 1;
      if (sourceText.slice(sourceStart, sourceEnd) !== quote) return {status: "ambiguous", quote, sourceVersion};
    }
    return {status: "located", quote, sourceVersion, locator: {kind: "utf16", start: sourceStart, end: sourceEnd}};
  }
  function validate(sourceText, scope, sourceVersion) {
    if (scope.sourceVersion !== sourceVersion) throw Object.assign(Error("Материал изменился после выбора фрагмента. Откройте текущую версию."), {code: "CONTENT_SOURCE_CHANGED"});
    const locator = scope.locator;
    if (typeof sourceText !== "string" || locator?.kind !== "utf16" || !Number.isSafeInteger(locator.start) || !Number.isSafeInteger(locator.end) || locator.start < 0 || locator.end <= locator.start || locator.end > sourceText.length || typeof scope.quote !== "string" || sourceText.slice(locator.start, locator.end) !== scope.quote) {
      throw Object.assign(Error("Выбранный фрагмент не соответствует прочитанному материалу."), {code: "CONTENT_FRAGMENT_CHANGED"});
    }
    return true;
  }
  return {locate, validate, occurrences};
});
