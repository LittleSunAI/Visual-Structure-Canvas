(function(root, factory) {
  const api = factory(); if (typeof module === "object" && module.exports) module.exports = api; else root.ContentDocumentLayout = api;
})(typeof globalThis === "undefined" ? this : globalThis, function() {
  "use strict";
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
  const panel = (model, side) => model[side + "Open"] ? model[side + "Width"] : 0;
  function fit(value = {}, viewport = 1280) {
    const result = {...value, documentWidth: clamp(finite(value.documentWidth, 620), 300, 900), leftWidth: clamp(finite(value.leftWidth, 220), 150, 400), rightWidth: clamp(finite(value.rightWidth, 260), 150, 400), leftOpen: value.leftOpen !== false, rightOpen: value.rightOpen !== false, offset: finite(value.offset, 0)};
    const available = Math.max(300, finite(viewport, 1280) - 32);
    if (available < 300 + panel(result, "left") + panel(result, "right")) result.leftOpen = false;
    if (available < 300 + panel(result, "right")) result.rightOpen = false;
    result.documentWidth = clamp(result.documentWidth, 300, Math.min(900, available - panel(result, "left") - panel(result, "right")));
    const spare = available - result.documentWidth - panel(result, "left") - panel(result, "right"); result.offset = clamp(result.offset, -spare / 2, spare / 2);
    return result;
  }
  function resize(value, target, delta, viewport) {
    const result = fit(value, viewport), available = Math.max(300, finite(viewport, 1280) - 32), change = finite(delta, 0);
    if (target === "document-left" || target === "document-right") {
      const before = result.documentWidth, sign = target === "document-left" ? -1 : 1;
      result.documentWidth = clamp(before + sign * change, 300, Math.min(900, available - panel(result, "left") - panel(result, "right")));
      result.offset += sign * (result.documentWidth - before) / 2;
    } else if (target === "left-panel" || target === "right-panel") {
      const side = target === "left-panel" ? "left" : "right", other = side === "left" ? "right" : "left", sign = side === "left" ? -1 : 1, before = result[side + "Width"];
      if (result[side + "Open"]) {
        result[side + "Width"] = clamp(before + sign * change, 150, Math.min(400, available - result.documentWidth - panel(result, other)));
        result.offset += sign * (result[side + "Width"] - before) / 2;
      }
    }
    return fit(result, viewport);
  }
  function positions(value, viewport) {
    const model = fit(value, viewport), total = model.documentWidth + panel(model, "left") + panel(model, "right"), left = viewport / 2 - total / 2 + model.offset;
    return {frameLeft: left, documentLeft: left + panel(model, "left"), documentRight: left + panel(model, "left") + model.documentWidth, frameRight: left + total};
  }
  return {fit, resize, positions};
});
