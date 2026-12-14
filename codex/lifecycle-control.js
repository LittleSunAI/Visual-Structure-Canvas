"use strict";

const MARKERS = Object.freeze({
  start: "<canvas-lifecycle>start</canvas-lifecycle>",
  continue: "<canvas-lifecycle>continue</canvas-lifecycle>",
  restart: "<canvas-lifecycle>restart</canvas-lifecycle>"
});

const VISIBLE_TEXT = Object.freeze({
  start: "Начинаю новую управляемую задачу.",
  continue: "Продолжаю текущую задачу с сохранённого места.",
  restart: "Начинаю текущую задачу заново новым проходом."
});

function parseLifecycleMarker(value) {
  const text = String(value || "").trim().toLowerCase();
  return Object.entries(MARKERS).find(([, marker]) => marker === text)?.[0] || null;
}

function lifecycleVisibleText(kind) {
  return VISIBLE_TEXT[kind] || "Передаю запрос управляемому workflow Canvas.";
}

module.exports = {MARKERS, parseLifecycleMarker, lifecycleVisibleText};
