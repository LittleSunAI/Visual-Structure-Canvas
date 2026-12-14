(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CanvasFolderLayout = api;
})(typeof globalThis === "undefined" ? this : globalThis, function() {
  "use strict";
  // Shared folder-canvas geometry. Card size is fixed; group width chooses how
  // many columns fit. A bounded viewport renders only its visible rows.
  function grid(count, {width, height = Infinity, card, padding = 22, gapX = 18, gapY = 18, header = 34, columns = "auto", maxColumns = 8} = {}) {
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(width) || width <= 0 || !(height > 0)
      || !card || ![card.width, card.height].every(value => Number.isFinite(value) && value > 0)
      || ![padding, gapX, gapY, header].every(value => Number.isFinite(value) && value >= 0)
      || !Number.isSafeInteger(maxColumns) || maxColumns < 1) throw new TypeError("Invalid folder canvas geometry.");
    const requested = Number(columns), fixed = Number.isFinite(requested) && requested > 0;
    const fitted = Math.floor((width - padding * 2 + gapX) / (card.width + gapX));
    const columnCount = Math.max(1, Math.min(count || 1, fixed ? Math.min(maxColumns, Math.floor(requested)) : fitted));
    const rows = count ? Math.ceil(count / columnCount) : 0, strideY = card.height + gapY;
    const requiredWidth = padding * 2 + columnCount * card.width + (columnCount - 1) * gapX;
    const requiredHeight = header + padding * 2 + rows * card.height + Math.max(0, rows - 1) * gapY;
    const point = index => {
      if (!Number.isSafeInteger(index) || index < 0 || index >= count) throw new TypeError("Invalid folder item index.");
      return {x: padding + index % columnCount * (card.width + gapX), y: header + padding + Math.floor(index / columnCount) * strideY};
    };
    const visible = (scrollTop = 0, overscan = 1) => {
      if (!Number.isFinite(scrollTop) || scrollTop < 0 || !Number.isSafeInteger(overscan) || overscan < 0) throw new TypeError("Invalid folder viewport.");
      const firstRow = Math.max(0, Math.floor((scrollTop - header - padding) / strideY) - overscan);
      const lastRow = height === Infinity ? rows : Math.min(rows, Math.ceil((scrollTop + height - header - padding) / strideY) + overscan);
      return {start: Math.min(count, firstRow * columnCount), end: Math.min(count, Math.max(firstRow, lastRow) * columnCount)};
    };
    return {columns: columnCount, rows, requiredWidth, requiredHeight, point, visible};
  }
  return {grid};
});
