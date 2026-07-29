import { ProjectLifecycleStore } from "./store.mjs";

const STATUS_TEXT = {
  EMPTY_PROJECT: "Пустая папка — можно установить систему",
  PRODUCT_ONLY: "Проект без Agent Dev System",
  PARTIAL_CONTROL_PLANE: "Неполная установка",
  INSTALLED_HEALTHY: "Система установлена и исправна",
  INSTALLED_UPDATE_AVAILABLE: "Доступно обновление",
  INSTALLED_MODIFIED: "Управляющие файлы изменены",
  INSTALLED_DAMAGED: "Установка повреждена",
  INSTALL_CONFLICT: "Обнаружен конфликт установки",
  READ_ONLY: "Только чтение",
  UNSAFE_PATH: "Небезопасный путь",
};

export class ProjectManagement extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.store = new ProjectLifecycleStore({
      post: async (path, body) => this.#request("POST", path, body),
    });
  }

  connectedCallback() {
    this.render();
  }

  set api(value) {
    this.store = new ProjectLifecycleStore(value);
    this.render();
  }

  async selectProject(folder) {
    await this.store.inspect(folder);
    this.render();
  }

  async #request(method, path, body) {
    return new Promise((resolve, reject) => {
      this.dispatchEvent(new CustomEvent("lifecycle-api-request", {
        bubbles: true,
        composed: true,
        detail: { method, path, body, resolve, reject },
      }));
    });
  }

  #emitFolderPicker() {
    this.dispatchEvent(new CustomEvent("project-folder-requested", {
      bubbles: true,
      composed: true,
    }));
  }

  async #open(readOnly) {
    const folder = this.store.state.project?.canonical_path;
    if (!folder) return;
    await this.store.open(folder, readOnly);
    this.render();
  }

  async #preview(action) {
    const request = {};
    if (action === "task-cleanup") {
      request.task_id = this.shadowRoot.querySelector("#task")?.value ?? "";
      request.task_incarnation_id =
        this.shadowRoot.querySelector("#incarnation")?.value ?? "";
      request.reason = this.shadowRoot.querySelector("#reason")?.value ?? "user-request";
      request.create_new_task =
        this.shadowRoot.querySelector("#create-task")?.checked ?? false;
      request.restore_product_baseline =
        this.shadowRoot.querySelector("#restore-baseline")?.checked ?? false;
      request.new_task_title =
        this.shadowRoot.querySelector("#task-title")?.value ?? "";
    }
    if (action === "workflow-reset") {
      const expected = this.store.state.project?.project_display_name ?? "";
      const confirmation = this.shadowRoot.querySelector("#confirmation")?.value ?? "";
      if (confirmation !== expected && confirmation !== "НАЧАТЬ ЧИСТЫЙ ЦИКЛ") {
        this.store.state.error = "Введите имя проекта или фразу подтверждения.";
        this.render();
        return;
      }
      request.preserve_settings =
        this.shadowRoot.querySelector("#preserve-settings")?.checked ?? true;
      request.create_new_spec =
        this.shadowRoot.querySelector("#create-spec")?.checked ?? false;
      request.create_new_task =
        this.shadowRoot.querySelector("#reset-create-task")?.checked ?? false;
      request.link_new_task_to_new_spec =
        this.shadowRoot.querySelector("#link-new")?.checked ?? false;
    }
    try {
      await this.store.preview(action, request);
    } finally {
      this.render();
    }
  }

  async #apply() {
    try {
      await this.store.apply();
      const folder = this.store.state.project?.canonical_path;
      if (folder) await this.store.open(folder, this.store.state.readOnly);
    } finally {
      this.render();
    }
  }

  render() {
    const { project, readOnly, preview, error, history } = this.store.state;
    const status = project?.status ?? "Проект не выбран";
    const ops = preview?.operations ?? [];
    const conflicts = preview?.conflicts ?? [];
    const currentTask = project?.active_task_details?.find(
      item => item.task_id === project.session?.active_task_id
    );
    const canInstall = ["EMPTY_PROJECT", "PRODUCT_ONLY"].includes(status);
    const canRepair = [
      "PARTIAL_CONTROL_PLANE", "INSTALLED_MODIFIED", "INSTALLED_DAMAGED",
    ].includes(status);
    const canUpdate = status === "INSTALLED_UPDATE_AVAILABLE";
    this.shadowRoot.innerHTML = `
      <style>
        :host { display:block; color:#172033; font:14px/1.45 system-ui,sans-serif; }
        .shell { max-width:980px; margin:auto; padding:24px; background:#f6f8fc; }
        .card,.dialog { background:white; border:1px solid #d9dfeb; border-radius:14px;
          box-shadow:0 6px 22px #25385812; padding:20px; margin-bottom:16px; }
        h2,h3 { margin:0 0 12px; } .status { display:inline-block; border-radius:999px;
          background:#e8f0ff; color:#174ea6; padding:5px 10px; font-weight:650; }
        .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr));
          gap:10px; margin:16px 0; } .field { color:#596579; }
        .field b { display:block; color:#172033; overflow-wrap:anywhere; }
        button { border:0; border-radius:9px; padding:10px 13px; cursor:pointer;
          background:#e9edf5; color:#182238; font-weight:650; margin:3px; }
        button.primary { background:#2563eb; color:white; }
        button.danger { background:#a61b1b; color:white; }
        button:disabled { opacity:.45; cursor:not-allowed; }
        input,select { box-sizing:border-box; width:100%; padding:9px; margin:5px 0 10px;
          border:1px solid #cbd3e1; border-radius:8px; }
        label.check { display:block; margin:8px 0; }
        label.check input { width:auto; margin-right:7px; }
        ul { max-height:220px; overflow:auto; padding-left:22px; }
        .error { color:#a61b1b; font-weight:650; }
        .muted { color:#667085; } code { overflow-wrap:anywhere; }
      </style>
      <section class="shell" aria-label="Управление проектом">
        <div class="card">
          <h2>Проект → Управление проектом</h2>
          <button id="choose" class="primary">Выбрать папку проекта</button>
          ${project ? `
            <p><span class="status">${STATUS_TEXT[status] ?? status}</span></p>
            <div class="grid">
              <div class="field">Папка<b>${project.canonical_path ?? "—"}</b></div>
              <div class="field">Git root<b>${project.git_root ?? "не найден"}</b></div>
              <div class="field">Версия<b>${project.installed_version ?? "не установлена"}</b></div>
              <div class="field">Session<b>${project.session?.session_id ?? "чистый шаблон"}</b></div>
              <div class="field">Generation<b>${project.session?.generation ?? 0}</b></div>
              <div class="field">Active TASK/SPEC<b>${[
                ...(project.active_tasks ?? []), ...(project.active_specs ?? [])
              ].join(", ") || "нет"}</b></div>
            </div>
            <button id="open">Открыть</button>
            <button id="readonly">Открыть только для просмотра</button>
          ` : `<p class="muted">Выбор папки запускает только read-only inspection.</p>`}
        </div>
        ${project ? `
        <div class="card">
          <h3>Система</h3>
          <button data-action="install" ${readOnly || !canInstall ? "disabled" : ""}>Install</button>
          <button data-action="repair" ${readOnly || !canRepair ? "disabled" : ""}>Восстановить Agent Dev System</button>
          <button data-action="update" ${readOnly || !canUpdate ? "disabled" : ""}>Update</button>
          <p class="muted">Меняются только managed system files; product files не входят в операцию.</p>
        </div>
        <div class="card">
          <h3>Подготовить к новой TASK</h3>
          <label>Текущая TASK<input id="task" value="${project.session?.active_task_id ?? ""}"></label>
          <label>Task incarnation<input id="incarnation" placeholder="UUID текущей TASK"></label>
          <label>Причина<select id="reason">
            <option value="user-request">Другая причина</option>
            <option value="cancelled">Отменена</option>
            <option value="superseded">Заменена новой задачей</option>
            <option value="invalid">Сделана неправильно</option>
            <option value="completed-confirmed">Завершена и подтверждена</option>
          </select></label>
          <label class="check"><input id="create-task" type="checkbox" checked>Создать новую TASK</label>
          ${currentTask?.baseline_valid ? `
          <label class="check"><input id="restore-baseline" type="checkbox">Восстановить продуктовые файлы по verified baseline${currentTask.restore_ready ? "" : " (Preview проверит result proof)"}</label>
          ` : ""}
          <label>Название новой TASK<input id="task-title" value="Новая TASK"></label>
          <button data-action="task-cleanup" ${readOnly ? "disabled" : ""}>Показать Preview</button>
        </div>
        <div class="card">
          <h3>Начать чистый рабочий цикл</h3>
          <label class="check"><input id="preserve-settings" type="checkbox" checked>Сохранить настройки проекта</label>
          <label class="check"><input id="create-spec" type="checkbox">Создать новый пустой SPEC</label>
          <label class="check"><input id="reset-create-task" type="checkbox">Создать новую пустую TASK</label>
          <label class="check"><input id="link-new" type="checkbox">Связать новые SPEC и TASK</label>
          <label>Подтверждение<input id="confirmation" placeholder="${project.project_display_name ?? ""}"></label>
          <button class="danger" data-action="workflow-reset" ${readOnly ? "disabled" : ""}>Показать Preview reset</button>
        </div>` : ""}
        ${project && history.length ? `
          <div class="card">
            <h3>История операций</h3>
            <ul>${history.map(item => `<li><code>${item.transaction_id ?? "—"}</code> · ${item.action ?? "—"} · ${item.status ?? "—"} · backup: <code>${item.backup ?? "—"}</code>${item.rollback_available ? " · rollback доступен" : ""}</li>`).join("")}</ul>
          </div>
        ` : ""}
        ${preview ? `
          <div class="dialog" role="dialog" aria-label="Lifecycle Preview">
            <h3>Preview: ${preview.action}</h3>
            <p>Plan <code>${preview.plan_id}</code></p>
            <p>Изменений: ${ops.length}; конфликтов: ${conflicts.length}</p>
            ${preview.restart_required ? `<p class="error">После Update потребуется перезапуск Codex extension.</p>` : ""}
            <ul>${ops.map(op => `<li>${op.op}: <code>${op.path ?? op.source}</code></li>`).join("")}</ul>
            ${conflicts.length ? `<p class="error">${conflicts.map(x => x.code).join(", ")}</p>` : ""}
            <button id="apply" class="primary" ${this.store.canApply() ? "" : "disabled"}>Apply</button>
            <button id="cancel">Отмена</button>
          </div>
        ` : ""}
        ${error ? `<p class="error" role="alert">${error}</p>` : ""}
      </section>`;
    this.shadowRoot.querySelector("#choose")?.addEventListener("click", () => this.#emitFolderPicker());
    this.shadowRoot.querySelector("#open")?.addEventListener("click", () => this.#open(false));
    this.shadowRoot.querySelector("#readonly")?.addEventListener("click", () => this.#open(true));
    this.shadowRoot.querySelectorAll("[data-action]").forEach(button => {
      button.addEventListener("click", () => this.#preview(button.dataset.action));
    });
    this.shadowRoot.querySelector("#apply")?.addEventListener("click", () => this.#apply());
    this.shadowRoot.querySelector("#cancel")?.addEventListener("click", () => {
      this.store.cancelPreview();
      this.render();
    });
  }
}

if (!customElements.get("project-management")) {
  customElements.define("project-management", ProjectManagement);
}
