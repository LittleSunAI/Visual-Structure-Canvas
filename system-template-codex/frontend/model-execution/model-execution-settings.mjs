import {
  MODELS,
  ModelExecutionStore,
  REASONING,
} from "./store.mjs";

const ROLE_DESCRIPTIONS = {
  task_intake: "Фиксирует цель, границы, источники и противоречия.",
  requirements_analysis: "Структурирует требования, критерии, gaps и decisions.",
  context_inventory: "Находит релевантные файлы, symbols, configs и tests.",
  context_analysis: "Строит execution, dependency и data-flow map.",
  context_completeness: "Независимо проверяет полноту критического контекста.",
  decision_owner: "Фиксирует техническое и архитектурное решение.",
  change_planning: "Создаёт точные file, step и verification packets.",
  mechanical_implementation: "Выполняет точные повторяемые изменения.",
  standard_implementation: "Выполняет обычную связанную многофайловую работу.",
  complex_implementation: "Выполняет критическую и архитектурную реализацию.",
  test_analysis: "Запускает проверки и классифицирует реальные failures.",
  technical_review: "Проверяет contract, diff, regression, tests и scope.",
  adversarial_review: "Ищет обходы, слабые предположения и пропущенные cases.",
  visual_review: "Проверяет реальные изображения, states и viewports.",
  final_verification: "Проверяет locks, routes, evidence и каждый критерий.",
};

const option = (value, selected) =>
  `<option value="${value}" ${value === selected ? "selected" : ""}>${
    value[0].toUpperCase() + value.slice(1)
  }</option>`;

export class ModelExecutionSettings extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.store = new ModelExecutionStore();
    this.api = null;
  }

  async connect(api) {
    this.api = api;
    const [templates, profiles, effective] = await Promise.all([
      api.get("/api/model-execution/templates"),
      api.get("/api/model-execution/profiles"),
      api.get("/api/model-execution/effective"),
    ]);
    this.store.load({ templates, profiles, effective });
    this.render();
  }

  render() {
    const draft = this.store.draft;
    if (!draft) return;
    const chatOnly = draft.execution_mode === "current-chat-only";
    const roleRows = Object.entries(draft.roles).map(([role, pair]) => `
      <tr>
        <th scope="row">${role}</th>
        <td><select data-role="${role}" data-field="model" ${
          chatOnly || draft.profile_id ? "disabled" : ""
        } aria-label="${role}: модель">${
          MODELS.map((value) => option(value, pair.model)).join("")
        }</select></td>
        <td><select data-role="${role}" data-field="reasoning" ${
          chatOnly || draft.profile_id ? "disabled" : ""
        } aria-label="${role}: reasoning">${
          REASONING.map((value) => option(value, pair.reasoning)).join("")
        }</select></td>
        <td><button class="description" data-description="${role}"
          title="${ROLE_DESCRIPTIONS[role] ?? role}"
          aria-label="${ROLE_DESCRIPTIONS[role] ?? `Описание роли ${role}`}">?</button></td>
      </tr>`).join("");
    this.shadowRoot.innerHTML = `
      <style>
        :host { display:block; font:14px system-ui; color:#202124; }
        fieldset { border:1px solid #d7dbe0; border-radius:10px; margin:12px 0; }
        .templates { display:flex; gap:8px; flex-wrap:wrap; }
        button, select, input { min-height:36px; }
        table { width:100%; border-collapse:collapse; }
        th, td { padding:7px; text-align:left; border-bottom:1px solid #eceff2; }
        .actions { display:flex; gap:8px; flex-wrap:wrap; }
        .status { padding:10px; background:#f3f6fa; border-radius:8px; }
        [hidden] { display:none !important; }
      </style>
      <h2>Модели и выполнение</h2>
      <label>
        <input id="chat-only" type="checkbox" ${chatOnly ? "checked" : ""}>
        Использовать только модель текущего чата Codex
      </label>
      <p class="status" role="status">${
        chatOnly
          ? "Модель и Reasoning управляются текущим чатом Codex."
          : `Активный профиль: ${draft.label}`
      }</p>
      <fieldset ${chatOnly ? "disabled" : ""}>
        <legend>Шаблон</legend>
        <div class="templates">${
          Object.entries(this.store.templates).map(([id, value]) =>
            `<button data-template="${id}" aria-pressed="${
              draft.profile_id === value.id
            }">${value.name}</button>`
          ).join("")
        }
        <button id="edit-custom">Свой / Изменить как свой</button></div>
      </fieldset>
      <fieldset ${chatOnly ? "disabled" : ""}>
        <legend>Роли</legend>
        <table>
          <thead><tr><th>Этап</th><th>Модель</th><th>Reasoning</th>
            <th>Описание</th></tr></thead>
          <tbody>${roleRows}</tbody>
        </table>
      </fieldset>
      <fieldset ${chatOnly ? "disabled" : ""}>
        <legend>Автоматическое повышение</legend>
        <label><input id="escalation" type="checkbox" ${
          draft.escalation.enabled ? "checked" : ""
        }> Автоматически повышать модель, если исполнитель не может продолжить</label>
        <label>Максимум до <select id="ceiling" ${
          draft.escalation.enabled ? "" : "disabled"
        }>${MODELS.map((value) =>
          option(value, draft.escalation.ceiling)).join("")}</select></label>
        <label>Максимум повышений <select id="max-hops" ${
          draft.escalation.enabled ? "" : "disabled"
        }>${[0, 1, 2].map((value) =>
          `<option value="${value}" ${
            value === draft.escalation.max_hops ? "selected" : ""
          }>${value}</option>`).join("")}</select></label>
      </fieldset>
      <fieldset>
        <legend>Применить к</legend>
        <select id="scope">
          <option value="project">Проекту</option>
          <option value="task-type">Типу задач</option>
          <option value="task">Текущей TASK</option>
        </select>
        <input id="target" placeholder="Тип или TASK-XXX" hidden>
      </fieldset>
      <div class="actions">
        <button id="save">Сохранить как профиль</button>
        <button id="apply">Применить</button>
        <button id="cancel">Отменить изменения</button>
        <button id="reset">Использовать настройку более высокого уровня</button>
      </div>`;
    this.bind();
  }

  bind() {
    const root = this.shadowRoot;
    root.querySelector("#chat-only").onchange = (event) => {
      this.store.setMode(event.target.checked);
      this.render();
    };
    root.querySelectorAll("[data-template]").forEach((button) => {
      button.onclick = () => {
        this.store.selectTemplate(button.dataset.template);
        this.render();
      };
    });
    root.querySelector("#edit-custom").onclick = () => {
      this.store.editAsCustom();
      this.render();
    };
    root.querySelectorAll("[data-role]").forEach((select) => {
      select.onchange = () => {
        this.store.editRole(
          select.dataset.role,
          select.dataset.field,
          select.value,
        );
        this.render();
      };
    });
    root.querySelector("#escalation").onchange = (event) => {
      this.store.setEscalation({ enabled: event.target.checked });
      this.render();
    };
    root.querySelector("#ceiling").onchange = (event) =>
      this.store.setEscalation({ ceiling: event.target.value });
    root.querySelector("#max-hops").onchange = (event) =>
      this.store.setEscalation({ max_hops: Number(event.target.value) });
    root.querySelector("#scope").onchange = (event) => {
      const target = root.querySelector("#target");
      target.hidden = event.target.value === "project";
      this.store.setScope(event.target.value, target.value || null);
    };
    root.querySelector("#target").oninput = (event) =>
      this.store.setScope(root.querySelector("#scope").value, event.target.value);
    root.querySelector("#cancel").onclick = () => {
      this.store.cancel();
      this.render();
    };
    root.querySelector("#save").onclick = () =>
      this.dispatchEvent(new CustomEvent("save-profile-requested", {
        bubbles: true,
        composed: true,
        detail: { roles: structuredClone(this.store.draft.roles) },
      }));
    root.querySelector("#apply").onclick = () => this.previewAndApply(false);
    root.querySelector("#reset").onclick = () => this.previewAndApply(true);
  }

  async previewAndApply(reset) {
    const preview = await this.api.post(
      "/api/model-execution/preview",
      this.store.previewPayload({ reset }),
    );
    this.dispatchEvent(new CustomEvent("model-execution-preview", {
      bubbles: true,
      composed: true,
      detail: preview,
    }));
    if (!globalThis.confirm?.("Применить показанные изменения?")) return;
    const result = await this.api.post(
      "/api/model-execution/apply",
      { plan_id: preview.plan_id },
    );
    this.store.commit(result.effective);
    this.render();
  }
}

if (globalThis.customElements && !customElements.get("model-execution-settings")) {
  customElements.define("model-execution-settings", ModelExecutionSettings);
}
