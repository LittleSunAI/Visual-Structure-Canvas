(function (root) {
  "use strict";

  const MIN_ZOOM = 0.05;
  const MAX_ZOOM = 1.7;

  function finite(value) { return typeof value === "number" && Number.isFinite(value); }
  function validViewport(viewport) {
    return viewport && finite(viewport.x) && finite(viewport.y) && finite(viewport.zoom) &&
      viewport.zoom >= MIN_ZOOM && viewport.zoom <= 8;
  }
  function size(value) { return value && finite(value.width) && value.width > 0 && finite(value.height) && value.height > 0; }
  function inset(value) {
    return value && [value.top, value.right, value.bottom, value.left].every(number => finite(number) && number >= 0);
  }
  function clamp(value) { return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value)); }

  // The input is the *visible* projection. Hidden capsules do not affect fit.
  function fitVisibleImplementation(capsules, {screen, card, safeInset = {top: 0, right: 0, bottom: 0, left: 0}, padding = 32,
    maxZoom = MAX_ZOOM} = {}) {
    if (!Array.isArray(capsules) || !size(screen) || !size(card) || !inset(safeInset) || !finite(padding) || padding < 0 ||
      !finite(maxZoom) || maxZoom < MIN_ZOOM || maxZoom > MAX_ZOOM)
      throw new TypeError("Invalid technical fit geometry.");
    if (!capsules.length) return null;
    const availableWidth = screen.width - safeInset.left - safeInset.right;
    const availableHeight = screen.height - safeInset.top - safeInset.bottom;
    if (availableWidth <= 0 || availableHeight <= 0) throw new TypeError("Technical viewport has no visible area.");
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const capsule of capsules) {
      const {x, y} = capsule?.position || {};
      if (!finite(x) || !finite(y)) throw new TypeError("Invalid technical capsule position.");
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + card.width); maxY = Math.max(maxY, y + card.height);
    }
    const width = maxX - minX + padding * 2, height = maxY - minY + padding * 2;
    if (!finite(width) || !finite(height)) throw new TypeError("Technical bounds exceed finite geometry.");
    const zoom = clamp(Math.min(maxZoom, availableWidth / width, availableHeight / height));
    return {x: safeInset.left + availableWidth / 2 - (minX + maxX) / 2 * zoom,
      y: safeInset.top + availableHeight / 2 - (minY + maxY) / 2 * zoom, zoom};
  }

  function zoomImplementation(viewport, factor, anchor) {
    if (!validViewport(viewport) || !finite(factor) || factor <= 0 || !finite(anchor?.x) || !finite(anchor?.y))
      throw new TypeError("Invalid technical zoom.");
    const zoom = clamp(viewport.zoom * factor);
    return {x: anchor.x - (anchor.x - viewport.x) / viewport.zoom * zoom,
      y: anchor.y - (anchor.y - viewport.y) / viewport.zoom * zoom, zoom};
  }

  function panImplementation(viewport, delta) {
    if (!validViewport(viewport) || !finite(delta?.x) || !finite(delta?.y))
      throw new TypeError("Invalid technical pan.");
    return {x: viewport.x + delta.x, y: viewport.y + delta.y, zoom: viewport.zoom};
  }

  function centerImplementationCapsule(capsule, viewport, {screen, card,
    safeInset = {top: 0, right: 0, bottom: 0, left: 0}} = {}) {
    if (!validViewport(viewport) || !size(screen) || !size(card) || !inset(safeInset) ||
      !finite(capsule?.position?.x) || !finite(capsule?.position?.y))
      throw new TypeError("Invalid technical capsule focus geometry.");
    const availableWidth = screen.width - safeInset.left - safeInset.right;
    const availableHeight = screen.height - safeInset.top - safeInset.bottom;
    if (availableWidth <= 0 || availableHeight <= 0) throw new TypeError("Technical viewport has no visible area.");
    const bounds = capsule.size || card;
    if (!size(bounds)) throw new TypeError("Invalid technical capsule size.");
    return {x: safeInset.left + availableWidth / 2 - (capsule.position.x + bounds.width / 2) * viewport.zoom,
      y: safeInset.top + availableHeight / 2 - (capsule.position.y + bounds.height / 2) * viewport.zoom,
      zoom: viewport.zoom};
  }

  const exported = {fitVisibleImplementation, zoomImplementation, panImplementation, centerImplementationCapsule};
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.ImplementationViewport = exported;
})(typeof window === "undefined" ? null : window);
