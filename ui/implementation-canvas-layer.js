(function (root) {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const MARKERS = Object.freeze({new: "Новая", old: "Старая", changed: "Изменена", attention: "Требует внимания"});
  const pending = new WeakMap();

  function cancelled(signal, host, token) {
    if (!signal?.aborted && pending.get(host) === token) return;
    const error = new Error("Technical canvas render was cancelled."); error.code = "CANCELLED"; throw error;
  }
  function finite(value) { return typeof value === "number" && Number.isFinite(value); }
  function validate(projection, viewport, card) {
    if (projection?.spaceId !== "implementation" || !Array.isArray(projection.capsules) ||
      !Array.isArray(projection.groups) || !Array.isArray(projection.connections) ||
      !finite(viewport?.x) || !finite(viewport?.y) || !finite(viewport?.zoom) ||
      viewport.zoom < 0.05 || viewport.zoom > 8 || !finite(card?.width) || card.width <= 0 ||
      !finite(card?.height) || card.height <= 0) throw new TypeError("Invalid technical canvas render input.");
  }
  function center(item, card) {
    const size = item.size || card;
    return {x: item.position.x + size.width / 2, y: item.position.y + size.height / 2};
  }
  function createGroup(document, group) {
    const element = document.createElement("div");
    element.className = "implementation-canvas-group";
    element.dataset.groupId = group.id;
    element.style.left = `${group.position.x}px`; element.style.top = `${group.position.y}px`;
    element.style.width = `${group.size.width}px`; element.style.height = `${group.size.height}px`;
    const title = document.createElement("span");
    title.className = "implementation-canvas-group-title"; title.textContent = group.title;
    element.append(title);
    return element;
  }
  function createCard(document, capsule, marker, selected, onSelect, onOpenDocument, onOpenOutline) {
    const article = document.createElement("article");
    article.className = `node implementation-canvas-card${selected ? " selected" : ""}${capsule.searchDimmed ? " implementation-search-dimmed" : ""}${capsule.searchMatched ? " implementation-search-matched" : ""}`;
    article.dataset.capsuleId = capsule.id;
    article.style.left = `${capsule.position.x}px`; article.style.top = `${capsule.position.y}px`;
    const button = document.createElement("button");
    button.type = "button"; button.className = "node-head implementation-canvas-card-button";
    button.setAttribute("aria-label", capsule.title);
    const labels = document.createElement("span"); labels.className = "node-labels";
    const title = document.createElement("span"); title.className = "node-title"; title.textContent = capsule.title;
    labels.append(title); button.append(labels);
    if (Object.hasOwn(MARKERS, marker)) {
      const status = document.createElement("span");
      status.className = `implementation-canvas-marker implementation-marker-${marker}`;
      status.textContent = MARKERS[marker]; status.setAttribute("aria-label", MARKERS[marker]);
      root?.CanvasI18n?.bind(status,'im.marker.'+marker);root?.CanvasI18n?.bind(status,'im.marker.'+marker,{attribute:'aria-label'});
      labels.append(status);
    }
    button.addEventListener("click", () => onSelect?.(capsule.id));
    article.append(button);
    const read = document.createElement("button");
    read.type = "button"; read.className = "implementation-canvas-read";
    read.dataset.helpId='realization.document';
    read.textContent = "Читать";
    read.setAttribute("aria-label", `Читать документ: ${capsule.title}`);
    root?.CanvasI18n?.bind(read,'im.read');root?.CanvasI18n?.bind(read,'im.readAccessible',{attribute:'aria-label',args:{title:capsule.title}});
    read.addEventListener("click", () => onOpenDocument?.(capsule));
    article.append(read);
    const expand = document.createElement("button");
    expand.type = "button"; expand.className = "implementation-canvas-expand";
    expand.dataset.helpId='realization.outline';
    expand.textContent = "Оглавление";
    expand.setAttribute("aria-label", `Оглавление: ${capsule.title}`);
    root?.CanvasI18n?.bind(expand,'im.outline');root?.CanvasI18n?.bind(expand,'im.outlineAccessible',{attribute:'aria-label',args:{title:capsule.title}});
    expand.setAttribute("aria-expanded", "false");
    expand.addEventListener("click", () => {
      const expanded = expand.attributes?.["aria-expanded"] === "true" || expand.getAttribute?.("aria-expanded") === "true";
      if (expanded) {
        article.classList.remove("expanded");
        expand.setAttribute("aria-expanded", "false");
        article.querySelector?.(".implementation-canvas-outline")?.remove();
      } else {
        article.classList.add("expanded");
        expand.setAttribute("aria-expanded", "true");
        onOpenOutline?.(capsule, article);
      }
    });
    article.append(expand);
    return article;
  }
  function createConnection(document, link, positions, card) {
    const from = positions.get(link.from.id), to = positions.get(link.to.id);
    if (!from || !to) throw new TypeError("Technical link leaves the visible projection.");
    const a = center(from, card), b = center(to, card);
    const path = document.createElementNS(SVG, "path");
    path.classList.add("implementation-canvas-connection");
    path.setAttribute("d", `M ${a.x} ${a.y} L ${b.x} ${b.y}`);
    path.dataset.connectionId = link.id;
    return path;
  }
  async function renderImplementationCanvas({host, projection, viewport, card = {width: 336, height: 52},
    markers = new Map(), selectedCapsuleId = null, onSelect = null, onOpenDocument = null,
    onOpenOutline = null, signal = null,
    nextFrame = () => new Promise(resolve => root?.requestAnimationFrame ? root.requestAnimationFrame(resolve) : setTimeout(resolve, 0))} = {}) {
    if (!host?.ownerDocument?.createElement || typeof host.replaceChildren !== "function" ||
      !(markers instanceof Map) || onSelect !== null && typeof onSelect !== "function" ||
      onOpenDocument !== null && typeof onOpenDocument !== "function" ||
      onOpenOutline !== null && typeof onOpenOutline !== "function" ||
      typeof nextFrame !== "function") throw new TypeError("Invalid technical canvas host.");
    validate(projection, viewport, card);
    const token = {};
    pending.set(host, token);
    const document = host.ownerDocument;
    const scene = document.createElement("div"); scene.className = "implementation-canvas-scene";
    scene.style.transform = `translate(${viewport.x}px,${viewport.y}px) scale(${viewport.zoom})`;
    const links = document.createElementNS(SVG, "svg"); links.classList.add("implementation-canvas-links");
    links.setAttribute("aria-hidden", "true");
    scene.append(links);
    const positions = new Map([...projection.groups, ...projection.capsules].map(item => [item.id, item]));
    for (let index = 0; index < projection.groups.length; index += 1) {
      cancelled(signal, host, token);
      const group = projection.groups[index];
      if (!finite(group.position?.x) || !finite(group.position?.y) || !finite(group.size?.width) ||
        group.size.width <= 0 || !finite(group.size?.height) || group.size.height <= 0)
        throw new TypeError("Invalid technical group geometry.");
      scene.append(createGroup(document, group));
      if ((index + 1) % 100 === 0) await nextFrame();
    }
    for (let index = 0; index < projection.connections.length; index += 1) {
      cancelled(signal, host, token);
      links.append(createConnection(document, projection.connections[index], positions, card));
      if ((index + 1) % 200 === 0) await nextFrame();
    }
    for (let index = 0; index < projection.capsules.length; index += 1) {
      cancelled(signal, host, token);
      const capsule = projection.capsules[index];
      if (!finite(capsule.position?.x) || !finite(capsule.position?.y))
        throw new TypeError("Invalid technical capsule geometry.");
      scene.append(createCard(document, capsule, markers.get(capsule.id), capsule.id === selectedCapsuleId, onSelect, onOpenDocument, onOpenOutline));
      if ((index + 1) % 100 === 0) await nextFrame();
    }
    cancelled(signal, host, token);
    if (projection.capsules.length) host.replaceChildren(scene);
    else {
      const empty = document.createElement("p");
      empty.className = "implementation-canvas-empty";
      empty.textContent = projection.lifecycle === "absent" ? "Реализация ещё не обновлялась" : "На полотне нет капсул";
      root?.CanvasI18n?.bind(empty,projection.lifecycle==='absent'?'im.canvasAbsent':'im.canvasEmpty');
      host.replaceChildren(scene, empty);
    }
    return {capsules: projection.capsules.length, groups: projection.groups.length, connections: projection.connections.length};
  }

  const exported = {renderImplementationCanvas};
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.ImplementationCanvasLayer = exported;
})(typeof window === "undefined" ? null : window);
