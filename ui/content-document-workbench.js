"use strict";
(() => {
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[ch]));
  const uid = prefix => `${prefix}-${crypto.randomUUID()}`;
  const clone = value => JSON.parse(JSON.stringify(value));
  let current = null, generation = 0;
  function close() {
    generation++;
    if (current) {current.persist(); current.retired = true; current = null; window.ContentViewer.close();}
  }
  async function open(options) {
    close();
    const ticket = generation, requestTicket = window.ContentViewer.beginRequest();
    const {api, address, binding, isCurrent} = options;
    const [material, detail] = await Promise.all([api.read({type:"material", ...address}, binding), api.read({type:"task", taskId:address.taskId}, binding)]);
    if (ticket !== generation || !isCurrent()) return false;
    if (material.preview.kind === "binary") throw Error("Встроенный просмотр этого формата недоступен.");
    const state = new Workbench({...options, material, detail}); current = state;
    options.onDetail?.(detail);
    const shown = window.ContentViewer.openPreview(material.preview, {requestTicket, title:material.material.title || material.preview.relativePath, contentContext:{mount: slots => state.mount(slots)}});
    if (!shown) {state.retired = true; current = null;} return shown;
  }
  class Workbench {
    constructor(options) {
      Object.assign(this, options); this.retired = false; this.raw = false; this.query = ""; this.listView = "list";
      this.setStatus(this.material.analysisStale === true ? "Материал изменился после анализа. Просмотр показывает текущую версию." : "",this.material.analysisStale === true ? "stale" : null);
      this.key = `vsc-content-document:${this.binding.projectId}:${this.address.taskId}:${this.address.materialId}`;
      let saved; try {saved = JSON.parse(localStorage.getItem(this.key) || "null");} catch {}
      this.editors = saved?.editors || {fragment:{text:"", mode:"instruction", scope:null}, whole:{text:"", mode:"instruction", scope:{kind:"material", materialId:this.address.materialId}}};
      // A restored pending request retains its exact native identity and payload.
      for (const editor of Object.values(this.editors)) {
        delete editor.saving;
        if (editor.pending && (editor.pending.taskId !== this.address.taskId || editor.pending.scope.materialId !== this.address.materialId)) throw Error("Черновик поручения относится к другому материалу.");
      }
      this.geometry = window.ContentDocumentLayout.fit(saved?.geometry, innerWidth);
    }
    valid() {return !this.retired && current === this && this.isCurrent();}
    persist() {if (!this.valid()) return; try {const editors = clone(this.editors); for (const editor of Object.values(editors)) delete editor.saving; localStorage.setItem(this.key, JSON.stringify({editors, geometry:this.geometry}));} catch {this.setStatus("Не удалось сохранить локальный черновик.","draftWriteFailed");}}
    setStatus(text,key=null,args={}) {this.status=text;this.statusKey=key;this.statusArgs=args;}
    mount(slots) {
      Object.assign(this, slots); this.originalNodes = [...this.body.childNodes];
      this.toolbar = document.createElement("nav"); this.toolbar.className = "content-document-tools";
      this.toolbar.innerHTML = '<button data-document-panel="left" title="Список поручений" aria-label="Список поручений" data-i18n-title="content.document.list" data-i18n-aria-label="content.document.list">☷</button><button data-document-source data-i18n-key="content.document.source">Исходный текст</button><button data-document-discuss="whole" data-i18n-key="content.document.discussDocument">Обсудить документ</button><button data-document-panel="right" title="Редактор поручений" aria-label="Редактор поручений" data-i18n-title="content.document.editor" data-i18n-aria-label="content.document.editor">✎</button>';
      slots.card.querySelector(".content-viewer-head").after(this.toolbar); slots.card.style.gridTemplateRows = "auto auto minmax(0,1fr)";
      this.left.innerHTML = '<header data-i18n-key="content.column.instructions">Поручения</header><div class="content-document-list-tools"><input data-document-search placeholder="Поиск поручений" aria-label="Поиск поручений" data-i18n-placeholder="content.document.search" data-i18n-aria-label="content.document.search"><button data-document-list-view aria-label="Вид списка поручений" data-i18n-aria-label="content.document.listView">▦</button></div><div class="content-document-instructions"></div>';
      this.right.innerHTML = `<header data-i18n-key="content.document.whatToDo">Что сделать</header>${["fragment", "whole"].map(key => `<section class="content-document-editor" data-editor="${key}"><h3 data-i18n-key="content.document.heading.${key}">${key === "fragment" ? "К выделенному фрагменту" : "Ко всему документу"}</h3><p class="content-document-target"></p><select aria-label="Способ поручения ${key}" data-i18n-aria-label="content.document.mode.${key}"><option value="instruction" data-i18n-key="content.document.mode.instruction">Поручение модели</option><option value="literal" data-i18n-key="content.document.literal">Точная замена</option></select><textarea aria-label="Текст поручения ${key}" placeholder="Что сделать или на что заменить" data-i18n-aria-label="content.document.text.${key}" data-i18n-placeholder="content.document.placeholder"></textarea><div><button data-document-save="${key}" data-i18n-key="content.document.save">Сохранить поручение</button><button data-document-discuss="${key}" data-i18n-key="content.document.discuss">Обсудить</button><button data-document-clear="${key}" title="Очистить черновик" aria-label="Очистить черновик ${key}" data-i18n-title="content.document.clear" data-i18n-aria-label="content.document.clear.${key}">×</button></div></section>`).join("")}<p class="content-document-status" role="status"></p>`;
      this.onClick = event => this.click(event); this.onInput = event => this.input(event); this.onSelect = () => this.selection(); this.onResize = () => {this.geometry = window.ContentDocumentLayout.fit(this.geometry, innerWidth); this.geometryChanged();};
      this.frame.addEventListener("click", this.onClick); this.frame.addEventListener("input", this.onInput); document.addEventListener("selectionchange", this.onSelect); window.addEventListener("resize", this.onResize);
      for (const [target, parent] of [["document-left",this.card],["document-right",this.card],["left-panel",this.left],["right-panel",this.right]]) this.addHandle(target, parent);
      this.geometryChanged(); this.renderEditors(); this.renderList(); this.highlight();
      for(const area of [this.toolbar,this.left,this.right])window.CanvasI18n?.bindMarked(area);
      this.toolbar.querySelector("[data-document-source]").hidden = typeof this.material.preview.content !== "string";
      if (this.focusScope?.kind === "fragment") this.focusFragment(this.focusScope);
      return () => {this.persist(); this.retired = true; if (current === this) current = null; this.toolbar.remove(); this.card.style.gridTemplateRows = ""; this.card.querySelectorAll("[data-document-resize]").forEach(node => node.remove()); this.frame.removeEventListener("click", this.onClick); this.frame.removeEventListener("input", this.onInput); document.removeEventListener("selectionchange", this.onSelect); window.removeEventListener("resize", this.onResize); this.cancelResize?.(); CSS.highlights?.delete("content-planned-fragments");};
    }
    geometryChanged() {
      const g = this.geometry;
      for (const [name,value] of [["width",g.documentWidth],["offset",g.offset]]) this.frame.style.setProperty(`--content-document-${name}`, `${value}px`);
      for (const side of ["left","right"]) {this.frame.style.setProperty(`--content-${side}-width`, `${g[side+"Width"]}px`); this[side].hidden = !g[side+"Open"]; this.toolbar.querySelector(`[data-document-panel="${side}"]`).setAttribute("aria-pressed", String(g[side+"Open"]));}
      this.persist();
    }
    addHandle(target, parent) {
      const handle = document.createElement("span"); handle.dataset.documentResize = target; handle.className = `content-document-resize is-${target}`; parent.append(handle);
      handle.addEventListener("pointerdown", event => {
        if (event.button !== 0) return; event.preventDefault();
        const before = {...this.geometry}, x = event.clientX, pointerId = event.pointerId; handle.setPointerCapture(pointerId);
        const move = next => {if (next.pointerId !== pointerId) return; this.geometry = window.ContentDocumentLayout.resize(before, target, next.clientX-x, innerWidth); this.geometryChanged();};
        const finish = next => {if (next && next.pointerId !== pointerId) return; if (!next || next.type !== "pointerup") {this.geometry = before; this.geometryChanged();} handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup",finish); handle.removeEventListener("pointercancel",finish); handle.removeEventListener("lostpointercapture",finish); window.removeEventListener("blur", cancel); this.cancelResize = null; if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);};
        const cancel = () => finish(); this.cancelResize = cancel;
        handle.addEventListener("pointermove",move); handle.addEventListener("pointerup",finish); handle.addEventListener("pointercancel",finish); handle.addEventListener("lostpointercapture",finish); window.addEventListener("blur",cancel);
      });
    }
    renderEditors() {
      for (const [key,editor] of Object.entries(this.editors)) {
        const node = this.right.querySelector(`[data-editor="${key}"]`); if (!node) continue;
        node.querySelector("textarea").value = editor.text; node.querySelector("select").value = editor.mode;
        const target=node.querySelector(".content-document-target");
        if(key==="fragment")this.fragmentBinding?.();
        target.textContent = key === "whole" ? this.material.material.title || this.material.preview.relativePath : editor.scope?.quote || "Выделите текст в документе";
        if(key==="fragment"&&!editor.scope?.quote)this.fragmentBinding=window.CanvasI18n?.bind(target,"content.document.selectFragment");
        node.querySelector("[data-document-save]").disabled = Boolean(editor.saving) || !editor.scope || !editor.text.trim();
        node.querySelector("[data-document-clear]").disabled = Boolean(editor.pending);
        node.querySelector("[data-document-discuss]").disabled = !editor.scope;
      }
      const status=this.right.querySelector("[role=status]");
      this.statusBinding?.();
      status.textContent=this.status;
      this.statusBinding=this.statusKey?window.CanvasI18n?.bind(status,"content.document.status."+this.statusKey,{args:this.statusArgs}):null;
    }
    applicable() {return this.detail.instructions.filter(item => item.scope.materialId === this.address.materialId || item.scope.kind === "group" && this.detail.task.groups.some(group => group.id === item.scope.groupId && group.materialIds?.includes(this.address.materialId)));}
    renderList() {
      const items = this.applicable().filter(item => `${item.text} ${item.scope.quote || ""}`.toLocaleLowerCase().includes(this.query.toLocaleLowerCase()));
      const list=this.left.querySelector(".content-document-instructions");
      list.innerHTML = items.map(item => `<button class="content-document-instruction ${this.listView === "cards" ? "is-card" : ""}" data-document-instruction="${esc(item.id)}"><strong>${item.scope.kind === "fragment" ? "Фрагмент" : item.scope.kind === "group" ? "Группа" : "Весь документ"} · ${item.mode === "literal" ? "Точная замена" : "Поручение"}</strong><span>${esc(item.text)}</span></button>`).join("") || '<p class="content-muted" data-i18n-key="content.document.empty">Поручений нет.</p>';
      const i18n=window.CanvasI18n;
      i18n?.bindMarked(list);
      for(const [index,label] of [...list.querySelectorAll("strong")].entries()){
        const {scope,mode}=items[index];
        i18n?.bind(label,"content.document.row",{args:()=>({
          scope:i18n.t("content.document.scope."+scope.kind),mode:i18n.t(mode==="literal"?"content.document.literal":"content.document.instruction")
        })});
      }
    }
    input(event) {
      const key = event.target.closest("[data-editor]")?.dataset.editor;
      if (key) {this.editors[key][event.target.matches("select") ? "mode" : "text"] = event.target.value; this.persist(); this.renderSaveButtons();}
      if (event.target.matches("[data-document-search]")) {this.query = event.target.value; this.renderList();}
    }
    renderSaveButtons() {for (const [key,editor] of Object.entries(this.editors)) this.right.querySelector(`[data-document-save="${key}"]`).disabled = Boolean(editor.saving) || !editor.scope || !editor.text.trim();}
    focusFragment(scope) {
      const ranges = this.rangesFor(scope); if (!ranges.length) {this.setStatus("Фрагмент не отображается в этой версии. Откройте исходный текст или обновите адрес.","fragmentUnavailable"); this.renderEditors(); return;}
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(ranges[0]); ranges[0].startContainer.parentElement?.scrollIntoView({block:"center"});
    }
    selection() {
      if (!this.valid() || typeof this.material.preview.content !== "string") return;
      const selection = getSelection(); if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0); if (!this.body.contains(range.startContainer) || !this.body.contains(range.endContainer)) return;
      const prefix = document.createRange(); prefix.selectNodeContents(this.body); prefix.setEnd(range.startContainer,range.startOffset);
      const start = prefix.toString().length, result = window.ContentFragmentLocator.locate({sourceText:this.material.preview.content, displayText:this.body.textContent, start, end:start+range.toString().length, sourceVersion:this.material.sourceVersion});
      if (result.status !== "located") {this.setStatus("Для точного выбора этого фрагмента откройте «Исходный текст».","useSource"); this.renderEditors(); return;}
      const editor = this.editors.fragment, scope = {kind:"fragment", materialId:this.address.materialId, sourceVersion:result.sourceVersion, quote:result.quote, locator:result.locator};
      if (editor.pending || editor.text && JSON.stringify(editor.scope) !== JSON.stringify(scope)) {this.setStatus("Сначала сохраните или очистите поручение к прежнему фрагменту.","previousFragment"); this.renderEditors(); return;}
      editor.scope = scope; this.setStatus(""); this.persist(); this.renderEditors();
    }
    async save(key) {
      const editor = this.editors[key]; if (editor.saving || !editor.scope || !editor.text.trim()) return;
      editor.pending ||= {type:"instruction", taskId:this.address.taskId, commandId:uid("content-wish"), instructionId:editor.editId || uid("ci"), expectedRevision:editor.editRevision || 0, mode:editor.mode, text:editor.text, scope:clone(editor.scope), catalogRevision:this.address.catalogRevision, catalogOffset:this.address.catalogOffset};
      this.persist(); editor.saving = true; this.setStatus("Сохраняется поручение…","saving"); this.renderEditors();
      try {
        const sent = editor.pending;
        await this.api.save(sent, this.binding);
        const detail = await this.api.read({type:"task", taskId:this.address.taskId}, this.binding);
        if (!this.valid()) return;
        this.detail = detail; this.onDetail?.(detail); editor.pending = null;
        editor.editId = sent.instructionId; editor.editRevision = detail.instructions.find(item => item.id === sent.instructionId)?.revision;
        this.setStatus("Поручение сохранено. Исходный материал не изменён.","saved");
        this.renderList(); this.highlight();
      } catch (error) {
        if (!this.valid()) return;
        this.setStatus(`Не сохранено: ${error.message}`,"saveFailed",{detail:error.message});
        try {
          const receipt = await this.api.read({type:"metadata-receipt", taskId:this.address.taskId, commandId:editor.pending.commandId, request:editor.pending}, this.binding);
          if (this.valid() && receipt.state === "absent" && receipt.settledWithoutCapture === true) {
            editor.pending = null;
            this.detail = await this.api.read({type:"task",taskId:this.address.taskId},this.binding);
            if (this.valid()) {this.onDetail?.(this.detail);this.renderList();}
          }
        } catch { /* Unknown result retains the exact request for replay. */ }
      } finally {editor.saving = false; if (this.valid()) {this.persist(); this.renderEditors();}}
    }
    click(event) {
      const button = event.target.closest("button"); if (!button) return;
      if (button.dataset.documentPanel) {const key = button.dataset.documentPanel+"Open"; this.geometry[key] = !this.geometry[key]; this.geometry = window.ContentDocumentLayout.fit(this.geometry,innerWidth); this.geometryChanged();}
      if (button.hasAttribute("data-document-source") && typeof this.material.preview.content === "string") {
        this.raw = !this.raw; this.body.replaceChildren(); if (this.raw) {const pre = document.createElement("pre"); pre.textContent = this.material.preview.content; this.body.append(pre);} else this.body.append(...this.originalNodes);
        button.textContent = this.raw ? "Вид документа" : "Исходный текст";
        button.dataset.i18nKey=this.raw?"content.document.rendered":"content.document.source";
        window.CanvasI18n?.bindMarked(button);
        this.highlight();
      }
      if (button.dataset.documentSave) void this.save(button.dataset.documentSave);
      if (button.dataset.documentClear && !this.editors[button.dataset.documentClear].pending) {const editor = this.editors[button.dataset.documentClear]; editor.text = ""; delete editor.editId; delete editor.editRevision; if (button.dataset.documentClear === "fragment") editor.scope = null; this.setStatus(""); this.persist(); this.renderEditors();}
      if (button.hasAttribute("data-document-list-view")) {this.listView = this.listView === "list" ? "cards" : "list"; this.renderList();}
      if (button.dataset.documentInstruction) {
        const item = this.detail.instructions.find(value => value.id === button.dataset.documentInstruction); if (!item) return;
        const key = item.scope.kind === "fragment" ? "fragment" : "whole", editor = this.editors[key], previous = this.detail.instructions.find(value => value.id === editor.editId);
        if (item.scope.kind !== "group") {
          const dirty = editor.text && (!previous || editor.text !== previous.text || editor.mode !== previous.mode);
          if (editor.pending || dirty && editor.editId !== item.id) {this.setStatus("Сохраните или очистите текущий черновик перед выбором другого поручения.","previousDraft"); this.renderEditors(); return;}
          if (editor.editId !== item.id) Object.assign(editor,{text:item.text,mode:item.mode,scope:clone(item.scope),editId:item.id,editRevision:item.revision});
          else editor.editRevision = item.revision;
          if (item.scope.kind === "fragment") this.focusFragment(item.scope);
          this.persist();
        }
        this.setStatus(`${item.scope.kind === "group" ? "К группе" : item.scope.kind === "fragment" ? "К фрагменту" : "Ко всему документу"}: ${item.text}`,"selected."+item.scope.kind,{text:item.text});
        this.renderEditors();
      }
      if (button.dataset.documentDiscuss) {
        const scope = button.dataset.documentDiscuss === "fragment" ? this.editors.fragment.scope : {kind:"material",materialId:this.address.materialId};
        if (!scope) return; this.onDiscuss?.({projectId:this.binding.projectId, taskId:this.address.taskId, materialId:this.address.materialId, title:this.material.material.title || this.material.preview.relativePath, sourceVersion:this.material.sourceVersion, scope:clone(scope)}); this.close();
      }
    }
    rangesFor(scope) {
      if (scope.sourceVersion !== this.material.sourceVersion || !scope.quote) return [];
      const displayText = this.body.textContent, result = [];
      for (const start of window.ContentFragmentLocator.occurrences(displayText,scope.quote)) {
        const mapped = window.ContentFragmentLocator.locate({sourceText:this.material.preview.content, displayText, start,end:start+scope.quote.length,sourceVersion:this.material.sourceVersion});
        if (mapped.status !== "located" || mapped.locator.start !== scope.locator?.start || mapped.locator.end !== scope.locator?.end) continue;
        const walker = document.createTreeWalker(this.body,NodeFilter.SHOW_TEXT), range = document.createRange(); let node, offset = 0, begun = false;
        while ((node = walker.nextNode())) {const end = offset+node.length; if (!begun && start < end) {range.setStart(node,start-offset); begun = true;} if (begun && start+scope.quote.length <= end) {range.setEnd(node,start+scope.quote.length-offset); result.push(range); break;} offset=end;}
      } return result;
    }
    highlight() {if (!CSS.highlights || typeof Highlight !== "function") return; const ranges = this.applicable().filter(item => item.scope.kind === "fragment").flatMap(item => this.rangesFor(item.scope)); CSS.highlights.set("content-planned-fragments",new Highlight(...ranges));}
  }
  window.ContentDocumentWorkbench = Object.freeze({open,close});
})();
