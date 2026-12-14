(function (root) {
  "use strict";

  function install({appShell, document, controls, onZoomIn, onZoomOut, onFit} = {}) {
    if (!appShell?.classList || !document?.addEventListener || !controls ||
      typeof onZoomIn !== "function" || typeof onZoomOut !== "function" || typeof onFit !== "function")
      throw new TypeError("Invalid implementation input boundary.");
    const active = () => appShell.classList.contains("implementation-space-mode") &&
      !appShell.classList.contains("code-map-mode");
    const listeners = [];
    const listen = (target, name, handler) => {
      if (!target?.addEventListener) throw new TypeError("Missing implementation input control.");
      const options = {capture: true};
      target.addEventListener(name, handler, options);
      listeners.push(() => target.removeEventListener(name, handler, options));
    };
    const capture = action => event => {
      if (!active()) return;
      event.preventDefault(); event.stopImmediatePropagation();
      action?.();
    };
    listen(controls.zoomIn, "click", capture(onZoomIn));
    listen(controls.zoomOut, "click", capture(onZoomOut));
    listen(controls.fit, "click", capture(onFit));
    if (controls.reset) listen(controls.reset, "click", capture(null));
    listen(document, "keydown", event => {
      if (!active() || !["Delete", "Backspace"].includes(event.key)) return;
      const target = event.target;
      if(root?.CanvasUiKit?.isInteractive(target))return;
      if (target?.isContentEditable || target?.closest?.("input,textarea,select,[contenteditable='true'],#codexChatPanel,.capsule-reader,.modal[open]")) return;
      event.preventDefault(); event.stopImmediatePropagation();
    });
    return () => { for (const remove of listeners.reverse()) remove(); };
  }

  const exported = {installImplementationInputIsolation: install};
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.ImplementationInputIsolation = exported;
})(typeof window === "undefined" ? null : window);
