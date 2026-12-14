"use strict";

(() => {
  const originalApi = window.desktopAPI?.ideaArchitect;
  const api = originalApi && (window.WorkspaceModeHost?.readOnlyApi("idea-architect",originalApi,["catalog","list","relatedGroups","readScreen","executionContext"]) || originalApi);
  const exchangeApi = window.desktopAPI?.ideaExchange;
  if (!api) return;
  const tr=(key,fallback,args={})=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t('idea.'+key,args):fallback;
  const exchangeText=(key,fallback,args={})=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t('idea.exchange.'+key,args):fallback.replace(/\{(p\d+)\}/gu,(_slot,name)=>String(args[name]));
  const STAGES = ["FOUNDATION", "IDEA", "TECHNICAL"];
  const STAGE_META = {
    FOUNDATION: {number: "0", get title(){return tr('stage.FOUNDATION','Основание идеи');}, action: "Начать разработку идеи"},
    IDEA: {number: "1", get title(){return tr('stage.IDEA','Идея');}, action: "Проверить продуктовый контракт"},
    TECHNICAL: {number: "2", get title(){return tr('stage.TECHNICAL','Техническая проработка');}, action: "Проверить этап"}
  };
  const STAGE_Y = {FOUNDATION:150, IDEA:900, TECHNICAL:1750};
  const ZOOM_STEPS = [.1, .2, .3, .4, .5, .6, .7, .8, .9, 1, 1.1, 1.2, 1.25];
  // A stable, readable opening composition. Individual workspaces may still keep
  // their own camera and sheet widths in VIEW_STATE after the user changes them.
  const INITIAL_WORKBENCH_ZOOM = 1;
  const INITIAL_DOCUMENT_COLUMNS = {
    1: [863],
    2: [441, 863],
    3: [441, 863, 718],
    4: [420, 560, 760, 520],
    5: [390, 520, 820, 520, 390]
  };
  const INITIAL_DOCUMENT_HEIGHT = 1120;
  const DOCUMENT_HEIGHT_LIMITS = {min:480, max:2200};
  const DOCUMENT_READING_DEFAULTS = {fontSize:18, brightness:100};
  const DOCUMENT_READING_LIMITS = {fontSize:{min:12, max:28, step:1}, brightness:{min:55, max:100, step:5}};
  const WHEEL_NAVIGATION_MODE = "stepped";
  const WHEEL_PAN = {impulse:.15, maxVelocity:32, damping:.89, stopVelocity:.2};
  // The stepped mode follows one accumulated target.  Do not restart a short
  // easing curve for each wheel event: high-frequency wheel/touchpad input
  // would repeatedly reset its velocity and make the canvas visibly shake.
  const WHEEL_STEP = {distances:[72, 100, 130, 150, 190], burstWindow:350, followFactor:.32, settleDistance:.35};
  // The workbench is a document canvas, not an infinite plane.  Keep enough
  // breathing room to read every edge of a sheet, while never letting the
  // whole current stage disappear into empty space.
  const CAMERA_OVERSCAN = {horizontal:{ratio:.14, min:72, max:180}, vertical:{ratio:.18, min:72, max:168}};
  const DOCUMENT_TITLES = Object.freeze({
    "IDEA.md": ["contract","Продуктовый контракт"],
    "DECISIONS.md": ["decisions","Решения"],
    "NOTES.md": ["notes","Блокнот-заметки"],
    "branches/ВАРИАНТ.md": ["alternatives","Варианты решения"],
    "TECH_CONTEXT.md": ["context","Контекст проекта"],
    "RISKS_AND_GAPS.md": ["risks","Опасные места и пробелы"],
    "VERIFICATION.md": ["verification","Проверка решения"],
    "final/TECHNICAL_DESIGN.md": ["design","Технический проект"]
  });
  const nativeDocumentTitle = path => Object.hasOwn(DOCUMENT_TITLES,path) ? DOCUMENT_TITLES[path] : null;

  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const slug = value => String(value || "").replace(/[^a-z0-9_-]+/gi, "-");
  const markMatch = (value, query) => { const text = String(value || ""), needle = String(query || "").trim(); if (!needle) return esc(text); const index = text.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase()); return index < 0 ? esc(text) : `${esc(text.slice(0, index))}<mark>${esc(text.slice(index, index + needle.length))}</mark>${esc(text.slice(index + needle.length))}`; };
  const formatDateTime = value => { const date = value ? new Date(value) : null; return date && !Number.isNaN(date.getTime()) ? date.toLocaleString(window.CanvasI18n?.getState().applied?.locale||"ru-RU", {day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}) : "—"; };
  const formatFileSize = value => {
    const bytes=Number(value)||0,unit=bytes<1024?'bytes':bytes<1024*1024?'kilobytes':'megabytes';
    const valueInUnit=unit==='bytes'?bytes:unit==='kilobytes'?bytes/1024:bytes/(1024*1024),digits=unit==='bytes'?0:unit==='kilobytes'?(bytes<10240?1:0):(bytes<10*1024*1024?1:0);
    const locale=window.CanvasI18n?.getState().applied?.locale||'ru';
    const number=locale.startsWith('ru')?(unit==='bytes'?String(bytes):valueInUnit.toFixed(digits)):new Intl.NumberFormat(locale,{minimumFractionDigits:digits,maximumFractionDigits:digits}).format(valueInUnit);
    return number+' '+exchangeText(unit,{bytes:'Б',kilobytes:'КБ',megabytes:'МБ'}[unit]);
  };
  const AUTONOMY_LABELS = {USER_LEADS:"Пользователь ведёт",COLLABORATIVE:"Совместно",AI_LEADS:"AI ведёт",AUTONOMOUS:"Автономно"};
  const documentTitle = document => {
    const title=nativeDocumentTitle(document.relativePath);
    return title?tr('sheet.title.'+title[0],title[1]):document.title||document.relativePath.split("/").pop().replace(/\.(?:md|json)$/i,"").replace(/[_-]+/g," ");
  };
  const revisionForComparison = (document, shown) => shown===document||shown?.current
    ? document?.revisions?.find(item=>!item.current)
    : shown;
  function markdown(value) {
    const lines = String(value || "").replace(/\r\n?/g, "\n").split("\n");
    const html = [];
    let paragraph = [], list = null, quote = [], table = null, code = null;
    const renderLine = line => inline(esc(line));
    const flushParagraph = () => {
      if (!paragraph.length) return;
      html.push(`<p data-doc-line="${paragraph[0].line}">${paragraph.map(item => `<span data-doc-line="${item.line}">${renderLine(item.value)}</span>`).join("<br>")}</p>`);
      paragraph = [];
    };
    const flushList = () => {
      if (!list?.items.length) { list = null; return; }
      html.push(`<${list.type} data-doc-line="${list.items[0].line}">${list.items.map(item => `<li data-doc-line="${item.line}">${renderLine(item.value)}</li>`).join("")}</${list.type}>`);
      list = null;
    };
    const flushQuote = () => {
      if (!quote.length) return;
      html.push(`<blockquote data-doc-line="${quote[0].line}">${quote.map(item => `<span data-doc-line="${item.line}">${renderLine(item.value)}</span>`).join("<br>")}</blockquote>`);
      quote = [];
    };
    const flushTable = () => {
      if (!table?.length) { table = null; return; }
      const parsed = window.SafeMarkdown?.parseTableBlock?.(table.map(item => item.value));
      if (!parsed) {
        table.forEach(row => paragraph.push({line:row.line, value:row.value}));
        table = null;
        return;
      }
      const align = index => parsed.alignments[index] && parsed.alignments[index] !== "default" ? ` class="align-${parsed.alignments[index]}"` : "";
      html.push(`<div class="ia-document-table-wrap" data-doc-line="${table[0].line}"><table><thead><tr data-doc-line="${table[0].line}">${parsed.headers.map((cell,index) => `<th${align(index)}><span class="markdown-table-cell-content">${renderLine(cell)}</span></th>`).join("")}</tr></thead><tbody>${parsed.rows.map((row,rowIndex) => `<tr data-doc-line="${table[rowIndex+2]?.line ?? table[0].line}">${parsed.headers.map((_,index) => `<td${align(index)}><span class="markdown-table-cell-content">${renderLine(row[index] || "")}</span></td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      table = null;
    };
    const flushCode = () => {
      if (!code) return;
      const textFlow = code.language.toLowerCase() === "text" && code.lines.some(item => /^\s*(?:↓|↑|→|←)\s*$/.test(item.value));
      if (textFlow) {
        html.push(`<div class="ia-text-flow" data-doc-line="${code.line}">${code.lines.map(item => {
          const arrow = /^\s*(?:↓|↑|→|←)\s*$/.test(item.value);
          return `<div class="ia-text-flow-${arrow ? "arrow" : "line"}" data-doc-line="${item.line}">${esc(arrow ? item.value.trim() : item.value)}</div>`;
        }).join("")}</div>`);
      } else html.push(`<pre class="ia-document-code" data-doc-line="${code.line}"><code>${code.lines.map(item => `<span data-doc-line="${item.line}">${esc(item.value)}</span>`).join("\n")}</code></pre>`);
      code = null;
    };
    const flushBlocks = () => { flushParagraph(); flushList(); flushQuote(); flushTable(); };
    for (const [lineIndex, raw] of lines.entries()) {
      const fence = raw.match(/^\s*```\s*([^`]*)$/);
      if (code) {
        if (fence) flushCode();
        else code.lines.push({line:lineIndex, value:raw});
        continue;
      }
      if (fence) { flushBlocks(); code = {line:lineIndex, language:fence[1].trim(), lines:[]}; continue; }
      if (window.SafeMarkdown?.hasTablePipe?.(raw)) { flushParagraph(); flushList(); flushQuote(); (table ||= []).push({line:lineIndex, value:raw}); continue; }
      if (table) flushTable();
      if (!raw.trim()) { flushParagraph(); flushList(); flushQuote(); continue; }
      const heading = raw.match(/^(#{1,3})\s+(.+)$/);
      if (heading) { flushBlocks(); const level = heading[1].length; html.push(`<h${level} data-doc-line="${lineIndex}">${renderLine(heading[2])}</h${level}>`); continue; }
      if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(raw)) { flushBlocks(); html.push(`<hr data-doc-line="${lineIndex}">`); continue; }
      const quoteLine = raw.match(/^>\s?(.*)$/);
      if (quoteLine) { flushParagraph(); flushList(); quote.push({line:lineIndex, value:quoteLine[1]}); continue; }
      const ordered = raw.match(/^\s*\d+\.\s+(.+)$/);
      const unordered = raw.match(/^\s*[-*+]\s+(.+)$/);
      if (ordered || unordered) {
        flushParagraph(); flushQuote();
        const type = ordered ? "ol" : "ul";
        if (list?.type !== type) { flushList(); list = {type, items:[]}; }
        list.items.push({line:lineIndex, value:(ordered || unordered)[1]});
        continue;
      }
      flushList(); flushQuote();
      paragraph.push({line:lineIndex, value:raw});
    }
    if (code) flushCode(); else flushBlocks();
    return html.join("");
  }
  function inline(value) {
    return value
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  }
  function headings(value) { return String(value || "").split(/\r?\n/).map((line, index) => { const match = line.match(/^(#{1,3})\s+(.+)$/); return match ? {level: match[1].length, text: match[2], index} : null; }).filter(Boolean); }
  function contentHeadings(value) {
    const lines = String(value || "").split(/\r?\n/);
    const all = headings(value);
    return all.map((item, headingIndex) => {
      const next = all[headingIndex + 1]?.index ?? lines.length;
      const hasContent = lines.slice(item.index + 1, next).some(line => {
        const text = line.trim();
        return text && !/^пока не заполнено\.?$/i.test(text) && !/^документ появится после работы с ai на этой стадии\.?$/i.test(text);
      });
      return hasContent ? {...item, headingIndex} : null;
    }).filter(Boolean);
  }

  function documentStage(document) {
    const path = document.relativePath;
    if (document.scope === "source") return "IDEA";
    if (document.scope === "idea") {
      if (/^(IDEA\.md|DECISIONS\.md|NOTES\.md|branches\/)/i.test(path)) return "IDEA";
      return null;
    }
    if (/^2\.[23]\//i.test(path)) return null;
    return "TECHNICAL";
  }

  function expectedDocuments(stage) {
    return {
      FOUNDATION: [],
      IDEA: ["IDEA.md", "DECISIONS.md", "NOTES.md", "branches/ВАРИАНТ.md"],
      TECHNICAL: ["TECH_CONTEXT.md", "DECISIONS.md", "final/TECHNICAL_DESIGN.md", "RISKS_AND_GAPS.md", "VERIFICATION.md"]
    }[stage];
  }

  class Workbench {
    constructor() {
      this.active = false;
      this.generalExecution=null;this.generalExecutionRead=null;this.generalExecutionAgain=false;this.generalExecutionRequest=null;this.generalExecutionEpoch=0;
      this.vm = null;
      this.workspaceId = null;
      this.technicalWorkspaceId = null;
      this.camera = {zoom: INITIAL_WORKBENCH_ZOOM, panX: 120, panY: 50};
      this.drag = null;
      this.busy = false;
      this.foundationLaunchRequestId = null;
      this.foundationLaunchStopRequested = false;
      this.operationProgress = null;
      this.phaseProgressPresentation = new WeakMap();
      this.livePhaseOperation = null;
      this.phaseOperationRefreshTimer = null;
      this.phaseBusyToken = null;
      this.exchangeState = null;
      this.exchangeBusy = false;
      this.exchangeBusyLanes = new Set();
      this.exchangePollTimer = null;
      this.exchangePollPending = false;
      this.exchangePanelOpen = false;
      this.exchangeTab = "export";
      this.exchangeContentMode = "program";
      this.exchangeSnapshotMode = "quick";
      this.exchangeImportMode = "replace";
      this.revisionSelection = new Map();
      this.loadedDocumentRevisions = new Map();
      this.compareDocuments = new Set();
      this.localToc = null;
      this.quickOpen = false;
      this.actionMenuOpen = false;
      this.actionMenuSection = null;
      this.actionMenuConfirm = null;
      this.actionMenuPoint = null;
      this.actionMenuDirection = "left";
      this.cameraUserAdjusted = false;
      this.saveViewTimer = null;
      this.rasterTimer = null;
      this.wheelVelocityY = 0;
      this.wheelAnimationFrame = null;
      this.wheelLastFrameAt = 0;
      this.wheelStepAnimationFrame = null;
      this.wheelStepTargetY = null;
      this.wheelStepBurst = 0;
      this.wheelStepDirection = 0;
      this.wheelStepLastInputAt = 0;
      this.wheelStepMultiplier = 1;
      this.wheelStepLastFrameAt = 0;
      this.stageLayoutFrame = null;
      this.observedStageZone = null;
      this.observedStageHeight = null;
      this.entrySubject = null;
      this.navigationEpoch = 0;
      this.loading = false;
      this.library = {query:"", completion:"all", subjectType:"all", expandedId:null, expandedSectionIds:new Set(), items:[], capsuleSections:[], groupItems:[], lastOpenedWorkspaceId:null, timer:null};
      this.foundationDraft = null;
      this.detachedFoundationDrafts = new Map();
      this.foundationSaveTimer = null;
      this.foundationVoiceController = null;
      this.libraryPanel = document.getElementById("ideaArchitectLibraryPanel");
      this.searchPanel = document.getElementById("ideaArchitectSearchPanel");
      this.sidebarHomes = [this.libraryPanel, this.searchPanel].filter(Boolean).map(node => ({node, parent:node.parentNode, next:node.nextSibling}));
      this.documentSearch = {query:"", mode:"all", menuOpen:false};
      this.documentScrollPositions = new Map();
      this.documentHeightResizeActive = false;
      this.documentReadingSave = Promise.resolve();
      this.documentFind = {query:"", scope:"all", activeDocumentKey:null, activeIndex:0, resultsOpen:false, matches:[], timer:null};
      this.lastChatCommitNonce = null;
      this.chatCommitRefreshTimer = null;
      this.root = document.createElement("section");
      this.root.id = "ideaArchitectWorkbench";
      this.root.className = "ia-workbench";
      this.root.hidden = true;
      document.getElementById("viewport").append(this.root);
      this.root.addEventListener("scroll", event => {
        if (event.target !== this.root || (!this.root.scrollLeft && !this.root.scrollTop)) return;
        this.root.scrollLeft = 0;
        this.root.scrollTop = 0;
      });
      this.stageStrip = document.createElement("nav");
      this.stageStrip.className = "ia-stage-strip";
      this.stageStrip.setAttribute("aria-label", "Стадии Idea Architect");
      this.root.append(this.stageStrip);
      this.unsubscribeOperationState = window.desktopAPI?.codex?.subscribeToChatState?.(state => {
        const commitNonce=state?.ideaArchitectScope?.commitNonce || null;
        if(this.active&&commitNonce&&commitNonce!==this.lastChatCommitNonce){
          this.lastChatCommitNonce=commitNonce;
          clearTimeout(this.chatCommitRefreshTimer);
          this.chatCommitRefreshTimer=setTimeout(()=>this.refresh().catch(()=>{}),0);
        }
        const operation = state?.ideaArchitectOperation;
        const previous=this.livePhaseOperation;
        this.livePhaseOperation=operation&&(!this.workspaceId||operation.workspaceId===this.workspaceId)?operation:null;
        if(!this.livePhaseOperation&&previous&&this.active&&this.workspaceId===previous.workspaceId){
          clearTimeout(this.phaseOperationRefreshTimer);
          this.phaseOperationRefreshTimer=setTimeout(()=>this.refresh().catch(()=>{}),180);
        }
        this.updatePhaseOperationProgress();
      });
      this.bindCamera();
      window.CanvasContextMenus?.register({id:"idea-architect",label:"Проработка идей",priority:50,
        roots:()=>[this.root],active:()=>this.active&&Boolean(this.vm?.metadata?.subject?.id),
        context:()=>[this.workspaceId,this.technicalWorkspaceId,this.navigationEpoch],
        resolve:event=>{
          if(event.target.closest?.('.canvas-ui-overlay,.ia-global-toc'))return false;
          const article=event.target.closest?.('.ia-document');
          return {stage:article?.dataset.docStage||this.currentStage(),path:article?.dataset.docPath,article,selectionText:window.CanvasContextMenuProviders.selectedText(article)};
        },items:context=>this.contextMenuItems(context)});
      this.stageLayoutObserver = new ResizeObserver(entries => {
        if (!this.active || !this.observedStageZone || !entries.some(entry => entry.target === this.observedStageZone)) return;
        const nextHeight = Math.round(this.observedStageZone.offsetHeight);
        if (nextHeight === this.observedStageHeight) return;
        this.observedStageHeight = nextHeight;
        if (this.stageLayoutFrame !== null) return;
        this.stageLayoutFrame = requestAnimationFrame(() => {
          this.stageLayoutFrame = null;
          if (!this.active || !this.observedStageZone?.isConnected) return;
          this.layoutStages();
        });
      });
      this.chromeObserver = new ResizeObserver(() => { if (!this.active) return; this.layoutStages(); this.positionChrome(); this.reconcileCameraAfterLayout(); });
      [this.root, document.getElementById("workspaceBody"), document.getElementById("codexChatPanel"), document.getElementById("leftSidebar"), document.getElementById("inspector")].filter(Boolean).forEach(element => this.chromeObserver.observe(element));
      const workspaceBody = document.getElementById("workspaceBody");
      this.refreshChromeAfterLayout = () => {
        if (!this.active) return;
        requestAnimationFrame(() => requestAnimationFrame(() => { this.positionChrome(); this.reconcileCameraAfterLayout(); }));
        clearTimeout(this.chromeLayoutTimer);
        this.chromeLayoutTimer = setTimeout(() => { if (this.active) { this.positionChrome(); this.reconcileCameraAfterLayout(); } }, 80);
      };
      this.chromeStateObserver = new MutationObserver(() => this.refreshChromeAfterLayout());
      if (workspaceBody) this.chromeStateObserver.observe(workspaceBody, {attributes:true, attributeFilter:["class"]});
      document.getElementById("toggleCodexChat")?.addEventListener("click", () => this.refreshChromeAfterLayout());
      document.addEventListener("click", event => {
        if (!this.active) return;
        if(window.CanvasUiKit?.isInteractive(event.target))return;
        if (!window.CanvasContextMenus?.owns(this.root) && (this.exchangePanelOpen || this.actionMenuOpen) && !event.target.closest(".ia-exchange-drawer,.ia-action-shell")) queueMicrotask(() => {
          if (!this.active || (!this.exchangePanelOpen && !this.actionMenuOpen)) return;
          this.closeActionMenuState();
          this.render();
        });
        if (this.vm?.viewState?.global_toc_open && !event.target.closest(".ia-global-toc")) this.closeGlobalToc().catch(() => {});
        if (this.quickOpen && !event.target.closest(".ia-quick-nav,.ia-quick-menu")) { this.quickOpen = false; this.render(); }
      }, {capture:true});
      document.addEventListener("contextmenu", event => {
        if(window.CanvasContextMenus?.owns(this.root))return;
        if (!this.active || (!this.exchangePanelOpen && !this.actionMenuOpen) || event.target.closest(".ia-exchange-drawer,.ia-action-shell")) return;
        const blankCanvas = event.target === this.root || event.target.classList?.contains("ia-plane");
        if (blankCanvas) return;
        queueMicrotask(() => {
          if (!this.active || (!this.exchangePanelOpen && !this.actionMenuOpen)) return;
          this.closeActionMenuState();
          this.render();
        });
      }, {capture:true});
      document.addEventListener("keydown", event => {
        if(window.CanvasContextMenus?.owns(this.root))return;
        if (!this.active || event.key !== "Escape" || (!this.exchangePanelOpen && !this.actionMenuOpen) || document.querySelector(".ia-dialog-overlay")) return;
        this.exchangePanelOpen = false;
        this.actionMenuOpen = false;
        this.actionMenuSection = null;
        this.actionMenuConfirm = null;
        this.actionMenuPoint = null;
        this.render();
      });
      this.root.addEventListener("contextmenu", event => {
        if(window.CanvasContextMenus?.owns(this.root))return;
        if (!this.active || !this.vm?.metadata?.subject?.id) return;
        const blankCanvas = event.target === this.root || event.target.classList?.contains("ia-plane");
        if (!blankCanvas) return;
        event.preventDefault();
        const rect = this.root.getBoundingClientRect();
        const style = getComputedStyle(this.root);
        const left = Number.parseFloat(style.getPropertyValue("--ia-chrome-left")) || 12;
        const right = Number.parseFloat(style.getPropertyValue("--ia-chrome-right")) || 12;
        const bottom = Number.parseFloat(style.getPropertyValue("--ia-chat-clearance")) || 18;
        const menuWidth = 170;
        const panelWidth = 310;
        const panelGap = 4;
        const height = 450;
        const rawX = event.clientX - rect.left + 8;
        const opensRight = rawX + menuWidth + panelWidth + panelGap <= rect.width - right;
        const x = opensRight
          ? Math.max(left + 8, rawX)
          : Math.min(rect.width - right - 8, Math.max(left + menuWidth + panelWidth + panelGap, event.clientX - rect.left - 8));
        const y = Math.max(10, Math.min(rect.height - bottom - height - 8, event.clientY - rect.top));
        this.exchangePanelOpen = false;
        this.actionMenuOpen = true;
        this.actionMenuSection = null;
        this.actionMenuConfirm = null;
        this.actionMenuPoint = {x, y};
        this.actionMenuDirection = opensRight ? "right" : "left";
        if (this.vm.viewState?.global_toc_open) {
          this.vm.viewState = {...this.vm.viewState, global_toc_open:false};
          api.updateView({workspaceId:this.workspaceId, patch:{global_toc_open:false}}).catch(() => {});
        }
        this.render();
      });
      window.addEventListener("resize", () => { if (!this.active) return; this.layoutStages(); this.positionChrome(); if (!this.cameraUserAdjusted) { this.focusStageCamera(this.currentStage()); this.scheduleViewSave(); } else this.reconcileCameraAfterLayout(); });
      window.ideaArchitectChatRoute = {
        isActive: () => this.active,
        target: () => this.chatTarget(),
        send: payload => this.send(payload),
        messageStatus: payload => api.messageStatus(payload),
        execution:()=>this.generalExecutionView(),
        controlExecution:action=>this.controlGeneralExecution(action)
      };
      this.unsubscribeGeneralExecution=api.subscribeExecution?.(event=>{if(this.active&&(event.projectId===this.generalExecution?.context?.projectId||event.projectId===window.desktopAPI.workspace.binding()?.projectId))void this.refreshGeneralExecution();});
      this.unsubscribeLocale=window.CanvasI18n?.subscribe(()=>this.localizePresentation());
      window.addEventListener("vsc-project-opened", () => { this.cancelPendingNavigation(); if (this.active) this.close({skipBackend:true,skipDraftFlush:true}); });
    }

    localizePresentation() {
      const i18n=window.CanvasI18n;if(!this.active||!i18n?.getState().applied)return;
      const bind=(root,selector,key,options)=>{for(const node of root?.querySelectorAll(selector)||[])i18n.bind(node,key,options);};
      const root=this.root,library=this.libraryPanel,chat=document.getElementById('ideaArchitectChatSettings');
      const libraryTotal = library?.querySelector('[data-ia-library-total]');
      if (libraryTotal) libraryTotal.textContent = this.libraryResultCount();
      i18n.bind(library,'idea.library.title',{attribute:'aria-label'});
      this.localizeSearchChrome();
      bind(root,'.ia-library-empty-stage:not(.ia-opening-stage,.ia-navigation-error) h2','idea.library.title');
      const empty=this.entrySubject;
      bind(root,'.ia-library-empty-stage:not(.ia-opening-stage,.ia-navigation-error) p',empty?'idea.library.unstartedSubject':'idea.library.chooseExisting',{
        args:()=>({title:empty?.subjectTitle||i18n.t('idea.library.selectedObject')})
      });
      bind(root,'.ia-library-empty-stage [data-library-new]','idea.library.startNew');
      for(const button of root?.querySelectorAll('[data-open-stage]')||[]){const stage=button.dataset.openStage;if(!STAGES.includes(stage))continue;i18n.bind(button,'idea.stage.'+stage);const access=this.stageAccess(stage);if(!access.reason)i18n.bind(button,'idea.stage.'+stage,{attribute:'title'});i18n.bind(button.closest('.ia-stage-zone').querySelector('.ia-zone-state'),access.available?'idea.stage.state':'idea.state.unavailable',access.available?{args:()=>({state:this.stageState(stage),revision:this.stageRevision(stage)})}:{});}
      for(const option of root?.querySelectorAll('[data-ia-stage-select] option')||[])if(STAGES.includes(option.value))i18n.bind(option,'idea.stage.'+option.value);
      bind(root,'[data-ia-document-select] option[value=""]','idea.toolbar.documents');
      bind(root,'[data-ia-plan-select] option[value=""]','idea.toolbar.plans');
      for(const option of root?.querySelectorAll('[data-ia-document-select] option,[data-doc-slot] option')||[]){
        const title=nativeDocumentTitle(option.value);
        if(title)i18n.bind(option,'idea.sheet.title.'+title[0]);
      }
      for(const option of root?.querySelectorAll('[data-ia-plan-select] option[data-ia-plan-profile]')||[]){
        const profile=option.dataset.iaPlanProfile,number=Number(option.dataset.iaPlanVariant);
        if(!['standard','detailed'].includes(profile))continue;
        const key='idea.toolbar.plan.'+profile;
        if(number>0)i18n.bind(option,'idea.toolbar.plan.variant',{args:()=>({plan:i18n.t(key),number})});
        else i18n.bind(option,key);
      }
      for(const column of root?.querySelectorAll('.ia-global-toc-column[data-outline-path]')||[]){
        const title=nativeDocumentTitle(column.dataset.outlinePath);
        if(title)for(const attribute of [null,'title'])bind(column,'header strong','idea.sheet.title.'+title[0],{attribute});
      }
      for(const attribute of ['title','aria-label'])bind(root,'.ia-action-trigger.canvas-ui-control','idea.toolbar.more',{attribute});
      this.localizeDocumentReading();
      for(const caption of root?.querySelectorAll('.ia-document-kicker[data-ia-sheet]')||[]){
        if(['source','primary','secondary'].includes(caption.dataset.iaSheet))i18n.bind(caption,'idea.sheet.'+caption.dataset.iaSheet);
      }
      for(const caption of root?.querySelectorAll('.ia-document-compare [data-ia-revision-label]')||[]){
        const key=caption.dataset.iaRevisionLabel;
        if(['currentRevision','comparedRevision'].includes(key))i18n.bind(caption,'idea.sheet.'+key,{args:{revision:caption.dataset.iaRevision}});
      }
      for(const [selector,key,attribute] of [
        ['[data-doc-slot]','slot','aria-label'],['[data-doc-collapse]','toggleTitle','title'],
        ['[data-doc-collapse]','toggle','aria-label'],['[data-doc-toc]','outline','title'],
        ['[data-doc-toc]','outline','aria-label'],['[data-doc-compare]','compare',null],
        ['[data-ia-current-revision]','current',null],['[data-ia-empty-sheet]','empty',null],
        ['[data-ia-loading-sheet]','waiting',null]
      ])bind(root,'.ia-document '+selector,'idea.sheet.'+key,{attribute});
      bind(root,'.ia-stage-actions [data-phase-stop]','idea.stage.readiness.stop');
      bind(root,'.ia-stage-actions [data-phase-cancel]','idea.stage.readiness.cancel');
      for(const controls of root?.querySelectorAll('.ia-post-check-actions:has([data-phase-operation-progress])')||[])i18n.bindMarked(controls);
      if(this.sidebarInfo){const facts=this.sidebarInfo.querySelector('.project-mode-facts'),captions=facts?.querySelectorAll(':scope > span')||[],values=facts?.querySelectorAll(':scope > b')||[],stage=this.currentStage(),mode=this.vm?.metadata?.autonomy_mode;for(const [index,key]of ['stage','source','mode'].entries())i18n.bind(captions[index],'idea.info.'+key);if(STAGES.includes(stage))i18n.bind(values[0],'idea.stage.'+stage);if(['USER_LEADS','COLLABORATIVE','AI_LEADS','AUTONOMOUS'].includes(mode))i18n.bind(values[2],mode==='AI_LEADS'?'idea.info.autonomy.AI_LEADS':'idea.chat.autonomy.'+mode);bind(this.sidebarInfo,'.sidebar-section:has([data-ia-sidebar-document]) > header','idea.info.documents');bind(this.sidebarInfo,'.project-mode-empty','idea.info.choose');}
      for(const [selector,key]of [['.ia-foundation-intro h2','title'],['.ia-foundation-intro p','intro'],['.ia-foundation-drop > strong','drop'],['.ia-foundation-drop > small','limits'],['[data-foundation-choose]','choose'],['.ia-foundation-intent > span','intent'],['.ia-foundation-intent > small','autosave'],['.ia-foundation-implementation strong','implementation'],['.ia-foundation-launch-note','note']])bind(root,selector,'idea.foundation.'+key);
      bind(root,'[data-foundation-intent]','idea.foundation.placeholder',{attribute:'placeholder'});bind(root,'[data-foundation-remove]','idea.foundation.remove',{attribute:'aria-label'});
      if(this.vm?.foundationCapabilities?.implementation?.available)bind(root,'.ia-foundation-implementation small','idea.foundation.implementationHelp');
      const starting=this.vm?.foundation?.status==='STARTING'||this.busy;bind(root,'[data-foundation-launch]',starting?'idea.foundation.starting':'idea.foundation.launch');bind(root,'[data-foundation-stop]',this.foundationLaunchStopRequested?'idea.foundation.stopping':'idea.foundation.stop');
      for(const [selector,key]of [['.ia-library-title strong','title'],['.ia-library-groups > header strong','groups'],['.ia-library-section header > em','missing'],['.ia-library-section-empty','empty'],['.ia-library-no-results strong','noResults'],['.ia-library-no-results small','changeSearch']])bind(library,selector,'idea.library.'+key);
      bind(library,'.ia-library-search input','idea.library.search',{attribute:'placeholder'});bind(library,'[data-library-subject]','idea.library.source',{attribute:'aria-label'});
      for(const option of library?.querySelectorAll('[data-library-subject] option')||[])i18n.bind(option,'idea.library.subject.'+option.value);
      for(const button of library?.querySelectorAll('[data-library-filter]')||[])i18n.bind(button,'idea.library.filter.'+button.dataset.libraryFilter);
      bind(library,'[data-library-section-new]','idea.library.new');bind(library,'[data-library-section-new]','nav.newIdea',{attribute:'title'});
      const libraryItems=new Map([...(this.library.items||[]),...(this.library.capsuleSections||[]).flatMap(section=>section.items||[]),...(this.library.groupItems||[])].map(item=>[String(item.workspace_id),item]));
      for(const card of library?.querySelectorAll('[data-library-card]')||[]){const item=libraryItems.get(card.dataset.libraryCard);if(!item)continue;const type=(item.subject?.type||String(item.subject?.kind||'').toUpperCase())==='GROUP'?'group':'capsule',mode=()=>['USER_LEADS','COLLABORATIVE','AI_LEADS','AUTONOMOUS'].includes(item.autonomy_mode)?i18n.t('idea.library.autonomy.'+item.autonomy_mode):'';
        bind(card,'.ia-library-card-mark','idea.library.mark.'+type);bind(card,'.ia-library-card-copy small','idea.library.summary',{args:()=>({type:i18n.t('idea.library.type.'+type),title:item.subject?.title||i18n.t('idea.library.untitled'),mode:mode()})});bind(card,'.ia-library-status','idea.library.status.'+(item.status==='ARCHIVED'?'archived':item.current_stage==='FOUNDATION'?'foundation':item.technical_completed?'technical':item.idea_completed?'idea':'working'));bind(card,'.ia-library-stale','idea.library.stale');bind(card,'time','idea.value',{args:()=>({value:formatDateTime(item.updated_at)})});bind(card,'.ia-library-progress','idea.library.progress',{attribute:'aria-label'});
        for(const [index,progress]of [...card.querySelectorAll('.ia-library-progress > span')].entries())if(STAGES[index])i18n.bind(progress,'idea.stage.'+STAGES[index],{attribute:'title'});
        for(const [index,row]of [...card.querySelectorAll('.ia-library-card-details dl > div')].entries()){const key=['currentStage','mode','created','matched'][index];if(key)i18n.bind(row.querySelector('dt'),'idea.library.'+key);const value=row.querySelector('dd');if(index===0&&STAGES.includes(item.current_stage))i18n.bind(value,'idea.stage.'+item.current_stage);if(index===1)i18n.bind(value,'idea.value',{args:()=>({value:mode()||item.autonomy_mode||'—'})});if(index===2)i18n.bind(value,'idea.value',{args:()=>({value:formatDateTime(item.created_at)})});}
        for(const [selector,key]of [['[data-library-delete]','action.delete'],['[data-library-restore]','idea.library.restore'],['[data-library-open]','idea.library.open'],['[data-library-archive]','idea.library.archive']])bind(card,selector,key);bind(card,'[data-library-delete]','idea.library.deleteHelp',{attribute:'title'});
      }
      const search=this.documentSearchRendered;if(search&&this.searchPanel){const panel=this.searchPanel;bind(panel,'.ia-document-search-head strong','idea.search.title');bind(panel,'.ia-document-search-head small',search.query?'idea.search.found':'idea.search.current',{args:{count:search.results.length}});bind(panel,'[data-document-search-input]','idea.search.placeholder',{attribute:'placeholder'});bind(panel,'[data-document-search-filter]','idea.search.selectMode',{attribute:'aria-label'});bind(panel,'[data-document-search-filter]','idea.search.modeHelp',{attribute:'title',args:()=>({mode:i18n.t('idea.search.mode.'+search.mode)})});for(const button of panel.querySelectorAll('[data-document-search-mode]'))i18n.bind(button,'idea.search.mode.'+button.dataset.documentSearchMode);bind(panel,'.ia-document-search-empty',search.query?'idea.search.empty':'idea.search.prompt');for(const button of panel.querySelectorAll('[data-document-search-result]')){const result=search.results[Number(button.dataset.documentSearchResult)];if(!result)continue;bind(button,'em','idea.stage.'+result.stage);i18n.bind(button,'idea.search.resultHelp',{attribute:'title',args:()=>({stage:i18n.t('idea.stage.'+result.stage),title:result.title})});bind(button,'[data-document-search-kind]','idea.search.headingPrefix');}}
      bind(library,'.ia-sidebar-create .sidebar-section > header','idea.create.title');bind(library,'[data-ia-create-subject]','idea.create.source',{attribute:'aria-label'});bind(library,'[data-ia-create-subject] option[value=""]','idea.create.select');bind(library,'[data-ia-create-foundation]','idea.create.action');
      for(const [selector,key,attribute]of [['[data-ia-autonomy]','mode','aria-label'],['[data-ia-autonomy-compact]','mode','aria-label'],['[data-ia-autonomy]','modeHelp','title'],['[data-ia-access]','access','aria-label'],['[data-ia-access-compact]','access','aria-label'],['[data-ia-access]','accessHelp','title']])bind(chat,selector,'idea.chat.'+key,{attribute});
      bind(chat,'.ia-chat-settings-label','idea.chat.controlStage');for(const option of chat?.querySelectorAll('[data-ia-autonomy] option')||[])i18n.bind(option,'idea.chat.autonomy.'+option.value);for(const option of chat?.querySelectorAll('[data-ia-access] option')||[])i18n.bind(option,'idea.chat.access.'+option.value);
      for(const [selector,compact,key,domain]of [['[data-ia-autonomy]','[data-ia-autonomy-compact]','modeValue','autonomy'],['[data-ia-access]','[data-ia-access-compact]','accessValue','access']]){const select=chat?.querySelector(selector);if(select)bind(chat,compact,'idea.chat.'+key,{attribute:'title',args:()=>({value:i18n.t('idea.chat.'+domain+'.'+select.value)})});}
    }

    updatePhaseOperationProgress() {
      const progress=this.operationProgress||this.root.querySelector?.("[data-phase-operation-progress]");
      if(!progress?.isConnected)return;
      const activity=this.livePhaseOperation?.latestActivity;
      const nativeText=activity?.conciseText||this.livePhaseOperation?.title||progress.dataset.error;
      const text=nativeText||progress.dataset.fallback||"Выполняется системная операция…";
      const detail=activity?.detailedText||text;
      const briefCaption=window.SharedChatPresentation?.operationOutcomeCaption(activity,'conciseText');
      const detailCaption=activity?.detailedText
        ? window.SharedChatPresentation?.operationOutcomeCaption(activity,'detailedText')
        : briefCaption;
      const fallbackKey=!nativeText&&(progress.dataset.fallbackKey||'idea.transition.system');
      const textKey=briefCaption?.key||fallbackKey;
      const titleKey=detailCaption?.key||(!activity?.detailedText&&fallbackKey);
      const signature=JSON.stringify([text,detail,textKey,titleKey]);
      const previous=this.phaseProgressPresentation.get(progress);
      if(previous?.signature===signature)return;
      previous?.unbindText?.();
      previous?.unbindTitle?.();
      progress.textContent=text;
      progress.title=detail;
      const i18n=window.CanvasI18n;
      this.phaseProgressPresentation.set(progress,{
        signature,
        unbindText:textKey?i18n?.bind(progress,textKey,{args:briefCaption?.args}):null,
        unbindTitle:titleKey?i18n?.bind(progress,titleKey,{attribute:'title',args:detailCaption?.args}):null
      });
    }

    async persistCanvas() {
      try{await window.persistProjectForChat?.();return true;}
      catch(error){
        if(error?.code!=="CANVAS_CHAT_SAVE_CANCELLED")throw error;
        this.notify("Сохранение карты отменено. Проработка не создана.",true,{key:"idea.creation.saveCancelled"});
        return false;
      }
    }

    generalExecutionView(){const value=this.generalExecution;if(value?.status!=='available')return null;const action=value.control?.action;return {...value,ownerId:value.operationId,title:'Проработка идей · '+value.title+(value.held?' · Пауза':''),activeAction:value.held&&action!=='continue'?(action==='interrupt'?'interrupt':'pause'):null,pendingAction:action==='continue'&&value.stopProofRequired?'continue':value.pauseRequested&&!value.held?(action==='interrupt'?'interrupt':'pause'):null};}
    async refreshGeneralExecution(){
      if(this.generalExecutionRead){this.generalExecutionAgain=true;return this.generalExecutionRead;}
      const bound=window.desktopAPI.workspace.binding(),epoch=this.generalExecutionEpoch;if(!this.active||!bound)return;
      const retryScope=JSON.stringify([bound.projectId,bound.contextEpoch,epoch]);if(this.generalExecutionRetryScope!==retryScope){this.generalExecutionRetryScope=retryScope;this.generalExecutionRetryCount=0;}
      const valid=()=>{const current=window.desktopAPI.workspace.binding();return this.active&&this.generalExecutionEpoch===epoch&&current?.projectId===bound.projectId&&current.contextEpoch===bound.contextEpoch;};
      this.generalExecutionRead=(async()=>{try{const value=await api.executionContext(bound);if(valid()){this.generalExecution=value;this.generalExecutionRetryCount=0;}}catch(error){if(valid()){this.generalExecution={status:'unavailable',reason:error.message};if(/CENTER_READ_CHANGED|READ_SOURCE_CHANGED|Native (?:Idea|phase).*changed during/i.test(String(error.code||'')+' '+String(error.message||''))&&this.generalExecutionRetryCount<3){this.generalExecutionRetryCount++;this.generalExecutionAgain=true;}}}finally{if(valid())window.SharedChatView?.get(document.querySelector('#codexChatPanel .codex-composer'))?.setExecution(this.generalExecutionView());}})();
      try{await this.generalExecutionRead;}finally{this.generalExecutionRead=null;if(this.generalExecutionAgain){this.generalExecutionAgain=false;if(this.active)void this.refreshGeneralExecution();}}
    }
    async controlGeneralExecution(action){
      const shown=this.generalExecution,bound=window.desktopAPI.workspace.binding(),epoch=this.generalExecutionEpoch;if(!this.active||!bound||shown?.status!=='available')return;
      const intent=action==='pause'?'pause-boundary':action,sequence=this.generalExecutionControlEpoch=(this.generalExecutionControlEpoch||0)+1;
      const valid=()=>{const current=window.desktopAPI.workspace.binding();return this.active&&this.generalExecutionEpoch===epoch&&current?.projectId===bound.projectId&&current.contextEpoch===bound.contextEpoch&&this.generalExecutionControlEpoch===sequence;};
      const identity=value=>JSON.stringify([value.operationId,value.workspaceId,value.context?.reference?.queueRef?.jobId,value.context?.reference?.queueRef?.attempt]);
      let pending=this.generalExecutionRequest;
      if(!pending||pending.projectId!==bound.projectId||pending.request.operationId!==shown.operationId||pending.request.action!==intent){
        // A Center stop can finish its native checkpoint after the last event
        // snapshot. Resolve the current CAS before a NEW intent. An unknown
        // previously sent request keeps its original ID/payload for replay.
        let value;try{value=await api.executionContext(bound);}catch(error){if(valid())this.notify(error.message,true);return;}
        if(!valid())return;
        if(value?.status!=='available'||identity(value)!==identity(shown)){this.notify('Выполнение изменилось; проверьте текущее состояние.',true);void this.refreshGeneralExecution();return;}
        pending={projectId:bound.projectId,targetIdentity:identity(value),controlCommandId:value.control?.commandId||null,request:{workspaceId:value.workspaceId,operationId:value.operationId,commandId:crypto.randomUUID(),contextRevision:value.context.revision,expectedRevision:value.revision,action:intent}};
        this.generalExecutionRequest=pending;
      }
      try{
        for(let attempt=0;attempt<2;attempt++){
          try{await api.controlExecution(pending.request,bound);break;}
          catch(error){
            // Metadata may settle between read and CAS after a real fast
            // stop. Retry once only when no newer control intent or native
            // target has appeared. A Center/user command must never be undone.
            if(attempt||!valid()||!/STALE_EXECUTION_REVISION|Выполнение уже изменилось/.test(String(error.code||'')+' '+String(error.message||'')))throw error;
            const current=await api.executionContext(bound);
            if(!valid()||identity(current)!==pending.targetIdentity||current.context?.revision!==pending.request.contextRevision||(current.control?.commandId||null)!==pending.controlCommandId)throw error;
            pending={...pending,request:{...pending.request,commandId:crypto.randomUUID(),expectedRevision:current.revision}};
            this.generalExecutionRequest=pending;
          }
        }
        if(this.generalExecutionRequest===pending)this.generalExecutionRequest=null;
      }
      catch(error){if(this.active&&window.desktopAPI.workspace.binding()?.projectId===bound.projectId){this.notify(error.message,true);if(/STALE_EXECUTION_REVISION|Выполнение уже изменилось|TARGET_MISMATCH/.test(error.message)&&this.generalExecutionRequest===pending)this.generalExecutionRequest=null;}}
      finally{if(this.active)void this.refreshGeneralExecution();}
    }

    currentStage() { return this.vm?.viewedStage || this.vm?.metadata?.current_stage || null; }

    chatTarget() {
      if (!this.active) return null;
      const stage = this.currentStage();
      if (this.loading || !this.workspaceId || !stage) return {kind:"idea-architect", ready:false};
      return {
        kind:"idea-architect",
        ready:true,
        workspaceId:String(this.workspaceId),
        stage:String(stage),
        technicalWorkspaceId:stageScopeNeedsTechnical(stage) && this.technicalWorkspaceId ? String(this.technicalWorkspaceId) : null
      };
    }

    async openSettings({projectId,workspaceId}={}) {
      const binding=window.desktopAPI.workspace.binding();
      if(!this.active||this.workspaceId!==workspaceId||binding?.projectId!==projectId||!this.vm?.metadata)throw Error('Параметры относятся к другой рабочей области идеи.');
      const control=document.querySelector('#ideaArchitectChatSettings [data-ia-access]');
      if(control&&!control.disabled){control.focus({preventScroll:true});control.scrollIntoView({block:'nearest'});}
      return {opened:true,projectId,workspaceId,scope:'native-workspace-settings',editable:Boolean(control&&!control.disabled),settingsRevision:this.vm.metadata.settings_revision??0};
    }
    async changeNativeSettings(patch,{technicalWorkspaceId=null,control=null}={}) {
      const workspaceId=this.workspaceId,navigationEpoch=this.navigationEpoch,binding={...window.desktopAPI.workspace.binding()},metadata=this.vm.metadata,technical=technicalWorkspaceId?this.vm.technicalWorkspaces?.find(item=>item.technical_workspace_id===technicalWorkspaceId):null;
      const current=()=>{const next=window.desktopAPI.workspace.binding();return this.active&&this.workspaceId===workspaceId&&this.navigationEpoch===navigationEpoch&&(!technicalWorkspaceId||this.technicalWorkspaceId===technicalWorkspaceId)&&next?.projectId===binding.projectId&&next?.contextEpoch===binding.contextEpoch;};
      if(control)control.disabled=true;
      try{const result=await api.updateSettings({workspaceId,technicalWorkspaceId,patch,expectedWorkspaceSettingsRevision:metadata.settings_revision??0,...(technicalWorkspaceId?{expectedTechnicalSettingsRevision:technical?.settings_revision??0}:{})});if(current()){this.vm=result;this.render();try{await this.refreshLibrary({render:false});}catch(error){if(current())this.notify('Параметры сохранены, но список идей пока не обновлён.',true);}if(current())this.render();}return result;}
      catch(error){if(current())this.notify(String(error?.message||'Параметры не сохранены.').replace(/^Error invoking remote method '[^']+': (?:\w+Error: |Error: )?/u,''),true);throw error;}
      finally{if(control?.isConnected)control.disabled=false;}
    }
    async openDefault(subject = null, {navigationOnly = false} = {}) {
      const navigationEpoch = ++this.navigationEpoch;
      const recoverySnapshot = this.navigationSnapshot();
      try {
        this.entrySubject = subject?.subjectId ? subject : null;
        this.showLoadingShell(this.entrySubject ? "openingSubject" : "openingLast", this.entrySubject);
        // Browsing an existing idea is read-only. Only a subject selected from
        // the current canvas needs its latest edits committed before opening.
        const catalogPromise=api.catalog({fast:true,selectedSubjectType:this.entrySubject?.subjectType,selectedSubjectId:this.entrySubject?.subjectId});
        const localRememberedId=!this.entrySubject&&this.readRememberedWorkspaceId();
        if(localRememberedId){
          const opening=this.open(localRememberedId,{catalogLoaded:true,recoverySnapshot,navigationOnly,requireActive:true});
          const openingEpoch=this.navigationEpoch;
          const library=catalogPromise.then(catalog=>{
            if(openingEpoch===this.navigationEpoch)this.applyLibraryCatalog(catalog);
            return catalog;
          },error=>{if(openingEpoch===this.navigationEpoch)this.notify(error?.message||"Список проработок пока недоступен",true);return null;});
          if(await opening)return true;
          if(openingEpoch!==this.navigationEpoch)return;
          const catalog=await library;
          if(openingEpoch!==this.navigationEpoch)return;
          const fallback=(catalog?.items||[]).find(item=>item.status!=="ARCHIVED"&&item.workspace_id!==localRememberedId);
          if(fallback)return this.open(fallback.workspace_id,{catalogLoaded:true,recoverySnapshot,navigationOnly});
          if(catalog)return this.enterLibraryOnly(openingEpoch,{refresh:false});
          return false;
        }
        const catalog=await catalogPromise;
        if (navigationEpoch !== this.navigationEpoch) return;
        this.applyLibraryCatalog(catalog);
        if (!this.entrySubject) {
          const available = this.library.items.filter(item => item.status !== "ARCHIVED");
          const rememberedId = catalog.lastOpenedWorkspaceId || this.readRememberedWorkspaceId();
          const selected = available.find(item => item.workspace_id === rememberedId) || available[0];
          if (selected) return this.open(selected.workspace_id, {catalogLoaded:true,recoverySnapshot,navigationOnly});
          if (rememberedId && await this.openRememberedWorkspace(rememberedId, {catalogLoaded:true,recoverySnapshot,navigationOnly})) return true;
          if (navigationEpoch !== this.navigationEpoch) return;
          return this.enterLibraryOnly(navigationEpoch,{refresh:false});
        }
        const {subjectType, subjectId, subjectTitle} = this.entrySubject;
        const existing=(catalog.items||[]).filter(item=>String(item.subject?.id)===String(subjectId)&&(item.subject?.type||String(item.subject?.kind||"").toUpperCase())===subjectType).map(item=>({...item,idea_workspace_id:item.workspace_id}));
        if (navigationEpoch !== this.navigationEpoch) return;
        const available = existing.filter(item => item.status !== "ARCHIVED");
        const rememberedId = catalog.lastOpenedWorkspaceId || this.readRememberedWorkspaceId();
        const selected = available.find(item => item.idea_workspace_id === rememberedId) || available[0];
        if (selected) return this.open(selected.idea_workspace_id, {catalogLoaded:true,recoverySnapshot,navigationOnly});
        const related=subjectType==="CAPSULE"?await api.relatedGroups({subjectId}):[];
        if(navigationEpoch!==this.navigationEpoch)return;
        if (!existing.length && !related.length) {
          await this.enterLibraryOnly(navigationEpoch,{refresh:false});
          if (navigationEpoch !== this.navigationEpoch) return;
          return this.showWorkspaceChooser({subjectType, subjectId, subjectTitle, existing, related});
        }
        await this.enterLibraryOnly(navigationEpoch,{refresh:false});
        if (navigationEpoch !== this.navigationEpoch) return;
        this.showWorkspaceChooser({subjectType, subjectId, subjectTitle, existing, related});
      } catch (error) {
        if (navigationEpoch === this.navigationEpoch) {
          if (navigationOnly) this.showNavigationError(error,()=>{void this.openDefault(subject,{navigationOnly:true});});
          else {
            await this.restoreNavigationSnapshot(recoverySnapshot);
            this.notify(error?.message || "Не удалось открыть Idea Architect",true);
          }
        }
        return false;
      }

    }

    async openForSubject(subject) { return this.openDefault(subject); }

    cancelPendingNavigation() {
      const retired=this.navigationEpoch;
      this.navigationEpoch += 1;
      void api.cancelScreen?.(retired).catch(()=>{});
      this.entrySubject = null;
    }

    activateShell() {
      if(!this.active)this.generalExecutionEpoch++;
      this.active = true;
      void this.refreshGeneralExecution();
      this.syncModeTabs(true);
      this.root.hidden = false;
      document.getElementById("appShell").classList.add("ia-workbench-mode");
      this.localizeSearchChrome();
      if (this.searchPanel) this.searchPanel.hidden = !this.vm;
      this.stageStrip.classList.toggle("active", Boolean(this.vm));
      this.ensureChatVisible();
      if (document.getElementById("appShell")?.classList.contains("right-collapsed")) document.getElementById("toggleRight")?.click();
      if (this.libraryPanel) this.libraryPanel.hidden = false;
    }

    localizeSearchChrome() {
      document.getElementById("sidebarTitle").textContent = tr("navigation.search","Поиск в идее");
      document.getElementById("sidebarDescription").textContent = tr("navigation.searchDescription","Заголовки и текст документов");
    }

    showLoadingShell(kind = "opening", subject = null) {
      this.loading = true;
      this.workspaceId = null;
      this.technicalWorkspaceId = null;
      this.vm = null;
      this.activateShell();
      const fallback = {
        opening: "Открываем проработку идеи…",
        openingSubject: `Открываем проработку «${subject?.subjectTitle || "выбранного объекта"}»…`,
        openingLast: "Открываем последнюю проработку…",
        loadingStage: "Загружаем текущую стадию и документы…"
      };
      this.root.innerHTML = `<div class="ia-library-empty-stage ia-opening-stage" role="status" aria-live="polite"><div><span>✦</span><h2>Проработка идеи</h2><p>${esc(fallback[kind])}</p></div></div>`;
      const opening = this.root.querySelector(".ia-opening-stage"), i18n = window.CanvasI18n;
      i18n?.bind(opening.querySelector("h2"),"idea.navigation.loadingTitle");
      i18n?.bind(opening.querySelector("p"),"idea.navigation."+kind,kind === "openingSubject"
        ? {args:()=>({title:subject?.subjectTitle || i18n.t("idea.library.selectedObject")})} : undefined);
      this.root.append(this.stageStrip);
      this.stageStrip.classList.remove("active");
      this.stageStrip.replaceChildren();
      this.positionChrome();
    }

    showNavigationError(error,retry) {
      this.loading = false;
      const surface = document.createElement("div"), card = document.createElement("div");
      const heading = document.createElement("h2"), note = document.createElement("p"), button = document.createElement("button");
      surface.className = "ia-library-empty-stage ia-navigation-error";
      surface.setAttribute("role","status");
      heading.textContent = "Проработка идеи";
      note.textContent = "Данные идеи пока не загрузились. Можно перейти в другой раздел.";
      if (error?.message) note.title = error.message;
      button.type = "button";
      button.textContent = "Повторить загрузку";
      button.onclick = retry;
      button.dataset.iaNavigationRetry = "";
      card.append(heading,note,button);
      surface.append(card);
      this.root.replaceChildren(surface);
      const i18n = window.CanvasI18n;
      i18n?.bind(heading,"idea.navigation.loadingTitle");
      i18n?.bind(note,"idea.navigation.notLoaded");
      i18n?.bind(button,"idea.navigation.retry");
      this.positionChrome();
    }

    navigationSnapshot() {
      return {active:Boolean(this.active),workspaceId:this.workspaceId||null,technicalWorkspaceId:this.technicalWorkspaceId||null,vm:this.vm,entrySubject:this.entrySubject,foundationDraft:this.foundationDraft,exchangeState:this.exchangeState,camera:{...this.camera},cameraUserAdjusted:Boolean(this.cameraUserAdjusted)};
    }

    async restoreNavigationSnapshot(snapshot) {
      this.loading=false;
      if(snapshot?.active&&snapshot.workspaceId&&snapshot.vm){
        try {
          this.workspaceId=snapshot.workspaceId;
          this.technicalWorkspaceId=snapshot.technicalWorkspaceId;
          this.entrySubject=snapshot.entrySubject;
          this.foundationDraft=snapshot.foundationDraft;
          this.exchangeState=snapshot.exchangeState;
          this.camera={...snapshot.camera};
          this.cameraUserAdjusted=snapshot.cameraUserAdjusted;
          this.vm=await api.openWorkspace({workspaceId:snapshot.workspaceId});
          this.technicalWorkspaceId=this.vm.selectedTechnicalWorkspaceId||snapshot.technicalWorkspaceId;
          this.activateShell();
          this.render();
          return true;
        } catch (_) { /* Fall through to a fully unlocked canvas. */ }
      }
      try { await api.close(); } catch (_) {}
      if(this.active)await this.close({skipBackend:true,skipDraftFlush:true});
      return false;
    }

    async enterLibraryOnly(navigationEpoch = null,{refresh=true} = {}) {
      if (navigationEpoch !== null && navigationEpoch !== this.navigationEpoch) return;
      this.workspaceId = null;
      this.technicalWorkspaceId = null;
      this.vm = null;
      this.loading = false;
      this.activateShell();
      this.exchangeState = null;
      if(exchangeApi){const epoch=this.navigationEpoch;void exchangeApi.getState({capsuleId:this.entrySubject?.subjectType === "CAPSULE" ? this.entrySubject.subjectId : null}).then(value=>{if(epoch===this.navigationEpoch)this.exchangeState=value;}).catch(()=>{});}
      this.root.innerHTML = `<div class="ia-library-empty-stage"><div><span>✦</span><h2>Проработки идей</h2><p>${this.entrySubject ? `Для «${esc(this.entrySubject.subjectTitle || "выбранного объекта")}" ещё нет активной проработки.` : "Выберите существующую проработку слева или вернитесь на карту и выберите капсулу либо группу."}</p>${this.entrySubject?.subjectType === "CAPSULE" ? '<button type="button" data-library-new>+ Новая идея</button>' : ""}</div></div>`;
      this.observeExpandedStageLayout();
      this.root.querySelector("[data-library-new]")?.addEventListener("click", () => this.createForEntrySubject());
      this.bindExchange();
      if(refresh)await this.refreshLibrary({render:false});
      if (navigationEpoch !== null && navigationEpoch !== this.navigationEpoch) return;
      this.renderLibrary();
      this.positionChrome();
    }

    showWorkspaceChooser({subjectType, subjectId, subjectTitle, existing, related = []}) {
      const dialog = document.createElement("div");
      dialog.className = "ia-dialog-overlay ia-workspace-chooser";
      dialog.innerHTML = `<div class="ia-dialog-card"><h2>Идеи для объекта</h2><p>Продолжите существующую идею или создайте независимое основание для капсулы.</p><div class="ia-workspace-choices">${existing.map(item => item.status === "ARCHIVED" ? `<button type="button" data-restore-workspace="${esc(item.idea_workspace_id)}"><span title="${esc(item.title)}">${esc(item.title)}</span><small data-ia-chooser-archived>В архиве · восстановить</small></button>` : `<button type="button" data-workspace="${esc(item.idea_workspace_id)}"><span title="${esc(item.title)}">${esc(item.title)}</span><small data-ia-chooser-stage="${esc(item.current_stage)}">${esc(item.current_stage)}</small></button>`).join("")}</div><div class="ia-dialog-actions"><button type="button" data-cancel>Отмена</button>${subjectType === "CAPSULE" ? '<button type="button" class="primary" data-new>+ Новая идея</button>' : ""}</div></div>`;
      document.body.append(dialog);
      const i18n = window.CanvasI18n;
      const captions = [
        ["h2","idea.navigation.chooserTitle"],
        ["p","idea.navigation.chooserDescription"],
        ["[data-cancel]","action.cancel"],
        ["[data-new]","idea.library.startNew"],
        ["[data-ia-chooser-archived]","idea.navigation.archived"]
      ];
      for (const [selector,key] of captions) {
        for (const node of dialog.querySelectorAll(selector)) i18n?.bind(node,key);
      }
      for (const node of dialog.querySelectorAll("[data-ia-chooser-stage]")) {
        const stage = node.dataset.iaChooserStage;
        if (STAGES.includes(stage)) i18n?.bind(node,"idea.stage."+stage);
      }
      dialog.onclick = async event => {
        if (event.target.closest("[data-cancel]") || event.target === dialog) return dialog.remove();
        const workspace = event.target.closest("[data-workspace]");
        if (workspace) { dialog.remove(); await this.open(workspace.dataset.workspace); }
        const restore = event.target.closest("[data-restore-workspace]");
        if (restore) { await api.archive({workspaceId:restore.dataset.restoreWorkspace,archived:false}); dialog.remove(); await this.open(restore.dataset.restoreWorkspace); }
        if (event.target.closest("[data-new]")) {
          const created = await api.create({subjectType, subjectId, subjectTitle, autonomyMode: "COLLABORATIVE",flowVersion:2});
          dialog.remove(); await this.open(created.metadata.idea_workspace_id);
        }
      };
    }

    async createForEntrySubject() {
      if (!this.entrySubject || this.entrySubject.subjectType !== "CAPSULE") return this.notify("Новая идея создаётся из секции капсулы", true);
      if(!await this.persistCanvas())return;
      const {subjectType, subjectId, subjectTitle} = this.entrySubject;
      const created = await api.create({subjectType,subjectId,subjectTitle,autonomyMode:"COLLABORATIVE",flowVersion:2});
      await this.open(created.metadata.idea_workspace_id);
      this.library.expandedSectionIds.add(String(subjectId));this.renderLibrary();window.SidebarPanels.select(this.libraryPanel,"ideas");
    }

    async createFoundationForCapsule(subject) {
      if(!await this.persistCanvas())return;
      const created = await api.create({subjectType:"CAPSULE",subjectId:subject.id,subjectTitle:subject.title,autonomyMode:"COLLABORATIVE",flowVersion:2});
      await this.open(created.metadata.idea_workspace_id);
      this.library.expandedSectionIds.add(String(subject.id));this.renderLibrary();window.SidebarPanels.select(this.libraryPanel,"ideas");
    }

    async open(workspaceId, {catalogLoaded = false, recoverySnapshot = null, navigationOnly = false, stage = null, technicalWorkspaceId = null, stillCurrent = () => true, requireActive = false} = {}) {
      if(!stillCurrent())return false;
      const navigationEpoch = ++this.navigationEpoch;
      const current=()=>navigationEpoch===this.navigationEpoch&&stillCurrent();
      const previous = recoverySnapshot || this.navigationSnapshot();
      try {
        if (!this.active || this.workspaceId !== workspaceId || !this.vm) this.showLoadingShell("loadingStage");
        this.workspaceId = workspaceId;
        this.foundationDraft = this.detachedFoundationDrafts.get(this.foundationDraftKey(workspaceId))??null;
        this.exchangeState = null;
        const loaded = await api.readScreen({workspaceId,stage,technicalWorkspaceId,epoch:navigationEpoch});
        if (!current()) return;
        if(requireActive&&loaded.metadata?.status==="ARCHIVED")return false;
        this.vm = loaded;
        this.technicalWorkspaceId = this.vm.selectedTechnicalWorkspaceId;
        this.loading = false;
        const cameraKey = this.technicalWorkspaceId && stageScopeNeedsTechnical(this.currentStage()) ? `technical:${this.technicalWorkspaceId}` : "idea";
        const saved = this.vm.viewState?.cameras?.[cameraKey] || this.vm.viewState?.camera || {};
        this.camera = {zoom: Math.max(.1, Number(saved.zoom) || INITIAL_WORKBENCH_ZOOM), panX: Number(saved.pan_x) || 0, panY: Number(saved.pan_y) || 0};
        this.cameraUserAdjusted = this.vm.viewState?.camera_initialized === true;
        this.activateShell();
        this.render();
        if (this.vm.viewState?.camera_initialized !== true) {
          this.focusStageCamera(this.currentStage());
          this.vm.viewState.camera_initialized = true;
        }
        this.rememberWorkspace(workspaceId);
        window.dispatchEvent(new Event("vsc-idea-architect-route-changed"));
        if (!catalogLoaded) void this.refreshLibrary({render:true,fast:true}).catch(()=>{});
        if(current())void api.openScreenChat({workspaceId,stage:loaded.viewedStage,technicalWorkspaceId:this.technicalWorkspaceId,epoch:navigationEpoch}).catch(error=>{if(current())this.notify(error?.message||"Чат временно недоступен",true);});
        return true;
      } catch (error) {
        if (current()) {
          void api.cancelScreen?.(navigationEpoch).catch(()=>{});
          if (navigationOnly) {
            this.showNavigationError(error,()=>{void this.open(workspaceId,{catalogLoaded,navigationOnly:true,stage,technicalWorkspaceId});});
          } else {
            await this.restoreNavigationSnapshot(previous);
            this.notify(error?.message || "Не удалось войти в идею",true);
          }
        }
        return false;
      }
    }

    rememberedWorkspaceStorageKey() {
      const project = typeof activeProjectPath === "string" && activeProjectPath ? activeProjectPath : "global";
      return `vsc-idea-last-workspace-v2:${project.toLowerCase()}`;
    }
    readRememberedWorkspaceId() {
      try { return localStorage.getItem(this.rememberedWorkspaceStorageKey()) || null; } catch (_) { return null; }
    }
    rememberWorkspace(workspaceId) {
      try { localStorage.setItem(this.rememberedWorkspaceStorageKey(), String(workspaceId));this.persistSessionRoute(); } catch (_) {}
    }
    async openRememberedWorkspace(workspaceId, options = {}) {
      try {
        return Boolean(await this.open(workspaceId, options));
      } catch (_) {
        return false;
      }
    }

    sessionRouteStorageKey(){const projectId=window.desktopAPI?.workspace?.binding?.()?.projectId||"global";return `vsc-workspace-route-v2:${projectId}:idea-architect`;}
    persistSessionRoute(){if(!this.workspaceId)return;try{localStorage.setItem(this.sessionRouteStorageKey(),JSON.stringify({workspaceId:this.workspaceId,stage:this.currentStage(),technicalWorkspaceId:this.technicalWorkspaceId||null}));}catch(_){}}
    sessionState() {
      const current=this.workspaceId?{workspaceId:this.workspaceId,stage:this.currentStage(),technicalWorkspaceId:this.technicalWorkspaceId||null}:null;
      if(current){this.persistSessionRoute();return current;}
      try{return JSON.parse(localStorage.getItem(this.sessionRouteStorageKey())||"null")||{};}catch(_){return {};}
    }

    async restoreSession(value = {}, stillCurrent = () => true) {
      if(!stillCurrent())return false;
      const workspaceId=String(value.workspaceId||"").trim();
      if(!workspaceId)return this.openDefault();
      const technicalWorkspaceId=String(value.technicalWorkspaceId||"").trim()||null;
      const stage=String(value.stage||"").trim()||null;
      return Boolean(await this.open(workspaceId,{stage,technicalWorkspaceId,stillCurrent,navigationOnly:true}));
    }

    ensureChatVisible() {
      const body = document.getElementById("workspaceBody");
      if (body?.classList.contains("codex-collapsed")) document.getElementById("toggleCodexChat")?.click();
    }

    leaveWorkspace() {
      if(!this.active)return true;
      const workspaceId=this.workspaceId;
      void this.flushFoundationDraft().catch(error=>this.notify(error?.message||"Черновик прежней идеи ещё не сохранён",true));
      if(workspaceId)void api.close({workspaceId,navigationOnly:true}).catch(error=>this.notify(error?.message||"Не удалось отсоединить прежний чат",true));
      void this.close({skipBackend:true,skipDraftFlush:true});
      return true;
    }

    async close({skipBackend = false,skipDraftFlush = false} = {}) {
      if(window.CanvasContextMenus?.debug().owner==="idea-architect")window.CanvasContextMenus.close({reason:"owner-close"});
      this.stopExchangePolling();
      this.cancelPendingNavigation();
      if (!this.active) return;
      try { if(!skipDraftFlush)await this.flushFoundationDraft(); }
      catch (error) { this.notify(error?.message||"Не удалось сохранить основание идеи",true); return; }
      this.stopWheelPan({persist:false});
      this.stopWheelStep({persist:false});
      try { if (!skipBackend) await api.close(); }
      catch (error) { return this.notify(error?.message || "Нельзя закрыть Idea Architect во время ответа", true); }
      this.active = false;
      window.CanvasUiKit?.unmount(this.root);
      this.generalExecutionEpoch++;
      this.generalExecution=null;this.generalExecutionRequest=null;window.SharedChatView?.get(document.querySelector('#codexChatPanel .codex-composer'))?.setExecution(null);
      clearInterval(this.planPollTimer);this.planPollTimer=null;this.planDetailsOverlay?.remove();this.planDetailsOverlay=null;
      this.loading = false;
      this.busy = false;
      this.operationProgress = null;
      this.livePhaseOperation = null;
      this.phaseBusyToken = null;
      clearTimeout(this.phaseOperationRefreshTimer);
      void this.foundationVoiceController?.destroy();
      this.foundationVoiceController = null;
      this.stageLayoutObserver.disconnect();
      this.observedStageZone = null;
      this.observedStageHeight = null;
      if (this.stageLayoutFrame !== null) cancelAnimationFrame(this.stageLayoutFrame);
      this.stageLayoutFrame = null;
      clearTimeout(this.rasterTimer);
      clearTimeout(this.foundationSaveTimer);
      this.rasterTimer = null;
      this.workspaceId = null;
      this.vm = null;
      this.exchangePanelOpen = false;
      this.actionMenuOpen = false;
      this.actionMenuSection = null;
      this.actionMenuConfirm = null;
      this.actionMenuPoint = null;
      this.actionMenuDirection = "left";
      this.root.hidden = true;
      this.root.replaceChildren();
      this.stageStrip.classList.remove("active");
      this.stageStrip.replaceChildren();
      document.getElementById("ideaArchitectChatSettings")?.remove();
      if (this.libraryPanel) { this.libraryPanel.hidden = true; this.libraryPanel.replaceChildren(); }
      for(const home of this.sidebarHomes){if(home.next?.parentNode===home.parent)home.parent.insertBefore(home.node,home.next);else home.parent.append(home.node);}
      this.sidebarRight?.remove();this.sidebarRight=null;this.sidebarInfo=null;
      if (this.searchPanel) { this.searchPanel.hidden = true; this.searchPanel.replaceChildren(); }
      document.getElementById("appShell").classList.remove("ia-workbench-mode");
      document.getElementById("sidebarTitle").textContent = "Элементы схемы";
      document.getElementById("sidebarDescription").textContent = "";
      this.syncModeTabs(false);
      window.dispatchEvent(new Event("vsc-idea-architect-route-changed"));
      window.updateTransform?.();
    }

    syncModeTabs(active) {
      if(typeof window.setActiveWorkspaceSection==="function")window.setActiveWorkspaceSection(active?"idea-architect":(document.getElementById("appShell")?.classList.contains("code-map-mode")?"code":"ideas"),{persist:false});
      const idea = document.getElementById("ideaMapView");
      const architect = document.getElementById("ideaArchitectView");
      const code = document.getElementById("codeMapView");
      const codeMode = document.getElementById("appShell")?.classList.contains("code-map-mode");
      idea?.classList.toggle("active", !active && !codeMode);
      architect?.classList.toggle("active", active);
      code?.classList.toggle("active", !active && codeMode);
      idea?.setAttribute("aria-selected", String(!active && !codeMode));
      architect?.setAttribute("aria-selected", String(active));
      code?.setAttribute("aria-selected", String(!active && codeMode));
    }

    applyLibraryCatalog(catalog,{render=true}={}) {
      this.library.items=catalog.items||[];
      this.library.capsuleSections=catalog.capsule_sections||[];
      this.library.groupItems=catalog.group_items||[];
      this.library.lastOpenedWorkspaceId=catalog.lastOpenedWorkspaceId||null;
      for(const section of this.library.capsuleSections)if(section.is_selected||section.is_active||section.is_last_opened)this.library.expandedSectionIds.add(String(section.subject.id));
      if(render)this.renderLibrary();
    }

    async refreshLibrary({render = true, fast = false} = {}) {
      const epoch=this.navigationEpoch,projectPath=activeProjectPath,request={fast,query:this.library.query,completion:this.library.completion,subjectType:this.library.subjectType,selectedSubjectType:this.entrySubject?.subjectType,selectedSubjectId:this.entrySubject?.subjectId};
      const result = await api.catalog(request);
      if(epoch!==this.navigationEpoch||projectPath!==activeProjectPath||request.query!==this.library.query||request.completion!==this.library.completion||request.subjectType!==this.library.subjectType)return result;
      this.applyLibraryCatalog(result,{render});
      return result;
    }

    libraryCardHtml(item) {
      const expanded = this.library.expandedId === item.workspace_id;
      const active = this.workspaceId === item.workspace_id;
      const subjectType = item.subject?.type || String(item.subject?.kind || "").toUpperCase();
      const subjectLabel = subjectType === "GROUP" ? "Группа" : "Капсула";
      const status = item.status === "ARCHIVED" ? "В архиве" : item.current_stage === "FOUNDATION" ? "Фаза 0" : item.technical_completed ? "Технически готово" : item.idea_completed ? "Идея готова" : "В работе";
      const matched = (item.matched_documents || []).map(path => documentTitle({relativePath:path})).join(", ");
      const steps = STAGES.map(stage => `<span class="${(item.completed_stages || []).includes(stage) ? "complete" : stage === item.current_stage ? "current" : ""}" title="${esc(STAGE_META[stage].title)}"></span>`).join("");
      return `<article class="ia-library-card ${esc(item.category)}${active ? " active" : ""}${item.stale ? " stale" : ""}${item.current_stage === "FOUNDATION" ? " ia-library-card-foundation" : ""}" data-library-card="${esc(item.workspace_id)}">
        <button class="ia-library-card-summary" type="button" data-library-toggle="${esc(item.workspace_id)}" aria-expanded="${expanded}">
          <span class="ia-library-card-mark">${subjectType === "GROUP" ? "Г" : "К"}</span>
          <span class="ia-library-card-copy"><strong title="${esc(item.title)}">${esc(item.title)}</strong><small>${subjectLabel} · ${esc(item.subject?.title || "Без названия")} · ${esc(AUTONOMY_LABELS[item.autonomy_mode] || "")}</small></span>
          <span class="ia-library-chevron">${expanded ? "▾" : "▸"}</span>
        </button>
        <div class="ia-library-card-state"><span class="ia-library-status">${status}</span>${item.stale ? '<span class="ia-library-stale">Источник изменён</span>' : ""}<time>${formatDateTime(item.updated_at)}</time></div>
        <div class="ia-library-progress" aria-label="Прогресс стадий">${steps}</div>
        ${expanded ? `<div class="ia-library-card-details">
          <dl><div><dt>Текущая стадия</dt><dd>${esc(STAGE_META[item.current_stage]?.title || item.current_stage)}</dd></div><div><dt>Режим</dt><dd>${esc(AUTONOMY_LABELS[item.autonomy_mode] || item.autonomy_mode || "—")}</dd></div><div><dt>Создано</dt><dd>${formatDateTime(item.created_at)}</dd></div>${matched ? `<div><dt>Найдено в документах</dt><dd>${esc(matched)}</dd></div>` : ""}</dl>
          <div class="ia-library-card-actions"><button type="button" data-library-delete="${esc(item.workspace_id)}" title="Удалить эту идею и её документы">Удалить</button>${item.status === "ARCHIVED" ? `<button type="button" data-library-restore="${esc(item.workspace_id)}">Восстановить</button>` : `<button class="primary" type="button" data-library-open="${esc(item.workspace_id)}">Открыть</button><button type="button" data-library-archive="${esc(item.workspace_id)}">В архив</button>`}</div>
        </div>` : ""}
      </article>`;
    }

    async deleteIdea(workspaceId){
      try{
        const preview = await api.previewWorkspaceDeletion({workspaceId});
        const message = tr('library.deleteConfirm',
          `Удалить идею «${preview.title}» и её документы? Файлов: ${preview.fileCount}. Опубликованные пакеты и переданные задачи сохранятся.`,
          {title:preview.title,count:preview.fileCount});
        if (!window.confirm(message)) return;
        const result=await api.deleteWorkspace({workspaceId,previewId:preview.previewId,expectedRevision:preview.revision,confirmed:true});
        if(!result.deleted){this.notify(result.reason||tr('library.deletePending','Остановка идеи ещё подтверждается. Повторите удаление позже.'));await this.refreshLibrary();return;}
        if(this.workspaceId===workspaceId)await this.close();else await this.refreshLibrary();this.notify(tr('library.deleted','Идея удалена'));
      }catch(error){this.notify(String(error.message||error));}
    }

    libraryResultCount() {
      const count = this.library.items.length;
      const locale = window.CanvasI18n?.getState().applied?.locale || 'ru';
      const category = locale === 'en'
        ? (count === 1 ? 'one' : 'many')
        : new Intl.PluralRules('ru').select(count);
      const fallback = {one:'результат',few:'результата',many:'результатов'};
      return tr('library.results.'+category,count+' '+fallback[category],{count});
    }
    renderLibrary() {
      if (!this.libraryPanel || !this.active) return;
      const filters = [["all","Все"],["in_progress","В работе"],["complete","Готовые"],["archived","Архив"]];
      this.libraryPanel.hidden = false;
      const capsuleHtml = (this.library.capsuleSections || []).map(section => {
        const id=String(section.subject.id),expanded=this.library.expandedSectionIds.has(id);
        return `<section class="ia-library-section${section.subject_availability === "MISSING" ? " missing" : ""}" data-library-section="${esc(id)}"><header><button type="button" data-library-section-toggle="${esc(id)}" aria-expanded="${expanded}"><span>${expanded ? "▾" : "▸"}</span><strong>${esc(section.subject.title || id)}</strong><small>${section.items.length}</small></button>${section.subject_availability === "AVAILABLE" ? `<button type="button" data-library-section-new="${esc(id)}" data-library-section-title="${esc(section.subject.title || id)}" title="Новая идея">＋ Новая идея</button>` : '<em>Капсула отсутствует</em>'}</header>${expanded ? `<div class="ia-library-section-items">${section.items.length ? section.items.map(item=>this.libraryCardHtml(item)).join("") : '<div class="ia-library-section-empty">Идей пока нет</div>'}</div>` : ""}</section>`;
      }).join("");
      const groupHtml = (this.library.groupItems || []).length ? `<section class="ia-library-section ia-library-groups"><header><div><strong>Групповые идеи</strong><small>${this.library.groupItems.length}</small></div></header><div class="ia-library-section-items">${this.library.groupItems.map(item=>this.libraryCardHtml(item)).join("")}</div></section>` : "";
      const libraryMarkup = `<header class="ia-library-header"><div class="ia-library-title"><div><strong>Проработки идей</strong><small data-ia-library-total>${esc(this.libraryResultCount())}</small></div></div><label class="ia-library-search"><span>⌕</span><input type="search" value="${esc(this.library.query)}" placeholder="Поиск по идеям и документам…" autocomplete="off"></label><div class="ia-library-filter-row"><div class="ia-library-filters">${filters.map(([value,label]) => `<button type="button" data-library-filter="${value}" class="${this.library.completion === value ? "active" : ""}">${label}</button>`).join("")}</div><select data-library-subject aria-label="Тип источника"><option value="all">Все объекты</option><option value="CAPSULE"${this.library.subjectType === "CAPSULE" ? " selected" : ""}>Капсулы</option><option value="GROUP"${this.library.subjectType === "GROUP" ? " selected" : ""}>Группы</option></select></div></header><div class="ia-library-list">${capsuleHtml}${groupHtml}${!capsuleHtml&&!groupHtml ? `<div class="ia-library-no-results"><span>⌕</span><strong>Ничего не найдено</strong><small>Измените поиск или фильтр.</small></div>` : ""}</div>`;
      const list=this.libraryPanel.querySelector('[data-sidebar-page="ideas"]');
      window.SidebarPanels.set(list||this.libraryPanel,libraryMarkup);
      this.bindLibrary();
      this.renderSidebarPanels();
      this.localizePresentation();
    }

    renderSidebarPanels() {
      if (!this.active || !this.libraryPanel) return;
      const left=document.getElementById("leftSidebar"),right=document.getElementById("inspector");
      if(this.libraryPanel.parentNode!==left)left.append(this.libraryPanel);
      if(!this.sidebarRight){
        this.sidebarRight=document.createElement("section");this.sidebarRight.className="ia-sidebar-right";
        this.sidebarInfo=document.createElement("section");this.sidebarInfo.className="sidebar-page";
        this.sidebarRight.append(this.sidebarInfo);right.append(this.sidebarRight);
      }
      this.sidebarRight.hidden=false;
      if(this.searchPanel?.parentNode!==this.sidebarRight)this.sidebarRight.append(this.searchPanel);
      this.sidebarSubjects=(window.getIdeaCapsuleSubjects?.()||[]).map(subject=>({subject}));
      if(!this.libraryPanel.querySelector('[data-sidebar-page="ideas"]')){
        const list=document.createElement("section");list.className="sidebar-page ia-sidebar-list";list.dataset.sidebarPage="ideas";
        list.append(...this.libraryPanel.childNodes);
        const create=document.createElement("section");create.className="sidebar-page ia-sidebar-create";create.dataset.sidebarPage="new";
        const subjects=this.sidebarSubjects;
        create.innerHTML=`<section class="sidebar-section"><header>Новая проработка</header><div class="sidebar-section-body"><select data-ia-create-subject aria-label="Исходная капсула"><option value="">Выберите капсулу</option>${subjects.map(item=>`<option value="${esc(item.subject.id)}">${esc(item.subject.title||item.subject.id)}</option>`).join("")}</select><button type="button" class="primary" data-ia-create-foundation disabled>Создать проработку</button></div></section>`;
        const select=create.querySelector("select"),button=create.querySelector("button");
        select.onchange=()=>{button.disabled=!select.value;};
        button.onclick=async()=>{const subject=this.sidebarSubjects.find(item=>String(item.subject.id)===select.value)?.subject;if(!subject||button.disabled)return;button.disabled=true;try{await this.createFoundationForCapsule(subject);}catch(error){this.notify(error.message,true);}finally{if(button.isConnected)button.disabled=!select.value;}};
        this.libraryPanel.append(create,list);
        window.SidebarPanels.tabs(this.libraryPanel,[{key:"new",title:"Новая идея",localeKey:"nav.newIdea",page:create},{key:"ideas",title:"Идеи",localeKey:"nav.ideas",page:list}],{selected:"ideas"});
      }
      const sourceSelect=this.libraryPanel.querySelector('[data-ia-create-subject]');
      if(sourceSelect){const signature=JSON.stringify(this.sidebarSubjects.map(item=>[item.subject.id,item.subject.title]));if(sourceSelect.dataset.subjects!==signature){const prior=sourceSelect.value;window.SidebarPanels.set(sourceSelect,'<option value="">Выберите капсулу</option>'+this.sidebarSubjects.map(item=>'<option value="'+esc(item.subject.id)+'">'+esc(item.subject.title)+'</option>').join(''));sourceSelect.value=this.sidebarSubjects.some(item=>String(item.subject.id)===prior)?prior:'';sourceSelect.dataset.subjects=signature;this.libraryPanel.querySelector('[data-ia-create-foundation]').disabled=!sourceSelect.value;}}
      const metadata=this.vm?.metadata,stage=this.currentStage(),documents=metadata&&stage!=="FOUNDATION"?this.stageDocuments(stage):[];
      window.SidebarPanels.set(this.sidebarInfo,metadata?`<section class="sidebar-section"><header>${esc(metadata.title||metadata.subject?.title||"Проработка идеи")}</header><div class="sidebar-section-body project-mode-facts"><span>Этап</span><b>${esc(STAGE_META[stage]?.title||stage)}</b><span>Источник</span><b>${esc(metadata.subject?.title||metadata.subject?.id||"")}</b><span>Режим</span><b>${esc(({COLLABORATIVE:"Совместно",USER_LEADS:"Вы ведёте",AI_LEADS:"ИИ ведёт",AUTONOMOUS:"Автономно"})[metadata.autonomy_mode]||metadata.autonomy_mode||"")}</b></div></section>${documents.length?`<section class="sidebar-section"><header>Документы этапа</header><div class="sidebar-section-body">${documents.map(doc=>`<button type="button" class="ia-sidebar-document" data-ia-sidebar-document="${esc(doc.relativePath)}">${esc(doc.relativePath)}</button>`).join("")}</div></section>`:""}`:'<p class="project-mode-empty">Выберите проработку идеи слева.</p>');
      this.sidebarInfo.querySelectorAll('[data-ia-sidebar-document]').forEach(button=>{button.onclick=()=>this.openDocumentSearchResult({stage,relativePath:button.dataset.iaSidebarDocument,line:0});});
      window.SidebarPanels.tabs(this.sidebarRight,[{key:"info",title:"Сведения",localeKey:"sidebar.info",page:this.sidebarInfo},{key:"search",title:"Поиск",localeKey:"action.search",page:this.searchPanel}],{selected:"info"});
    }

    bindLibrary() {
      const search = this.libraryPanel.querySelector(".ia-library-search input");
      if (search) search.oninput = event => { this.library.query = event.target.value; clearTimeout(this.library.timer); this.library.timer = setTimeout(async () => { await this.refreshLibrary(); const input = this.libraryPanel.querySelector(".ia-library-search input"); input?.focus(); input?.setSelectionRange(input.value.length, input.value.length); }, 180); };
      this.libraryPanel.querySelectorAll("[data-library-section-toggle]").forEach(button => button.onclick=()=>{const id=button.dataset.librarySectionToggle;this.library.expandedSectionIds.has(id)?this.library.expandedSectionIds.delete(id):this.library.expandedSectionIds.add(id);this.renderLibrary();});
      this.libraryPanel.querySelectorAll("[data-library-section-new]").forEach(button => button.onclick=()=>this.createFoundationForCapsule({id:button.dataset.librarySectionNew,title:button.dataset.librarySectionTitle}));
      this.libraryPanel.querySelectorAll("[data-library-filter]").forEach(button => button.onclick = async () => { this.library.completion = button.dataset.libraryFilter; await this.refreshLibrary(); });
      const subject = this.libraryPanel.querySelector("[data-library-subject]");
      if (subject) subject.onchange = async event => { this.library.subjectType = event.target.value; await this.refreshLibrary(); };
      this.libraryPanel.querySelectorAll("[data-library-toggle]").forEach(button => button.onclick = () => { this.library.expandedId = this.library.expandedId === button.dataset.libraryToggle ? null : button.dataset.libraryToggle; this.renderLibrary(); });
      this.libraryPanel.querySelectorAll("[data-library-open]").forEach(button => button.onclick = () => this.open(button.dataset.libraryOpen));
      this.libraryPanel.querySelectorAll("[data-library-restore]").forEach(button => button.onclick = async () => { await api.archive({workspaceId:button.dataset.libraryRestore,archived:false}); await this.open(button.dataset.libraryRestore); });
      this.libraryPanel.querySelectorAll('[data-library-delete]').forEach(button=>button.onclick=()=>this.deleteIdea(button.dataset.libraryDelete));
      this.libraryPanel.querySelectorAll("[data-library-archive]").forEach(button => button.onclick = async () => { const id = button.dataset.libraryArchive; await api.archive({workspaceId:id,archived:true}); if (id === this.workspaceId) { this.notify("Идея перемещена в архив"); await this.close(); } else await this.refreshLibrary(); });
    }

    documentSearchResults() {
      const query = this.documentSearch.query.trim();
      if (!query || !this.vm) return [];
      const normalized = query.toLocaleLowerCase();
      const mode = this.documentSearch.mode;
      const results = [];
      for (const stage of STAGES) {
        if (!this.stageAccess(stage).available) continue;
        for (const document of this.stageDocuments(stage)) {
          const lines = String(document.content || "").split(/\r?\n/);
          let currentHeading = documentTitle(document);
          for (const [line, raw] of lines.entries()) {
            const heading = raw.match(/^(#{1,3})\s+(.+)$/);
            const text = (heading ? heading[2] : raw).trim();
            if (heading) currentHeading = heading[2].trim() || currentHeading;
            if (!text || !text.toLocaleLowerCase().includes(normalized)) continue;
            const kind = heading ? "heading" : "text";
            if (mode !== "all" && mode !== kind) continue;
            const context = [lines[line - 1], raw, lines[line + 1]].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
            results.push({stage, relativePath:document.relativePath, line, kind, title:documentTitle(document), heading:currentHeading, context});
            if (results.length >= 120) return results;
          }
        }
      }
      return results;
    }

    renderDocumentSearch() {
      if (!this.searchPanel) return;
      this.searchPanel.hidden = !this.active || !this.vm;
      if (this.searchPanel.hidden) return;
      const results = this.documentSearchResults();
      const modeLabels = {all:"Всё", heading:"Только заголовки", text:"Только текст"};
      const query = this.documentSearch.query.trim();
      const list = query ? (results.length ? results.map((item, index) => `<button class="ia-document-search-result" type="button" data-document-search-result="${index}" data-stage="${esc(item.stage)}" data-path="${esc(item.relativePath)}" data-line="${item.line}" title="${esc(`${STAGE_META[item.stage].title} · ${item.title}`)}"><span class="ia-document-search-result-head"><strong>${esc(item.title)}</strong><em>${esc(STAGE_META[item.stage].title)}</em></span><small>${item.kind === "heading" ? '<span data-document-search-kind>Заголовок · </span>' : ""}${markMatch(item.context, query)}</small></button>`).join("") : `<div class="ia-document-search-empty">Ничего не найдено.</div>`) : `<div class="ia-document-search-empty">Введите фразу, чтобы искать по доступным документам идеи.</div>`;
      this.documentSearchRendered={query,results,mode:this.documentSearch.mode};
      this.searchPanel.innerHTML = `<header class="ia-document-search-head"><div><strong>Поиск по идее</strong><small>${query ? `Найдено: ${results.length}` : "Документы текущей проработки"}</small></div><button type="button" class="ia-document-search-filter" data-document-search-filter title="Режим поиска: ${modeLabels[this.documentSearch.mode]}" aria-label="Выбрать режим поиска" aria-expanded="${this.documentSearch.menuOpen}">≡</button></header><div class="ia-document-search-input"><span aria-hidden="true">⌕</span><input type="search" data-document-search-input value="${esc(this.documentSearch.query)}" placeholder="Поиск по заголовкам и тексту" autocomplete="off"></div>${this.documentSearch.menuOpen ? `<div class="ia-document-search-modes" role="menu">${Object.entries(modeLabels).map(([value,label]) => `<button type="button" role="menuitemradio" aria-checked="${this.documentSearch.mode === value}" data-document-search-mode="${value}" class="${this.documentSearch.mode === value ? "active" : ""}">${esc(label)}</button>`).join("")}</div>` : ""}<div class="ia-document-search-results">${list}</div>`;
      const input = this.searchPanel.querySelector("[data-document-search-input]");
      if (input) input.oninput = event => { this.documentSearch.query = event.target.value; this.renderDocumentSearch(); const next = this.searchPanel.querySelector("[data-document-search-input]"); next?.focus(); next?.setSelectionRange(next.value.length, next.value.length); };
      this.searchPanel.querySelector("[data-document-search-filter]")?.addEventListener("click", () => { this.documentSearch.menuOpen = !this.documentSearch.menuOpen; this.renderDocumentSearch(); });
      this.searchPanel.querySelectorAll("[data-document-search-mode]").forEach(button => button.onclick = () => { this.documentSearch.mode = button.dataset.documentSearchMode; this.documentSearch.menuOpen = false; this.renderDocumentSearch(); });
      this.searchPanel.querySelectorAll("[data-document-search-result]").forEach(button => button.onclick = () => this.openDocumentSearchResult({stage:button.dataset.stage, relativePath:button.dataset.path, line:Number(button.dataset.line)}));
      window.SidebarPanels.refresh(this.sidebarRight);
      this.localizePresentation();
    }

    async openDocumentSearchResult({stage, relativePath, line}) {
      if (!this.stageAccess(stage).available) return this.notify("Этот этап пока недоступен", true);
      if (this.currentStage() !== stage) await this.openStage(stage);
      const sheet = [...this.root.querySelectorAll(".ia-document")].find(item => item.dataset.docStage === stage && item.dataset.docPath === relativePath);
      if (!sheet) return;
      const target = sheet.querySelector(`[data-doc-line="${Number(line)}"]`) || sheet;
      this.focusCanvasElement(target, {horizontalTarget: sheet});
      target.classList.add("ia-document-search-hit");
      setTimeout(() => target.classList.remove("ia-document-search-hit"), 1200);
    }

    async refresh() {
      if (!this.active) return;
      if (!this.workspaceId) return this.refreshLibrary();
      const epoch=this.navigationEpoch,workspaceId=this.workspaceId;
      const loaded=await api.readScreen({workspaceId,technicalWorkspaceId:this.technicalWorkspaceId,stage:this.currentStage(),epoch});
      if(!this.active||epoch!==this.navigationEpoch||workspaceId!==this.workspaceId)return;
      this.vm=loaded;
      await this.refreshLibrary({render:false,fast:true});
      if(this.active&&epoch===this.navigationEpoch&&workspaceId===this.workspaceId)this.render();
    }

    async send({text, replyTo = null, clientRequestId = null}) {
      if (!this.vm || !this.workspaceId) { this.notify("Сначала откройте или создайте проработку идеи", true); return null; }
      const stage = this.currentStage();
      const conversationTarget=this.chatTarget();
      const result = await api.send({workspaceId: this.workspaceId, technicalWorkspaceId: this.technicalWorkspaceId, stage, text, replyTo, clientRequestId, conversationTarget, expectedRevision: this.currentRevision(stage)});
      this.lastSendResult = result;
      // Delivery is settled by api.send. Catalog and canvas refresh are
      // presentation work; their failure must not make the composer retry a
      // turn whose response and documents have already been committed.
      try {
        if (result.ideaArchitect?.viewModel) {
          this.vm = result.ideaArchitect.viewModel;
          await this.refreshLibrary({render:false});
          this.render();
        } else await this.refresh();
      } catch (error) {
        console.warn("Idea Architect post-send refresh failed", error);
        if (result.ideaArchitect?.committed === true) this.notify("Ответ сохранён, но экран не обновился. Откройте эту проработку снова.", true);
        else this.notify("Не удалось обновить экран проработки. Откройте её снова.", true);
      }
      if (result.ideaArchitect?.refreshWarning) this.notify(result.ideaArchitect.refreshWarning, true);
      return result;
    }

    stageDocuments(stage) {
      const real = (this.vm.documents || []).filter(item => documentStage(item) === stage);
      const byPath = new Map(real.map(item => [item.relativePath, item]));
      for (const relativePath of expectedDocuments(stage)) if (!byPath.has(relativePath)) byPath.set(relativePath, {scope: stage.startsWith("IDEA") ? "idea" : "technical", relativePath, title: relativePath.split("/").pop().replace(/\.md$/i, "").replace(/_/g, " "), content: "", revision: 0, revisions: []});
      return [...byPath.values()];
    }

    selectedStageDocuments(stage) {
      const available = this.stageDocuments(stage);
      const configured = this.vm.viewState?.stage_documents?.[stage] || [];
      const linkedSources = available.filter(item => item.scope === "source").map(item => item.relativePath);
      const defaults = [...linkedSources, ...expectedDocuments(stage)];
      const paths = [...configured, ...defaults, ...available.map(item => item.relativePath)].filter((item, index, all) => all.indexOf(item) === index).slice(0, stage === "TECHNICAL" ? 5 : 3);
      return paths.map(relativePath => available.find(item => item.relativePath === relativePath) || available[0]).filter(Boolean);
    }

    documentLayoutKey(stage) {
      return stageScopeNeedsTechnical(stage) && this.technicalWorkspaceId
        ? `technical:${this.technicalWorkspaceId}:${stage}`
        : `idea:${stage}`;
    }

    documentColumnDefaults(count) {
      const template = INITIAL_DOCUMENT_COLUMNS[Math.min(5, Math.max(1, count))];
      return template.slice(0, count);
    }

    documentColumns(stage, count) {
      const saved = this.vm?.viewState?.document_column_widths?.[this.documentLayoutKey(stage)];
      const defaults = this.documentColumnDefaults(count);
      if (!Array.isArray(saved) || saved.length !== count) return defaults;
      return saved.map((width, index) => {
        const numeric = Number(width);
        return Number.isFinite(numeric) ? Math.round(Math.max(320, Math.min(1080, numeric))) : defaults[index];
      });
    }

    documentGridTemplate(widths) {
      return widths.map((width, index) => `${Math.round(width)}px${index < widths.length - 1 ? " 12px" : ""}`).join(" ");
    }

    documentHeight(stage) {
      const saved = Number(this.vm?.viewState?.document_row_heights?.[this.documentLayoutKey(stage)]);
      return Number.isFinite(saved) ? Math.round(Math.max(DOCUMENT_HEIGHT_LIMITS.min, Math.min(DOCUMENT_HEIGHT_LIMITS.max, saved))) : INITIAL_DOCUMENT_HEIGHT;
    }

    documentReadingPreferences() {
      const saved = this.vm?.viewState?.document_reading_preferences || {};
      const fontSize = Number(saved.font_size);
      const brightness = Number(saved.brightness);
      return {
        fontSize:Number.isFinite(fontSize) ? Math.round(Math.max(DOCUMENT_READING_LIMITS.fontSize.min, Math.min(DOCUMENT_READING_LIMITS.fontSize.max, fontSize))) : DOCUMENT_READING_DEFAULTS.fontSize,
        brightness:Number.isFinite(brightness) ? Math.round(Math.max(DOCUMENT_READING_LIMITS.brightness.min, Math.min(DOCUMENT_READING_LIMITS.brightness.max, brightness))) : DOCUMENT_READING_DEFAULTS.brightness
      };
    }

    localizeDocumentReading() {
      const i18n=window.CanvasI18n,controls=this.root?.querySelector('[data-document-tools-stage]');
      if(!controls||!i18n?.getState().applied)return;
      const bind=(selector,key,attribute='aria-label')=>{
        for(const node of controls.querySelectorAll(selector))i18n.bind(node,'idea.reading.'+key,{attribute});
      };
      i18n.bind(controls,'idea.reading.controls',{attribute:'aria-label'});
      const groups=controls.querySelectorAll('.ia-document-reading-group');
      i18n.bind(groups[0],'idea.reading.brightness',{attribute:'aria-label'});
      i18n.bind(groups[1],'idea.reading.font',{attribute:'aria-label'});
      for(const [action,key] of [['brightness-down','dim'],['brightness-up','brighten'],['font-down','decrease'],['font-up','increase']]){
        const node=controls.querySelector('[data-document-reading="'+action+'"]');
        i18n.bind(node,'idea.reading.'+key,{attribute:'aria-label'});
        i18n.bind(node,'idea.reading.'+key+'Value',{attribute:'title',args:()=>({
          value:this.documentReadingPreferences()[action.startsWith('font-')?'fontSize':'brightness']
        })});
      }
      for(const [selector,key,attribute] of [
        ['[data-document-find-input]','find','placeholder'],['[data-document-find-input]','findName','aria-label'],
        ['.ia-document-find-scope','scope','aria-label'],['[data-document-find-scope="current"]','current',null],
        ['[data-document-find-scope="all"]','all',null],
        ['[data-document-find-previous]','previous','aria-label'],['[data-document-find-previous]','previous','title'],
        ['[data-document-find-next]','next','aria-label'],['[data-document-find-next]','next','title'],
        ['[data-document-find-results]','results','aria-label'],['[data-document-find-results]','results','title'],
        ['[data-document-find-clear]','clear','aria-label'],['[data-document-find-clear]','clear','title']
      ])bind(selector,key,attribute);
      const documents=new Map(this.documentFindResultGroups().map(group=>[group.documentKey,group.article]));
      for(const button of controls.querySelectorAll('[data-document-find-document]')){
        const article=documents.get(button.dataset.documentFindDocument);
        const args=()=>({title:article?.querySelector('[data-doc-slot]')?.selectedOptions?.[0]?.textContent||article?.dataset.docPath||i18n.t('idea.reading.document')});
        i18n.bind(button,'idea.reading.jump',{attribute:'title',args});
        const caption=button.querySelector('span');
        if(caption)i18n.bind(caption,'idea.value',{args:()=>({value:args().title})});
      }
    }

    documentReadingControls(stage) {
      const preferences = this.documentReadingPreferences();
      const find = this.documentFind;
      return `<div class="ia-document-reading-controls" data-document-tools-stage="${stage}" aria-label="Чтение и поиск по документам"><div class="ia-document-reading-group" role="group" aria-label="Яркость текста"><button type="button" data-document-reading="brightness-down" title="Приглушить текст · сейчас ${preferences.brightness}%" aria-label="Приглушить текст">☼−</button><button type="button" data-document-reading="brightness-up" title="Сделать текст ярче · сейчас ${preferences.brightness}%" aria-label="Сделать текст ярче">☼＋</button></div><div class="ia-document-reading-group" role="group" aria-label="Размер текста"><button type="button" data-document-reading="font-down" title="Уменьшить текст · сейчас ${preferences.fontSize} px" aria-label="Уменьшить текст">A−</button><button type="button" data-document-reading="font-up" title="Увеличить текст · сейчас ${preferences.fontSize} px" aria-label="Увеличить текст">A＋</button></div><div class="ia-document-find"><label><span aria-hidden="true">⌕</span><input type="search" data-document-find-input value="${esc(find.query)}" placeholder="Найти в документах" autocomplete="off" spellcheck="false" aria-label="Поиск по тексту документов"></label><div class="ia-document-find-scope" role="group" aria-label="Область поиска"><button type="button" data-document-find-scope="current" class="${find.scope === "current" ? "active" : ""}" aria-pressed="${find.scope === "current"}">Лист</button><button type="button" data-document-find-scope="all" class="${find.scope === "all" ? "active" : ""}" aria-pressed="${find.scope === "all"}">Все</button></div><button type="button" class="ia-document-find-nav" data-document-find-previous title="Предыдущее совпадение" aria-label="Предыдущее совпадение">‹</button><button type="button" class="ia-document-find-count" data-document-find-results title="Показать найденное по листам" aria-label="Показать найденное по листам">0/0</button><button type="button" class="ia-document-find-nav" data-document-find-next title="Следующее совпадение" aria-label="Следующее совпадение">›</button><button type="button" class="ia-document-find-clear" data-document-find-clear title="Очистить поиск" aria-label="Очистить поиск"${find.query ? "" : " hidden"}>×</button></div><div class="ia-document-find-result-list" data-document-find-result-list hidden></div></div>`;
    }

    documentFindArticles(stage) {
      return [...this.root.querySelectorAll(`.ia-stage-zone[data-stage="${stage}"] .ia-document:not(.is-collapsed)`)].filter(article => article.querySelector(".ia-document-body"));
    }

    clearDocumentFindMarks() {
      const parents = new Set();
      this.root.querySelectorAll("mark.ia-document-search-mark").forEach(mark => {
        const parent = mark.parentNode;
        if (!parent) return;
        parents.add(parent);
        mark.replaceWith(document.createTextNode(mark.textContent || ""));
      });
      parents.forEach(parent => parent.normalize());
      this.documentFind.matches = [];
    }

    activeDocumentFindArticle(stage, articles = this.documentFindArticles(stage)) {
      const selected = articles.find(article => article.dataset.docKey === this.documentFind.activeDocumentKey);
      const active = selected || articles.find(article => article.classList.contains("is-primary")) || articles[0] || null;
      if (active) this.documentFind.activeDocumentKey = active.dataset.docKey;
      articles.forEach(article => article.classList.toggle("is-search-selected", article === active));
      return active;
    }

    addDocumentFindMarks(article, query, limit = 500) {
      const body = article.querySelector(".ia-document-body");
      if (!body || !query || this.documentFind.matches.length >= limit) return;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.nodeValue?.trim() || node.parentElement?.closest("mark.ia-document-search-mark")) continue;
        nodes.push(node);
      }
      const needle = query.toLocaleLowerCase("ru-RU");
      for (const node of nodes) {
        if (this.documentFind.matches.length >= limit || !node.isConnected) break;
        const value = node.nodeValue || "";
        const lower = value.toLocaleLowerCase("ru-RU");
        let cursor = 0, index = lower.indexOf(needle);
        if (index < 0) continue;
        const fragment = document.createDocumentFragment();
        while (index >= 0 && this.documentFind.matches.length < limit) {
          if (index > cursor) fragment.append(document.createTextNode(value.slice(cursor, index)));
          const mark = document.createElement("mark");
          mark.className = "ia-document-search-mark";
          mark.textContent = value.slice(index, index + query.length);
          const match = {mark, article, documentKey:article.dataset.docKey, path:article.dataset.docPath};
          mark.dataset.documentFindIndex = String(this.documentFind.matches.length);
          this.documentFind.matches.push(match);
          fragment.append(mark);
          cursor = index + query.length;
          index = lower.indexOf(needle, cursor);
        }
        if (cursor < value.length) fragment.append(document.createTextNode(value.slice(cursor)));
        node.replaceWith(fragment);
      }
    }

    documentFindResultGroups() {
      const groups = new Map();
      this.documentFind.matches.forEach((match, index) => {
        const current = groups.get(match.documentKey) || {documentKey:match.documentKey, article:match.article, first:index, count:0};
        current.count += 1;
        groups.set(match.documentKey, current);
      });
      return [...groups.values()];
    }

    updateDocumentFindControls() {
      const controls = this.root.querySelector("[data-document-tools-stage]");
      if (!controls) return;
      const find = this.documentFind, count = find.matches.length;
      const counter = controls.querySelector("[data-document-find-results]");
      const previous = controls.querySelector("[data-document-find-previous]");
      const next = controls.querySelector("[data-document-find-next]");
      const clear = controls.querySelector("[data-document-find-clear]");
      if (counter) {
        counter.textContent = count ? `${find.activeIndex + 1}/${count}${count >= 500 ? "+" : ""}` : "0/0";
        counter.disabled = !count;
        counter.setAttribute("aria-expanded", String(Boolean(count && find.resultsOpen)));
      }
      if (previous) previous.disabled = !count;
      if (next) next.disabled = !count;
      if (clear) clear.hidden = !find.query;
      controls.querySelectorAll("[data-document-find-scope]").forEach(button => {
        const active = button.dataset.documentFindScope === find.scope;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      const list = controls.querySelector("[data-document-find-result-list]");
      if (!list) return;
      list.hidden = !count || !find.resultsOpen;
      list.innerHTML = this.documentFindResultGroups().map(group => {
        const title = group.article.querySelector("[data-doc-slot]")?.selectedOptions?.[0]?.textContent || group.article.dataset.docPath || "Документ";
        const active = find.matches[find.activeIndex]?.documentKey === group.documentKey;
        return `<button type="button" class="ia-document-find-result${active ? " active" : ""}" data-document-find-document="${esc(group.documentKey)}" title="Перейти к совпадению в листе ${esc(title)}"><span>${esc(title)}</span><b>${group.count}</b></button>`;
      }).join("");
      this.localizeDocumentReading();
    }

    refreshDocumentFind({preserveIndex = false} = {}) {
      this.clearDocumentFindMarks();
      const controls = this.root.querySelector("[data-document-tools-stage]");
      if (!controls) return;
      const stage = controls.dataset.documentToolsStage;
      const articles = this.documentFindArticles(stage);
      const active = this.activeDocumentFindArticle(stage, articles);
      const query = this.documentFind.query.trim();
      if (query) {
        const targets = this.documentFind.scope === "current" ? (active ? [active] : []) : articles;
        targets.forEach(article => this.addDocumentFindMarks(article, query));
      }
      const count = this.documentFind.matches.length;
      this.documentFind.activeIndex = count ? Math.max(0, Math.min(count - 1, preserveIndex ? this.documentFind.activeIndex : 0)) : 0;
      this.documentFind.matches.forEach((match, index) => match.mark.classList.toggle("active", index === this.documentFind.activeIndex));
      if (!count) this.documentFind.resultsOpen = false;
      this.updateDocumentFindControls();
    }

    activateDocumentFindArticle(article, {refresh = true} = {}) {
      if (!article?.dataset.docKey || this.documentFind.activeDocumentKey === article.dataset.docKey) return;
      this.documentFind.activeDocumentKey = article.dataset.docKey;
      this.documentFindArticles(article.dataset.docStage).forEach(item => item.classList.toggle("is-search-selected", item === article));
      if (refresh && this.documentFind.scope === "current") this.refreshDocumentFind();
    }

    focusDocumentFindMatch(index) {
      const matches = this.documentFind.matches;
      if (!matches.length) return;
      const safe = (Number(index) % matches.length + matches.length) % matches.length;
      this.documentFind.activeIndex = safe;
      matches.forEach((match, matchIndex) => match.mark.classList.toggle("active", matchIndex === safe));
      const match = matches[safe];
      this.documentFind.activeDocumentKey = match.documentKey;
      this.documentFindArticles(match.article.dataset.docStage).forEach(article => article.classList.toggle("is-search-selected", article === match.article));
      this.focusCanvasElement(match.mark, {horizontalTarget:match.article});
      this.updateDocumentFindControls();
    }

    bindDocumentFind() {
      const controls = this.root.querySelector("[data-document-tools-stage]");
      if (!controls) return;
      const input = controls.querySelector("[data-document-find-input]");
      if (input) {
        input.oninput = event => {
          clearTimeout(this.documentFind.timer);
          this.documentFind.query = event.target.value;
          this.documentFind.resultsOpen = false;
          this.refreshDocumentFind();
          if (this.documentFind.query.trim()) this.documentFind.timer = setTimeout(() => this.focusDocumentFindMatch(this.documentFind.activeIndex), 120);
        };
        input.onkeydown = event => {
          if (event.key === "Enter") { event.preventDefault(); this.focusDocumentFindMatch(this.documentFind.activeIndex + (event.shiftKey ? -1 : 1)); }
          if (event.key === "Escape" && this.documentFind.query) { event.preventDefault(); this.documentFind.query = ""; input.value = ""; this.refreshDocumentFind(); }
        };
      }
      controls.querySelectorAll("[data-document-find-scope]").forEach(button => button.onclick = event => { event.stopPropagation(); this.documentFind.scope = button.dataset.documentFindScope; this.documentFind.resultsOpen = false; this.refreshDocumentFind(); input?.focus({preventScroll:true}); });
      controls.querySelector("[data-document-find-previous]")?.addEventListener("click", event => { event.stopPropagation(); this.focusDocumentFindMatch(this.documentFind.activeIndex - 1); });
      controls.querySelector("[data-document-find-next]")?.addEventListener("click", event => { event.stopPropagation(); this.focusDocumentFindMatch(this.documentFind.activeIndex + 1); });
      controls.querySelector("[data-document-find-results]")?.addEventListener("click", event => { event.stopPropagation(); this.documentFind.resultsOpen = !this.documentFind.resultsOpen; this.updateDocumentFindControls(); });
      controls.querySelector("[data-document-find-clear]")?.addEventListener("click", event => { event.stopPropagation(); clearTimeout(this.documentFind.timer); this.documentFind.query = ""; this.documentFind.resultsOpen = false; if (input) input.value = ""; this.refreshDocumentFind(); input?.focus({preventScroll:true}); });
      controls.querySelector("[data-document-find-result-list]")?.addEventListener("click", event => {
        const button = event.target.closest("[data-document-find-document]");
        if (!button) return;
        event.stopPropagation();
        const index = this.documentFind.matches.findIndex(match => match.documentKey === button.dataset.documentFindDocument);
        if (index >= 0) this.focusDocumentFindMatch(index);
      });
      this.documentFindArticles(controls.dataset.documentToolsStage).forEach(article => article.addEventListener("pointerdown", () => this.activateDocumentFindArticle(article)));
      this.refreshDocumentFind({preserveIndex:true});
    }

    applyDocumentReadingPreferences() {
      const preferences = this.documentReadingPreferences();
      const plane = this.root.querySelector(".ia-plane");
      if (plane) {
        plane.style.setProperty("--ia-document-font-size", `${preferences.fontSize}px`);
        plane.style.setProperty("--ia-document-text-brightness", `${preferences.brightness}%`);
      }
      const values = {
        "font-down":[preferences.fontSize, DOCUMENT_READING_LIMITS.fontSize.min, `Уменьшить текст · сейчас ${preferences.fontSize} px`],
        "font-up":[preferences.fontSize, DOCUMENT_READING_LIMITS.fontSize.max, `Увеличить текст · сейчас ${preferences.fontSize} px`],
        "brightness-down":[preferences.brightness, DOCUMENT_READING_LIMITS.brightness.min, `Приглушить текст · сейчас ${preferences.brightness}%`],
        "brightness-up":[preferences.brightness, DOCUMENT_READING_LIMITS.brightness.max, `Сделать текст ярче · сейчас ${preferences.brightness}%`]
      };
      this.root.querySelectorAll("[data-document-reading]").forEach(button => {
        const [value, boundary, title] = values[button.dataset.documentReading];
        button.disabled = button.dataset.documentReading.endsWith("down") ? value <= boundary : value >= boundary;
        button.title = title;
      });
      this.localizeDocumentReading();
      return preferences;
    }

    async adjustDocumentReading(action) {
      const preferences = this.documentReadingPreferences();
      if (action === "font-down") preferences.fontSize -= DOCUMENT_READING_LIMITS.fontSize.step;
      if (action === "font-up") preferences.fontSize += DOCUMENT_READING_LIMITS.fontSize.step;
      if (action === "brightness-down") preferences.brightness -= DOCUMENT_READING_LIMITS.brightness.step;
      if (action === "brightness-up") preferences.brightness += DOCUMENT_READING_LIMITS.brightness.step;
      preferences.fontSize = Math.max(DOCUMENT_READING_LIMITS.fontSize.min, Math.min(DOCUMENT_READING_LIMITS.fontSize.max, preferences.fontSize));
      preferences.brightness = Math.max(DOCUMENT_READING_LIMITS.brightness.min, Math.min(DOCUMENT_READING_LIMITS.brightness.max, preferences.brightness));
      const saved = {font_size:preferences.fontSize, brightness:preferences.brightness};
      this.vm.viewState.document_reading_preferences = saved;
      this.applyDocumentReadingPreferences();
      const workspaceId = this.workspaceId;
      this.documentReadingSave = this.documentReadingSave.catch(() => {}).then(() => api.updateView({workspaceId, patch:{document_reading_preferences:saved}}));
      await this.documentReadingSave;
    }

    applyDocumentHeight(container, height) {
      const safe = Math.round(Math.max(DOCUMENT_HEIGHT_LIMITS.min, Math.min(DOCUMENT_HEIGHT_LIMITS.max, Number(height) || INITIAL_DOCUMENT_HEIGHT)));
      container.style.setProperty("--ia-document-height", `${safe}px`);
      const handle = container.querySelector("[data-document-height-resize]");
      if (handle) handle.setAttribute("aria-valuenow", String(safe));
      return safe;
    }

    async persistDocumentHeight(stage, height) {
      const key = this.documentLayoutKey(stage);
      const documentRowHeights = {...(this.vm.viewState.document_row_heights || {}), [key]:Math.round(height)};
      this.vm.viewState.document_row_heights = documentRowHeights;
      await api.updateView({workspaceId:this.workspaceId, patch:{document_row_heights:documentRowHeights}});
    }

    captureDocumentScrollPositions() {
      this.root.querySelectorAll?.(".ia-document-body").forEach(body => {
        const key = body.closest(".ia-document")?.dataset.docKey;
        if (key) this.documentScrollPositions.set(key, body.scrollTop);
      });
    }

    restoreDocumentScrollPositions() {
      this.root.querySelectorAll(".ia-document-body").forEach(body => {
        const key = body.closest(".ia-document")?.dataset.docKey;
        if (key && this.documentScrollPositions.has(key)) body.scrollTop = this.documentScrollPositions.get(key);
      });
    }

    renderStageDocuments(stage, documents) {
      const widths = this.documentColumns(stage, documents.length);
      const height = this.documentHeight(stage);
      const documentsHtml = documents.map((document, index) => this.renderDocument(stage, document, index, this.stageDocuments(stage), index * 2 + 1)).join("");
      const dividers = documents.slice(0, -1).map((_, index) => `<div class="ia-document-resize ia-document-resize-between" style="grid-column:${index * 2 + 2};grid-row:1" data-document-resize="between" data-document-resize-index="${index}" data-document-resize-stage="${stage}" role="separator" aria-orientation="vertical" aria-label="Изменить ширину соседних листов" tabindex="0"></div>`).join("");
      const outer = `<div class="ia-document-resize ia-document-resize-side ia-document-resize-start" style="grid-column:1;grid-row:1" data-document-resize="start" data-document-resize-stage="${stage}" role="separator" aria-orientation="vertical" aria-label="Изменить ширину первого листа" tabindex="0"></div><div class="ia-document-resize ia-document-resize-side ia-document-resize-end" style="grid-column:${widths.length * 2 - 1};grid-row:1" data-document-resize="end" data-document-resize-stage="${stage}" role="separator" aria-orientation="vertical" aria-label="Изменить ширину последнего листа" tabindex="0"></div>`;
      const heightHandle = `<div class="ia-document-height-resize" data-document-height-resize data-document-height-resize-stage="${stage}" role="separator" aria-orientation="horizontal" aria-label="Изменить высоту листов этапа" aria-valuemin="${DOCUMENT_HEIGHT_LIMITS.min}" aria-valuemax="${DOCUMENT_HEIGHT_LIMITS.max}" aria-valuenow="${height}" tabindex="0" title="Потяните, чтобы изменить высоту всех листов этапа"></div>`;
      return `<div class="ia-docs ia-docs-resizable" data-document-layout="${esc(this.documentLayoutKey(stage))}" style="grid-template-columns:${this.documentGridTemplate(widths)};--ia-document-height:${height}px">${documentsHtml}${dividers}${outer}${heightHandle}</div>`;
    }

    session(stage) {
      if (stage === "FOUNDATION") return {};
      const technical = stage.startsWith("IDEA") ? "idea" : this.technicalWorkspaceId;
      return this.vm.sessions?.stages?.[`${stage}:${technical}`] || {};
    }

    currentRevision(stage) {
      if (stage === "FOUNDATION") return this.vm.foundation?.revision || 0;
      if (!stageScopeNeedsTechnical(stage)) return this.vm.metadata.idea_revision;
      const technical = (this.vm.technicalWorkspaces || []).find(item => item.technical_workspace_id === this.technicalWorkspaceId);
      return technical?.workspace_revision ?? technical?.revision ?? null;
    }

    stageRevision(stage) { const revision = this.currentRevision(stage); return revision == null ? "" : ` · rev ${revision}`; }

    stageState(stage) {
      if (stage === "FOUNDATION") return this.vm.foundation?.status === "COMPLETED" ? tr('state.completed','Завершено') : this.vm.foundation?.status === "STARTING" ? tr('state.starting','Запускается') : tr('state.preparation','Подготовка');
      const outcome = this.session(stage).last_outcome;
      if (outcome === "READY_TO_TRANSITION") return stage === "TECHNICAL" ? tr('state.technicalReady','Технический документ готов') : tr('state.ready','Готово к следующему шагу');
      if (outcome === "NEEDS_WORK") return tr('state.needsWork','Нужна доработка');
      return stage === this.currentStage() ? tr('state.open','Открытая стадия') : tr('state.unopened','Не открыто');
    }

    stageAccess(stage) {
      return this.vm.stageAvailability?.[stage] || {available: stage === "IDEA"};
    }

    render() {
      if (!this.vm) return;
      this.captureDocumentScrollPositions();
      void this.foundationVoiceController?.destroy();
      this.foundationVoiceController = null;
      const current = this.currentStage();
      const requestedExpanded = this.vm.viewState?.expanded_stage || current;
      const expanded = this.stageAccess(requestedExpanded).available ? requestedExpanded : current;
      const quickDocuments = this.selectedStageDocuments(current);
      const outlineColumnCount = Math.max(1, quickDocuments.length);
      const outlineOpenWidth = 20 + outlineColumnCount * 252 + Math.max(0, outlineColumnCount - 1) * 8;
      const reading = this.documentReadingPreferences();
      this.root.innerHTML = `<div class="ia-plane" style="--ia-document-font-size:${reading.fontSize}px;--ia-document-text-brightness:${reading.brightness}%">${STAGES.map(stage => this.renderStage(stage, expanded)).join("")}</div>${this.renderExchange(false)}<aside class="ia-global-toc${this.vm.viewState?.global_toc_open ? " open" : ""}" style="--ia-outline-columns:${outlineColumnCount};--ia-outline-open-width:${outlineOpenWidth}px" aria-label="Оглавление текущего этапа"><button type="button" title="Оглавление текущего этапа" aria-label="Открыть оглавление текущего этапа" aria-expanded="${this.vm.viewState?.global_toc_open ? "true" : "false"}">☷</button><div class="ia-global-toc-list">${this.globalTocHtml()}</div></aside>${this.renderActionMenu()}`;
      this.root.insertAdjacentHTML("beforeend",this.renderExchangeMenu());
      this.root.scrollLeft = 0;
      this.root.scrollTop = 0;
      this.root.append(this.stageStrip);
      const selectedTechnical = (this.vm.technicalWorkspaces || []).find(item => item.technical_workspace_id === this.technicalWorkspaceId);
      this.renderChatSettings(selectedTechnical);
      this.layoutStages();
      this.observeExpandedStageLayout();
      this.positionChrome();
      const cameraRecovered = this.constrainCamera();
      this.applyTransform({constrain:false});
      this.bindRendered();
      this.updatePhaseOperationProgress();
      this.startPlanPolling();
      this.renderStageStrip();
      this.renderLibrary();
      this.renderDocumentSearch();
      window.SafeMarkdown?.fitTables?.(this.root,{maxLines:3});
      this.restoreDocumentScrollPositions();
      this.renderCanvasNavigation();
      this.localizePresentation();
      return cameraRecovered;
    }

    renderCanvasNavigation() {
      const kit=window.CanvasUiKit;if(!kit)return;
      const stage=this.currentStage(),stageSelect=document.createElement('select');stageSelect.setAttribute('aria-label','Этап проработки');
      stageSelect.dataset.iaStageSelect='';for(const id of STAGES){const option=document.createElement('option');option.value=id;option.textContent=STAGE_META[id].title;option.selected=id===stage;option.disabled=!this.stageAccess(id).available;stageSelect.append(option);}
      stageSelect.onchange=()=>this.openStage(stageSelect.value);
      const documents=this.selectedStageDocuments(stage),documentSelect=document.createElement('select');documentSelect.dataset.iaDocumentSelect='';documentSelect.setAttribute('aria-label',tr('info.documents','Документы этапа'));
      const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent=tr('toolbar.documents','Документы');placeholder.selected=true;placeholder.disabled=true;documentSelect.append(placeholder);
      for(const doc of documents){const option=document.createElement('option');option.value=doc.relativePath;option.textContent=documentTitle(doc);documentSelect.append(option);}
      documentSelect.disabled=!documents.length;documentSelect.onchange=()=>this.jumpToDocument(documentSelect.value);
      const left=[{kind:'select',node:stageSelect,label:'Этап проработки',labelKey:'idea.stage.select'}];if(documents.length)left.push({kind:'select',node:documentSelect,label:'Документы этапа',labelKey:'idea.info.documents'});
      const plans=(this.vm.planWorkspaces||[]).filter(item=>item.technical_workspace_id===this.technicalWorkspaceId);
      if(plans.length){
        const select=document.createElement('select'),caption=tr('toolbar.plans','Планы внедрения');
        select.dataset.iaPlanSelect='';
        select.setAttribute('aria-label',caption);
        const empty=document.createElement('option');empty.value='';empty.textContent=caption;empty.disabled=true;empty.selected=true;select.append(empty);
        for(const plan of plans){
          const option=document.createElement('option'),profile=plan.profile==='detailed'?'detailed':'standard';
          const peers=plans.filter(item=>item.profile===plan.profile),number=peers.length>1?peers.indexOf(plan)+1:0;
          const title=tr('toolbar.plan.'+profile,profile==='detailed'?'Подробный план':'Обычный план');
          option.value=plan.plan_id;
          option.dataset.iaPlanProfile=profile;
          option.dataset.iaPlanVariant=String(number);
          option.textContent=number?tr('toolbar.plan.variant',title+' · вариант '+number,{plan:title,number}):title;
          select.append(option);
        }
        select.onchange=()=>this.showPlanDetails(select.value);
        left.push({kind:'select',node:select,label:'Планы внедрения',labelKey:'idea.toolbar.plans',icon:'catalog'});
      }
      const right=[],check=this.root.querySelector(`.ia-stage-zone[data-stage="${stage}"] .ia-check-action`),outline=this.root.querySelector('.ia-global-toc'),outlineButton=outline?.querySelector(':scope>button'),reading=this.root.querySelector('[data-document-tools-stage]'),actions=this.root.querySelector('.ia-action-shell');
      if(check)right.push({kind:'button',node:check,label:check.textContent,labelKey:'idea.stage.readiness.'+check.dataset.iaReadiness,icon:'check',primary:true});
      const auxiliary=[];if(outlineButton&&documents.length){outline.classList.add('canvas-ui-outline-panel');auxiliary.push({kind:'button',node:outlineButton,label:'Оглавление этапа',labelKey:'idea.toolbar.outline',icon:'outline'});}else outline?.remove();
      if(reading)auxiliary.push({kind:'content-menu',label:'Чтение',labelKey:'idea.toolbar.reading',icon:'reading',node:reading});
      if(actions){actions.classList.add('canvas-ui-bridge');const trigger=actions.querySelector('.ia-action-trigger');if(trigger){kit.buttonLabel(trigger,tr('toolbar.more','Другие действия'),'more');trigger.classList.add('canvas-ui-icon-only');}auxiliary.push(actions);}
      if(auxiliary.length)right.push({kind:'group',label:'Управление проработкой',labelKey:'idea.toolbar.actions',items:auxiliary});
      this.stageStrip.hidden=true;
      kit.mount({root:this.root,left,right,kind:'idea-architect',contextKey:[this.workspaceId,this.technicalWorkspaceId,stage].join(':')});
      window.CanvasUiAdapters?.decorate(this.root);
    }

    renderExchangeMenu() {
      return "";
    }

    exchangeOperations() {
      const state = this.exchangeState || {};
      const fallback = state.operation || null;
      const operations = state.operations || {};
      return {
        export: operations.export || (fallback?.kind === "EXPORT" ? fallback : null),
        import: operations.import || (fallback?.kind === "IMPORT" ? fallback : null),
        snapshot: operations.snapshot || (fallback?.kind === "SNAPSHOT" ? fallback : null)
      };
    }

    activeExchangeOperation(tab = this.exchangeTab || "export") {
      const operations = this.exchangeOperations();
      if (tab === "import") return operations.import;
      const snapshot = operations.snapshot;
      return snapshot && !["SUCCEEDED", "FAILED", "CANCELLED"].includes(snapshot.status) ? snapshot : operations.export;
    }

    renderSnapshotSelection(operation) {
      const preview = operation?.preview || {};
      const files = preview.manifest?.files || [];
      const excluded = (preview.exclusions || []).filter(item => item.reason === "manual");
      const groups = new Map();
      for (const file of files) {
        const parts = String(file.path || "").split("/");
        const group = parts.length > 1 ? parts[0] : exchangeText("exchange001", "Файлы проекта");
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(file);
      }
      const fileRows = [...groups.entries()].map(([group, entries]) => `<section class="ia-export-file-group"><header><span aria-hidden="true">▾</span><strong>${esc(group)}</strong><small>${entries.length}</small></header>${entries.map(file => exchangeText("exchange002", "<div class=\"ia-export-file-row\"><span class=\"ia-export-file-icon\" aria-hidden=\"true\">{p0}</span><span title=\"{p1}\">{p2}</span><small>{p3}</small><button type=\"button\" data-exchange-snapshot-exclude=\"{p4}\" aria-label=\"Исключить {p5}\" title=\"Исключить из ZIP\">×</button></div>", {p0: (String(file.path).includes("/") ? "⌞" : "·"), p1: (esc(file.path)), p2: (esc(file.path)), p3: (formatFileSize(file.byte_length)), p4: (esc(file.path)), p5: (esc(file.path))})).join("")}</section>`).join("");
      const excludedRows = excluded.length ? exchangeText("exchange003", "<section class=\"ia-export-file-group ia-export-excluded\"><header><span aria-hidden=\"true\">↶</span><strong>Исключено</strong><small>{p0}</small></header>{p1}</section>", {p0: (excluded.length), p1: (excluded.map(item => exchangeText("exchange004", "<div class=\"ia-export-file-row\"><span class=\"ia-export-file-icon\" aria-hidden=\"true\">×</span><span title=\"{p0}\">{p1}</span><small></small><button type=\"button\" data-exchange-snapshot-restore=\"{p2}\" aria-label=\"Вернуть {p3}\" title=\"Вернуть в ZIP\">↶</button></div>", {p0: (esc(item.path)), p1: (esc(item.path)), p2: (esc(item.path)), p3: (esc(item.path))})).join(""))}) : "";
      return exchangeText("exchange005", "<div class=\"ia-export-selection\"><div class=\"ia-export-selection-head\"><div><b>Состав ZIP</b><small>{p0} файлов · {p1}</small></div><div class=\"ia-export-selection-add\"><button type=\"button\" data-exchange-snapshot-add=\"files\">+ Файлы</button><button type=\"button\" data-exchange-snapshot-add=\"folder\">+ Папка</button></div></div><div class=\"ia-export-file-list\">{p2}{p3}</div><p class=\"ia-exchange-hint\">Крестик исключает файл только из этого ZIP. Исходные файлы проекта не меняются.</p><div class=\"ia-exchange-panel-actions\"><button type=\"button\" data-exchange-details>Подробнее</button><button type=\"button\" class=\"primary\" data-exchange-finalize{p4}>Создать ZIP</button><button type=\"button\" data-exchange-cancel>Отмена</button></div></div>", {p0: (files.length), p1: (formatFileSize(preview.manifest?.total_bytes || 0)), p2: (fileRows || exchangeText("exchange006", "<p class=\"ia-export-selection-empty\">В составе пока нет файлов.</p>")), p3: (excludedRows), p4: (files.length ? "" : " disabled")});
    }

    actionGlyph(name) {
      const id={control:"check",navigation:"outline",arrow:"chevron",close:"close"}[name]||name;
      return window.CanvasContextMenuIcons.html(id);
    }

    stageReady(stage) {
      const session = this.session(stage);
      const revision = this.currentRevision(stage);
      return session.last_outcome === "READY_TO_TRANSITION" && Number(session.last_revision) === Number(revision);
    }

    controlMenuActions() {
      const actions = [];
      const ideaAvailable = this.stageAccess("IDEA").available;
      const ideaReady = ideaAvailable && this.stageReady("IDEA");
      const technical = (this.vm.technicalWorkspaces || []).find(item => item.technical_workspace_id === this.technicalWorkspaceId) || (this.vm.technicalWorkspaces || [])[0] || null;
      const technicalReady = Boolean(technical) && this.stageReady("TECHNICAL") && technical.readiness === "TECHNICAL_READY" && !technical.stale;
      const plans=(this.vm.planWorkspaces || []).filter(item=>item.technical_workspace_id===this.technicalWorkspaceId);
      if (ideaAvailable) actions.push({id:"check-idea", kind:"check", stage:"IDEA", label:exchangeText("menu001", "Проверить идею"), detail:exchangeText("menu002", "финальный продуктовый контракт"), completed:ideaReady});
      if (ideaReady) actions.push({id:"implementation-idea",kind:"implementation",stage:"IDEA",label:exchangeText("menu003", "Внедрить проверенную идею"),detail:`rev ${this.currentRevision("IDEA")}`,completed:true});
      if (ideaReady) actions.push({id:"transition-technical",kind:"transition",stage:"IDEA",target:"TECHNICAL",label:technical?exchangeText("menu004", "Новая техническая проработка"):exchangeText("menu005", "Начать техническую проработку"),detail:exchangeText("menu006", "из проверенной IDEA.md"),completed:Boolean(technical)&&!technical.stale,confirm:Boolean(technical)});
      if (technical) actions.push({id:"check-technical", kind:"check", stage:"TECHNICAL", label:exchangeText("menu007", "Проверить техническую проработку"), detail:exchangeText("menu008", "итоговый технический контракт"), completed:technicalReady});
      if (technicalReady) actions.push({id:"implementation-technical", kind:"implementation", stage:"TECHNICAL", label:exchangeText("menu009", "Передать во внедрение"), detail:exchangeText("menu010", "принять проверенную технику"), completed:true});
      if (technicalReady) for(const profile of ["standard","detailed"]){const plan=plans.filter(item=>item.profile===profile).at(-1);actions.push({id:`plan-${profile}`,kind:"plan",stage:"TECHNICAL",profile,label:profile==="detailed"?exchangeText("menu011", "Создать подробный план"):exchangeText("menu012", "Создать обычный план"),detail:plan?`${plan.state} · ${plan.groups?.filter(item=>item.status==="accepted").length||0}/${plan.groups?.length||0}`:exchangeText("menu013", "отдельная ветка"),completed:plan?.state==="PLAN_READY",planWorkspaceId:plan?.plan_id,confirm:Boolean(plan)});if(plan?.state==="PLAN_READY")actions.push({id:`implementation-plan-${profile}`,kind:"plan-implementation",stage:"TECHNICAL",profile,planWorkspaceId:plan.plan_id,label:exchangeText("menu014", "Внедрить {p0} план", {p0:(profile==="detailed"?exchangeText("menu015", "подробный"):exchangeText("menu016", "обычный"))}),detail:exchangeText("menu017", "{p0} шагов", {p0:(plan.step_index?.length||0)}),completed:true});}
      return actions;
    }

    renderControlAction(action) {
      const confirming = this.actionMenuConfirm === action.id;
      const needsConfirmation = action.confirm || action.completed && action.kind !== "implementation";
      const status = action.completed ? `<span class="ia-action-status" title="Готово">${this.actionGlyph("check")}</span>` : `<span class="ia-action-chevron">${this.actionGlyph("arrow")}</span>`;
      return `<div class="ia-control-item${action.completed ? " is-complete" : ""}${confirming ? " is-confirming" : ""}"><button type="button" role="menuitem" data-control-action="${action.id}" data-control-confirm="${needsConfirmation ? "true" : "false"}"><span><strong>${esc(action.label)}</strong><small>${esc(action.detail)}</small></span>${status}</button>${confirming ? `<div class="ia-action-confirm"><span>Повторить?</span><button type="button" data-control-cancel aria-label="Не повторять">Нет</button><button type="button" class="primary" data-control-run="${action.id}" aria-label="Повторить действие">Да ${this.actionGlyph("check")}</button></div>` : ""}</div>`;
    }

    navigationMenuHtml() {
      const current = this.currentStage();
      return STAGES.filter(stage => this.stageAccess(stage).available && !this.stageAccess(stage).requires_technical_workspace).map(stage => {
        const documents = this.selectedStageDocuments(stage);
        const stageButton = `<button type="button" class="ia-navigation-stage${stage === current ? " active" : ""}" data-action-open-stage="${stage}"><span>${esc(STAGE_META[stage].title)}</span>${stage === current ? `<i aria-hidden="true"></i>` : this.actionGlyph("arrow")}</button>`;
        const sheets = documents.map(document => `<button type="button" class="ia-navigation-sheet" data-action-nav-document="${esc(document.relativePath)}" data-action-nav-stage="${stage}" title="${esc(documentTitle(document))}">${esc(documentTitle(document))}</button>`).join("");
        return `<section class="ia-navigation-group">${stageButton}${sheets ? `<div>${sheets}</div>` : ""}</section>`;
      }).join("");
    }

    renderActionPanel() {
      if (this.actionMenuSection === "control") {
        const actions = this.controlMenuActions();
        return `<div class="ia-action-panel ia-control-panel" role="menu" aria-label="Этапы: проверки и переходы"><header><div><strong>Этапы</strong><small>Проверки и переходы</small></div><span>${actions.filter(item => item.completed).length}/${actions.length}</span></header><div class="ia-control-list">${actions.map(action => this.renderControlAction(action)).join("") || `<p>Сначала запустите разработку идеи.</p>`}</div></div>`;
      }
      if (this.actionMenuSection === "navigation") return `<div class="ia-action-panel ia-navigation-panel" role="menu" aria-label="Навигация по листам"><header><div><strong>Навигация</strong><small>Доступные этапы и листы</small></div></header><div class="ia-navigation-list">${this.navigationMenuHtml()}</div></div>`;
      return "";
    }

    renderActionMenu() {
      if (!this.vm?.metadata?.subject?.id) return "";
      if(window.CanvasContextMenus)return `<div class="ia-action-shell" aria-label="Действия проработки"><button type="button" class="ia-action-trigger" title="Действия полотна" aria-label="Действия полотна">${window.CanvasContextMenuIcons.html("more")}</button></div>`;
      const pointStyle = this.actionMenuPoint ? ` style="--ia-action-x:${Math.round(this.actionMenuPoint.x)}px;--ia-action-y:${Math.round(this.actionMenuPoint.y)}px"` : "";
      const open = this.actionMenuOpen;
      const operations = this.exchangeOperations();
      const isRunning = operation => operation && !["SUCCEEDED", "FAILED", "CANCELLED"].includes(operation.status);
      const exportRunning = isRunning(operations.export) || isRunning(operations.snapshot);
      const importRunning = isRunning(operations.import);
      const running = exportRunning || importRunning;
      const section = this.actionMenuSection;
      const rootButton = (id, icon, label) => `<button type="button" role="menuitem" class="ia-action-root${section === id ? " active" : ""}${id === "export" && exportRunning || id === "import" && importRunning ? " is-running" : ""}" data-action-root="${id}" aria-expanded="${section === id ? "true" : "false"}"><span>${this.actionGlyph(icon)}</span><strong>${label}</strong><i>${this.actionGlyph("arrow")}</i></button>`;
      const direction = this.actionMenuPoint ? this.actionMenuDirection : "left";
      return `<div class="ia-action-shell${this.actionMenuPoint ? " is-context" : ""}${open ? " is-open" : ""}${section ? " has-section" : ""}${running || this.exchangeBusy ? " has-exchange-running" : ""} opens-${direction}"${pointStyle} aria-label="Действия Idea Architect"><button type="button" class="ia-action-trigger ia-quick-nav" title="Действия полотна" aria-label="${open ? "Закрыть действия полотна" : "Открыть действия полотна"}" aria-expanded="${open ? "true" : "false"}"><span class="ia-action-orbit" aria-hidden="true"><i></i><i></i><i></i><i></i></span></button>${open ? `<div class="ia-action-menu" role="menu" aria-label="Действия">${rootButton("export", "export", "Экспорт")}${rootButton("import", "import", "Импорт")}${rootButton("control", "control", "Этапы")}${rootButton("navigation", "navigation", "Навигация")}</div>${this.renderActionPanel()}` : ""}</div>`;
    }

    exchangeStatusPresentation(operation = this.activeExchangeOperation()) {
      const terminal=["SUCCEEDED","FAILED","CANCELLED"].includes(operation?.status);
      if(this.exchangeBusyLanes?.has(this.exchangeTab || "export")&&(!operation||terminal))return {tone:"running",title:this.exchangeTab==="import"?exchangeText("exchange007", "Запускаю импорт"):exchangeText("exchange008", "Запускаю создание ZIP"),detail:exchangeText("exchange009", "Подготавливаю фоновую операцию")};
      if(!operation)return {tone:"idle",title:exchangeText("exchange010", "Готово к созданию"),detail:exchangeText("exchange011", "После запуска здесь появится ход выполнения")};
      const steps={
        snapshot_inventory:[exchangeText("exchange012", "Собираю сведения о проекте"),exchangeText("exchange013", "Подготавливаю файлы для анализа")],
        snapshot_llm_quick:[exchangeText("exchange014", "Изучаю программу"),exchangeText("exchange015", "Быстрый анализ выполняется в фоне")],
        snapshot_llm_deep:[exchangeText("exchange016", "Изучаю программу"),exchangeText("exchange017", "Подробный анализ выполняется в фоне")],
        snapshot_llm_repair:[exchangeText("exchange018", "Уточняю состав проекта"),operation.progress?.message||exchangeText("exchange019", "Дополняю снимок программы")],
        snapshot_llm_review:[exchangeText("exchange020", "Проверяю полноту пакета"),exchangeText("exchange021", "Независимая проверка снимка")],
        snapshot_llm_review_repair:[exchangeText("exchange022", "Исправляю пакет после проверки"),operation.progress?.message||exchangeText("exchange023", "Повторная проверка снимка")],
        snapshot_preview:[exchangeText("exchange024", "Анализ проекта завершён"),exchangeText("exchange025", "Ожидается подтверждение снимка")],
        snapshot_copy:[exchangeText("exchange026", "Сохраняю снимок проекта"),exchangeText("exchange027", "Копирую проверенные файлы")],
        snapshot_publish:[exchangeText("exchange028", "Публикую снимок проекта"),exchangeText("exchange029", "Завершаю подготовку")],
        package_preview:[exchangeText("exchange030", "Подготавливаю состав ZIP"),exchangeText("exchange031", "Проверяю документы и снимок программы")],
        preview_ready:[exchangeText("exchange032", "ZIP готов к сохранению"),exchangeText("exchange033", "Выберите «Сохранить ZIP»")],
        zip_write:[exchangeText("exchange034", "Создаю ZIP проекта"),exchangeText("exchange035", "Архив собирается в фоне")],
        destination_publish:[exchangeText("exchange036", "Безопасно сохраняю файл"),exchangeText("exchange037", "Завершаю запись ZIP")],
        completed:[exchangeText("exchange038", "ZIP проекта создан"),operation.result?.destination_basename||exchangeText("exchange039", "Файл готов")],
        cancelled:[exchangeText("exchange040", "Создание отменено"),exchangeText("exchange041", "Файл не изменён")],
        snapshot_failed:[exchangeText("exchange042", "Не удалось проанализировать проект"),operation.safe_error?.message||exchangeText("exchange043", "Откройте подробности")],
        write_failed:[exchangeText("exchange044", "Не удалось создать ZIP"),operation.safe_error?.message||exchangeText("exchange045", "Откройте подробности")]
      };
      const mapped=steps[operation.step];
      const tone=operation.status==="FAILED"?"error":operation.status==="CANCELLED"?"idle":operation.status==="SUCCEEDED"?"success":operation.status==="AWAITING_CONFIRMATION"?"ready":"running";
      return {tone,title:mapped?.[0]||(tone==="error"?exchangeText("exchange046", "Операция не выполнена"):tone==="success"?exchangeText("exchange047", "Готово"):exchangeText("exchange048", "Выполняется в фоне")),detail:mapped?.[1]||operation.progress?.message||exchangeText("exchange049", "Статус обновляется автоматически")};
    }

    exchangeLiveHtml(operation) {
      const view=this.exchangeStatusPresentation(operation);
      return `<div class="ia-exchange-live is-${view.tone}" data-exchange-live><span aria-hidden="true"></span><div><strong>${esc(view.title)}</strong><small>${esc(view.detail)}</small></div></div>`;
    }

    updateExchangeLiveDom() {
      const view=this.exchangeStatusPresentation();
      const live=this.root.querySelector("[data-exchange-live]");
      if(live){live.className=`ia-exchange-live is-${view.tone}`;live.querySelector("strong").textContent=view.title;live.querySelector("small").textContent=view.detail;}
      const running=view.tone==="running";
      this.root.querySelector(".ia-action-shell")?.classList.toggle("has-exchange-running",running);
      const operations=this.exchangeOperations(),isRunning=operation=>operation&&!['SUCCEEDED','FAILED','CANCELLED'].includes(operation.status);
      this.root.querySelector('[data-action-root="export"]')?.classList.toggle("is-running",Boolean(isRunning(operations.export)||isRunning(operations.snapshot)||this.exchangeBusyLanes.has("export")));
      this.root.querySelector('[data-action-root="import"]')?.classList.toggle("is-running",Boolean(isRunning(operations.import)||this.exchangeBusyLanes.has("import")));
    }

    startExchangePolling(capsuleId) {
      const owner=this.cmExchange;
      if(!owner?.ctx.current()||!owner.ownerCurrent()||this.exchangePollTimer!==null)return;
      const tick=async()=>{if(owner.pollPending||this.cmExchange!==owner||!owner.ctx.current())return;owner.pollPending=true;try{const value=await owner.api.getState({capsuleId});if(this.cmExchange===owner&&owner.ctx.current()){this.exchangeState=value;this.paintExchangeSurface();}}catch(_){/* Foreground action reports its error. */}finally{owner.pollPending=false;}};
      void tick();this.exchangePollTimer=setInterval(tick,650);
    }

    stopExchangePolling() {
      if(this.exchangePollTimer!==null)clearInterval(this.exchangePollTimer);
      this.exchangePollTimer=null;
      this.exchangePollPending=false;
    }

    renderExchange(libraryOnly = false) {
      if (!exchangeApi || libraryOnly || !this.vm?.metadata?.subject?.id) return "";
      const state = this.exchangeState || {};
      const operations = this.exchangeOperations();
      const exportOperation = operations.export;
      const importOperation = operations.import;
      const snapshotOperation = operations.snapshot;
      if (!this.exchangePanelOpen) return "";
      const snapshotActive = snapshotOperation && !["SUCCEEDED","FAILED","CANCELLED"].includes(snapshotOperation.status);
      const active = exportOperation && !["SUCCEEDED","FAILED","CANCELLED"].includes(exportOperation.status);
      const importActive = importOperation && !["SUCCEEDED","FAILED","CANCELLED"].includes(importOperation.status);
      const activeTab = this.exchangeTab || "export";
      const operation = activeTab === "import" ? importOperation : snapshotActive ? snapshotOperation : exportOperation;
      const exportDisabled = Boolean(state.disabled_reason) || this.exchangeBusyLanes.has("export") || snapshotActive || active;
      const importDisabled = Boolean(state.disabled_reason) || this.exchangeBusyLanes.has("import") || importActive;
      const currentSourceId = this.workspaceId || null;
      const selected = exportOperation?.input?.source?.kind === "workspace" ? "current" : this.exchangeContentMode || "program";
      const sourceOptions = [exchangeText("exchange050", "<option value=\"program\"{p0}>Только программа</option>", {p0: (selected === "program" ? " selected" : "")}),currentSourceId?exchangeText("exchange051", "<option value=\"current\"{p0}>Программа + текущая идея</option>", {p0: (selected === "current" ? " selected" : "")}):exchangeText("exchange052", "<option value=\"current\" disabled>Программа + текущая идея — проработки ещё нет</option>")].join("");
      const selectedSnapshot = this.exchangeSnapshotMode || "quick";
      const snapshotOptions = exchangeText("exchange053", "<option value=\"quick\"{p0}>Быстрый анализ</option><option value=\"deep\"{p1}>Подробный анализ</option>", {p0: (selectedSnapshot === "quick" ? " selected" : ""), p1: (selectedSnapshot === "deep" ? " selected" : "")});
      const liveStatus=this.exchangeLiveHtml(operation);
      const succeeded = exportOperation?.status === "SUCCEEDED";
      const failed = exportOperation?.status === "FAILED";
      const importPreview = importOperation?.status === "AWAITING_CONFIRMATION";
      const importStatus = importOperation?.safe_error ? exchangeText("exchange054", "Архив не прошёл проверку") : importOperation?.preview ? exchangeText("exchange055", "Принято {p0} · отклонено {p1}", {p0: (importOperation.preview.totals?.accepted || 0), p1: (importOperation.preview.totals?.rejected || 0)}) : "";
      const importProgress = importOperation ? `<div class="ia-exchange-progress"><strong>${esc(importOperation.step || importOperation.status)}</strong><small>${esc(importStatus)}</small>${importOperation.safe_error ? exchangeText("exchange056", "<button type=\"button\" data-exchange-details>Подробнее</button>") : ""}</div>` : "";
      const importMode = importOperation?.preview?.merge?.mode || this.exchangeImportMode || "replace";
      let importAction = "";
      if (importOperation?.status === "SUCCEEDED") importAction = exchangeText("exchange057", "<button type=\"button\" data-exchange-new-import>Новый импорт</button>");
      else if (importPreview) {
        if (importOperation.preview?.recovery) importAction = importOperation.preview.recovery.mode === "isolated_ai_new_draft" ? exchangeText("exchange058", "<button type=\"button\" class=\"primary\" data-exchange-draft-ai-commit>Принять AI-черновик</button>") : exchangeText("exchange059", "<button type=\"button\" class=\"primary\" data-exchange-draft-commit>Создать новый черновик</button>");
        else if (importOperation.preview?.recovery_required) importAction = exchangeText("exchange060", "<button type=\"button\" class=\"primary\" data-exchange-draft-prepare>Восстановить самостоятельно</button><button type=\"button\" data-exchange-draft-ai-prepare>Подготовить AI-черновик</button>");
        else if (importOperation.preview?.merge) {
          const conflicts = importOperation.preview.merge.conflicts || [];
          const conflictControls = conflicts.map(item=>exchangeText("exchange061", "<label class=\"ia-exchange-conflict\"><span>{p0}{p1}</span><select data-exchange-conflict=\"{p2}\"><option value=\"\">Выберите решение</option><option value=\"keep_current\">Сохранить текущее</option><option value=\"accept_imported\">Принять импорт</option><option value=\"accept_proposed\">Принять объединённое</option><option value=\"edited\">Отредактировать итог</option></select></label>", {p0: (esc(item.id)), p1: (item.required?exchangeText("exchange062", " · обязательно"):""), p2: (esc(item.id))})).join("");
          const commitLabel = importOperation.preview.merge.mode === "full_replace" ? exchangeText("exchange063", "Подтвердить полную замену") : exchangeText("exchange064", "Применить внедрение через ИИ");
          importAction = `${conflictControls}<button type="button" class="primary" data-exchange-merge-commit${conflicts.some(item=>item.required&&!item.resolution)?" disabled":""}>${commitLabel}</button>`;
        } else if (importMode === "ai") importAction = this.workspaceId ? exchangeText("exchange065", "<button type=\"button\" class=\"primary\" data-exchange-merge>Подготовить внедрение через ИИ</button>") : exchangeText("exchange066", "<button type=\"button\" disabled>Для ИИ-внедрения сначала создайте проработку</button>");
        else importAction = this.workspaceId ? exchangeText("exchange067", "<button type=\"button\" class=\"primary\" data-exchange-replace>Подготовить полную замену</button>") : exchangeText("exchange068", "<button type=\"button\" class=\"primary\" data-exchange-import-commit>Создать идею из ZIP</button>");
      } else if (importActive) importAction = exchangeText("exchange069", "<button type=\"button\" disabled>Проверка ZIP…</button><button type=\"button\" data-exchange-cancel>Отмена</button>");
      else importAction = exchangeText("exchange070", "<button type=\"button\" class=\"primary\" data-exchange-import{p0}>Выбрать ZIP</button>", {p0: (importDisabled ? " disabled" : "")});
      const latest=(state.exports || []).find(item=>selected==="program"?item.source?.kind==="blank":item.source?.kind==="workspace"&&String(item.source.workspace_id)===String(currentSourceId));
      const history=latest ? exchangeText("exchange071", "<div class=\"ia-exchange-result{p0}\"><div class=\"ia-exchange-result-mark\">ZIP</div><div class=\"ia-exchange-result-copy\"><strong>{p1}</strong><small>{p2} · {p3}</small></div><div class=\"ia-exchange-result-actions\"><button type=\"button\" data-exchange-copy-export=\"{p4}\"{p5} title=\"Скопировать ZIP как файл\">Копировать</button><button type=\"button\" data-exchange-save-copy=\"{p6}\"{p7} title=\"Сохранить ещё одну копию в выбранную папку\">Сохранить копию…</button><button type=\"button\" data-exchange-reveal-export=\"{p8}\"{p9} title=\"Показать ZIP в папке проекта\">Папка</button></div>{p10}</div>", {p0: (latest.local_available?"":" is-missing"), p1: (esc(latest.destination_basename || exchangeText("exchange072", "ZIP проекта"))), p2: (formatFileSize(latest.archive_byte_length)), p3: (formatDateTime(latest.completed_at || latest.created_at)), p4: (esc(latest.export_id)), p5: (latest.local_available?"":" disabled"), p6: (esc(latest.export_id)), p7: (latest.local_available?"":" disabled"), p8: (esc(latest.export_id)), p9: (latest.local_available?"":" disabled"), p10: (latest.local_available?"":exchangeText("exchange073", "<small class=\"ia-exchange-result-missing\">Файл был перемещён или удалён</small>"))}) : exchangeText("exchange074", "<div class=\"ia-exchange-history empty\">Для этой капсулы экспортов ещё нет</div>");
      let exportPanel;
      if (snapshotOperation?.status === "AWAITING_CONFIRMATION") exportPanel = this.renderSnapshotSelection(snapshotOperation);
      else if (snapshotActive || active) exportPanel = exchangeText("exchange075", "<article class=\"ia-exchange-panel\"><b>{p0}</b><p>Операция выполняется в фоне. Импорт при этом остаётся доступен.</p><div class=\"ia-exchange-panel-actions\"><button type=\"button\" disabled>Выполняется…</button><button type=\"button\" data-exchange-cancel{p1}>Отмена</button></div></article>", {p0: (snapshotActive ? exchangeText("exchange076", "Подготавливаю состав ZIP") : exchangeText("exchange077", "Создаю ZIP проекта")), p1: (operation?.status === "COMMITTING" ? " disabled" : "")});
      else exportPanel = `<article class="ia-exchange-panel"><b>${succeeded ? exchangeText("exchange078", "ZIP сохранён в проекте") : failed ? exchangeText("exchange079", "Экспорт не завершён") : exchangeText("exchange080", "Создать ZIP проекта")}</b><p>${succeeded ? exchangeText("exchange081", "Архив уже готов. Его можно скопировать, открыть в папке проекта или сохранить дополнительную копию.") : exchangeText("exchange082", "Сначала будет показан компактный список файлов. После подтверждения ZIP автоматически сохранится внутри текущего проекта.")}</p><div class="ia-exchange-panel-actions">${failed ? exchangeText("exchange083", "<button type=\"button\" data-exchange-details>Подробнее</button>") : ""}<button type="button" class="primary" data-exchange-export${exportDisabled ? " disabled" : ""}>${failed ? exchangeText("exchange084", "Повторить") : exchangeText("exchange085", "Подготовить состав ZIP")}</button></div></article>`;
      const exportConfig = exchangeText("exchange086", "<div class=\"ia-exchange-config\"><label><span>Состав архива</span><select data-exchange-source{p0}>{p1}</select></label><label><span>Анализ программы</span><select data-exchange-snapshot{p2}>{p3}</select></label></div><p class=\"ia-exchange-hint\">{p4}</p>{p5}{p6}{p7}", {p0: (exportDisabled ? " disabled" : ""), p1: (sourceOptions), p2: (exportDisabled ? " disabled" : ""), p3: (snapshotOptions), p4: (selected==="current"?exchangeText("exchange087", "В ZIP попадут программа и заполненные документы текущей идеи."):exchangeText("exchange088", "В ZIP попадёт программа, а документы идеи останутся пустыми для новой проработки.")), p5: (liveStatus), p6: (history), p7: (exportPanel)});
      const importConfig = exchangeText("exchange089", "<div class=\"ia-exchange-config single\"><label><span>Как применить ZIP</span><select data-exchange-import-mode{p0}><option value=\"replace\"{p1}>Полностью заменить текущую идею</option><option value=\"ai\"{p2}>Внедрить изменения через ИИ</option></select></label></div><p class=\"ia-exchange-hint\">{p3}</p>{p4}<article class=\"ia-exchange-panel\"><b>Импортировать в эту капсулу</b><p>{p5}</p>{p6}<div>{p7}</div></article>", {p0: (importDisabled ? " disabled" : ""), p1: (importMode==="replace"?" selected":""), p2: (importMode==="ai"?" selected":""), p3: (importMode==="ai"?exchangeText("exchange090", "ИИ прочитает все документы, согласует их и покажет конфликты до применения."):exchangeText("exchange091", "Все документы идеи будут заменены одной обратимой ревизией после проверки ZIP.")), p4: (liveStatus), p5: (esc(state.capsule?.title || exchangeText("exchange092", "Капсула не выбрана"))), p6: (importProgress), p7: (importAction)});
      const title = activeTab === "export" ? exchangeText("exchange093", "Экспорт проекта") : exchangeText("exchange094", "Импорт проекта");
      const subtitle = activeTab === "export" ? exchangeText("exchange095", "Создание ZIP для передачи в ChatGPT") : exchangeText("exchange096", "Проверка ZIP и применение к текущей идее");
      return exchangeText("exchange097", "<aside class=\"ia-exchange-zone ia-exchange-drawer\" aria-label=\"{p0}\"><header><span>{p1}</span><div><strong>{p2}</strong><small>{p3} · {p4}</small></div><button type=\"button\" class=\"ia-exchange-close\" data-exchange-close aria-label=\"Закрыть обмен\" title=\"Закрыть\">×</button></header><div class=\"ia-exchange-drawer-body\">{p5}{p6}</div></aside>", {p0: (title), p1: (activeTab === "export" ? "↥" : "↧"), p2: (title), p3: (esc(state.capsule?.title || this.vm.metadata.subject.title || exchangeText("exchange098", "Текущая капсула"))), p4: (subtitle), p5: (activeTab==="export"?exportConfig:importConfig), p6: (state.disabled_reason ? `<p class="ia-exchange-disabled">${esc(state.disabled_reason)}</p>` : "")});
    }

    async refreshExchange() {
      if (!exchangeApi) return;
      const capsuleId = this.vm?.metadata?.subject?.id || (this.entrySubject?.subjectType === "CAPSULE" ? this.entrySubject.subjectId : null);
      this.exchangeState = await exchangeApi.getState({capsuleId});
    }

    bindExchange(target = this.root) {
      const surfaceOwner=this.cmExchange;
      const capturedWorkspace=surfaceOwner?.workspaceId||this.workspaceId,capturedCapsule=surfaceOwner?.capsuleId||this.vm?.metadata?.subject?.id||this.entrySubject?.subjectId;
      const boundOperations=this.exchangeOperations(),boundActive=this.activeExchangeOperation(surfaceOwner?.tab);
      const exchangeApi=surfaceOwner?.api || window.desktopAPI?.ideaExchange;
      if (!exchangeApi) return;
      const source = target.querySelector("[data-exchange-source]");
      const snapshot = target.querySelector("[data-exchange-snapshot]");
      const importMode = target.querySelector("[data-exchange-import-mode]");
      if(source)source.onchange=event=>{this.exchangeContentMode=event.target.value;this.paintExchangeSurface();};
      if(snapshot)snapshot.onchange=event=>{this.exchangeSnapshotMode=event.target.value;};
      if(importMode)importMode.onchange=event=>{this.exchangeImportMode=event.target.value;this.paintExchangeSurface();};
      target.querySelectorAll("[data-exchange-tab]").forEach(button=>button.addEventListener("click",()=>{this.exchangeTab=button.dataset.exchangeTab;this.paintExchangeSurface();}));
      const run = async (operation,{control=false}={}) => {
        if(surfaceOwner&&!surfaceOwner.ownerCurrent())return;
        const lane=surfaceOwner?.tab || (this.exchangeTab==="import"?"import":"export");
        if(this.exchangeBusyLanes.has(lane)&&!control)return;
        const token={};this.exchangeLaneTokens ||= new Map();
        if(!control){this.exchangeBusyLanes.add(lane);this.exchangeLaneTokens.set(lane,token);}
        this.exchangeBusy=this.exchangeBusyLanes.size>0;
        this.paintExchangeSurface();this.startExchangePolling(surfaceOwner?.capsuleId||this.vm?.metadata?.subject?.id);
        try{await operation();}
        catch(error){if(!surfaceOwner||surfaceOwner.ownerCurrent())this.notify(error?.message||exchangeText("exchange099", "Операция обмена не выполнена"),true);}
        finally{
          if(!control&&this.exchangeLaneTokens.get(lane)===token){this.exchangeLaneTokens.delete(lane);this.exchangeBusyLanes.delete(lane);}
          this.exchangeBusy=this.exchangeBusyLanes.size>0;
          const visible=this.cmExchange;
          if(visible?.ctx.current()&&visible.ownerCurrent()&&(!surfaceOwner||surfaceOwner.ownerCurrent())){
            try{const value=await visible.api.getState({capsuleId:visible.capsuleId});if(this.cmExchange===visible&&visible.ctx.current()){this.exchangeState=value;this.paintExchangeSurface();}}catch(_){}
          }
          if(!this.exchangeBusy)this.stopExchangePolling();
        }
      };
      target.querySelector("[data-exchange-export]")?.addEventListener("click", () => run(async () => {
        const includeCurrentIdea = (source?.value || this.exchangeContentMode) === "current";
        if (includeCurrentIdea && !capturedWorkspace) throw new Error(exchangeText("exchange100", "У этой капсулы ещё нет текущей проработки."));
        const operation=await exchangeApi.prepareSnapshot({mode:snapshot?.value || this.exchangeSnapshotMode || "quick",capsuleId:surfaceOwner?.capsuleId||this.vm?.metadata?.subject?.id});
        if(surfaceOwner)surfaceOwner.snapshotOperationId=operation?.operation_id;
      }));
      target.querySelector("[data-exchange-finalize]")?.addEventListener("click", () => run(async () => {
        const capsuleId = capturedCapsule;
        const includeCurrentIdea = (source?.value || this.exchangeContentMode) === "current";
        const snapshotOperation = boundOperations.snapshot;
        if (!snapshotOperation || surfaceOwner?.snapshotOperationId && surfaceOwner.snapshotOperationId!==snapshotOperation.operation_id || snapshotOperation.input?.capsule_id && snapshotOperation.input.capsule_id!==surfaceOwner?.capsuleId || snapshotOperation.status !== "AWAITING_CONFIRMATION") throw new Error(exchangeText("exchange101", "Состав ZIP уже не готов к подтверждению."));
        const created = await exchangeApi.commitSnapshot({operationId:snapshotOperation.operation_id});
        const draft = await exchangeApi.startExportDraft({capsuleId,source:includeCurrentIdea?{kind:"workspace",workspace_id:capturedWorkspace}:{kind:"blank"},snapshotId:created.result.snapshot_id});
        await exchangeApi.prepareExportPreview({operationId:draft.operation_id});
        const completed = await exchangeApi.writeExport({operationId:draft.operation_id});
        if (completed?.result?.destination_basename) this.notify(exchangeText("exchange102", "ZIP сохранён в проекте: {p0}", {p0: (completed.result.destination_basename)}));
      }));
      target.querySelectorAll("[data-exchange-snapshot-exclude]").forEach(button=>button.addEventListener("click",()=>run(()=>exchangeApi.excludeSnapshotFile({operationId:boundOperations.snapshot.operation_id,filePath:button.dataset.exchangeSnapshotExclude}))));
      target.querySelectorAll("[data-exchange-snapshot-restore]").forEach(button=>button.addEventListener("click",()=>run(()=>exchangeApi.restoreSnapshotFile({operationId:boundOperations.snapshot.operation_id,filePath:button.dataset.exchangeSnapshotRestore}))));
      target.querySelectorAll("[data-exchange-snapshot-add]").forEach(button=>button.addEventListener("click",()=>run(()=>exchangeApi.addSnapshotFiles({operationId:boundOperations.snapshot.operation_id,kind:button.dataset.exchangeSnapshotAdd}))));
      target.querySelectorAll("[data-exchange-details]").forEach(button=>button.addEventListener("click",()=>this.showExchangeDetails(boundActive)));
      target.querySelector("[data-exchange-snapshot-freshness]")?.addEventListener("click",()=>run(async()=>{
        const result=await exchangeApi.snapshotFreshness({snapshotId:snapshot.value});
        this.notify(result.status==="ready"?exchangeText("exchange103", "Снимок соответствует текущим файлам проекта"):exchangeText("exchange104", "Снимок устарел: файлы проекта изменились"),result.status!=="ready");
      }));
      target.querySelector("[data-exchange-snapshot-delete]")?.addEventListener("click",()=>run(async()=>{
        const impact=await exchangeApi.snapshotDeleteImpact({snapshotId:snapshot.value});
        if(!await this.confirmSnapshotDelete(impact))return;
        await exchangeApi.deleteSnapshot({snapshotId:snapshot.value,expectedIndexRevision:impact.index_revision,confirmed:true});
        this.exchangeSnapshotId="off";
        this.notify(exchangeText("exchange105", "Снимок удалён из повторного выбора"));
      }));
      target.querySelector("[data-exchange-import]")?.addEventListener("click", () => run(async () => {
        const capsuleId = capturedCapsule;
        const draft = await exchangeApi.selectImportArchive({capsuleId});
        if (draft?.step === "archive_selected") await exchangeApi.validateImport({operationId:draft.operation_id});
      }));
      target.querySelector("[data-exchange-import-commit]")?.addEventListener("click", () => run(async () => {
        const importOperation = boundOperations.import;
        const preview = importOperation.preview || {};
        const confirmation = await this.confirmExchangeImport(preview);
        if (!confirmation) return;
        const confirmContentReview = !preview.requires_content_review || confirmation;
        const confirmExactDuplicate = preview.duplicate?.relation !== "exact" || confirmation;
        if(preview.requires_content_review&&confirmContentReview)await exchangeApi.resolveContentReview({operationId:importOperation.operation_id,decision:"import_without_promotion"});
        const result = await exchangeApi.commitNewWorkspace({operationId:importOperation.operation_id,confirmContentReview,confirmExactDuplicate});
        if (result?.result?.workspace_id) {
          this.notify(exchangeText("exchange106", "Импортирована новая независимая проработка"));
          await this.open(result.result.workspace_id);
        }
      }));
      target.querySelector("[data-exchange-replace]")?.addEventListener("click",()=>run(async()=>{
        const operation=boundOperations.import,preview=operation.preview||{};
        if(!await this.confirmExchangeApply(preview,"replace"))return;
        if(preview.requires_content_review)await exchangeApi.resolveContentReview({operationId:operation.operation_id,decision:"import_without_promotion"});
        await exchangeApi.prepareReplacement({operationId:operation.operation_id,workspaceId:capturedWorkspace});
      }));
      target.querySelector("[data-exchange-merge]")?.addEventListener("click",()=>run(async()=>{
        const operation=boundOperations.import,preview=operation.preview||{};
        if(!await this.confirmExchangeApply(preview,"ai"))return;
        if(preview.requires_content_review)await exchangeApi.resolveContentReview({operationId:operation.operation_id,decision:"import_without_promotion"});
        await exchangeApi.prepareMerge({operationId:operation.operation_id,workspaceId:capturedWorkspace});
      }));
      target.querySelector("[data-exchange-draft-prepare]")?.addEventListener("click",()=>run(()=>exchangeApi.prepareDraftRecovery({operationId:boundOperations.import.operation_id})));
      target.querySelector("[data-exchange-draft-ai-prepare]")?.addEventListener("click",()=>run(()=>exchangeApi.prepareDraftRecoveryAI({operationId:boundOperations.import.operation_id})));
      target.querySelector("[data-exchange-draft-commit]")?.addEventListener("click",()=>run(async()=>{const result=await exchangeApi.commitDraftRecovery({operationId:boundOperations.import.operation_id});if(result?.result?.workspace_id){this.notify(exchangeText("exchange107", "Создана новая черновая проработка"));await this.open(result.result.workspace_id);}}));
      target.querySelector("[data-exchange-draft-ai-commit]")?.addEventListener("click",()=>run(async()=>{const result=await exchangeApi.commitDraftRecoveryAI({operationId:boundOperations.import.operation_id});if(result?.result?.workspace_id){this.notify(exchangeText("exchange108", "Создан новый AI-восстановленный черновик"));await this.open(result.result.workspace_id);}}));
      target.querySelectorAll("[data-exchange-conflict]").forEach(select=>select.addEventListener("change",()=>run(async()=>{const operationId=boundOperations.import.operation_id,resolution=select.value;const edited=resolution==="edited"?await this.editExchangeConflict():null;if(resolution==="edited"&&edited===null){select.value="";return;}return exchangeApi.resolveConflict({operationId,conflictId:select.dataset.exchangeConflict,resolution,edited});})));
      target.querySelector("[data-exchange-merge-commit]")?.addEventListener("click",()=>run(async()=>{const operation=boundOperations.import,mode=operation.preview?.merge?.mode,result=await exchangeApi.commitMerge({operationId:operation.operation_id});if(result?.result?.workspace_id){this.notify(mode==="full_replace"?exchangeText("exchange109", "Документы идеи полностью заменены"):exchangeText("exchange110", "ИИ-внедрение применено ко всем документам"));await this.open(result.result.workspace_id);}}));
      target.querySelector("[data-exchange-cancel]")?.addEventListener("click", () => run(() => exchangeApi.cancel({operationId:boundActive.operation_id}),{control:true}));
      target.querySelector("[data-exchange-new-export]")?.addEventListener("click", () => {
        this.exchangeState = {...this.exchangeState,operation:null,operations:{...(this.exchangeState.operations||{}),export:null,snapshot:null}};
        if (this.vm) this.paintExchangeSurface(); else this.enterLibraryOnly();
      });
      target.querySelector("[data-exchange-new-import]")?.addEventListener("click", () => {
        this.exchangeState = {...this.exchangeState,operation:null,operations:{...(this.exchangeState.operations||{}),import:null}};
        if (this.vm) this.paintExchangeSurface(); else this.enterLibraryOnly();
      });
      target.querySelectorAll("[data-exchange-copy-export]").forEach(button=>button.addEventListener("click",async()=>{if(button.disabled)return;button.disabled=true;try{await exchangeApi.copyExportFile({exportId:button.dataset.exchangeCopyExport});this.notify(exchangeText("exchange111", "ZIP скопирован в буфер как файл"));}catch(error){if(!surfaceOwner||surfaceOwner.ownerCurrent()){this.notify(error?.message||exchangeText("exchange112", "Не удалось скопировать ZIP"),true);if(this.vm)this.paintExchangeSurface();}}finally{if(button.isConnected)button.disabled=false;}}));
      target.querySelectorAll("[data-exchange-save-copy]").forEach(button=>button.addEventListener("click",async()=>{if(button.disabled)return;button.disabled=true;try{const result=await exchangeApi.saveExportCopy({exportId:button.dataset.exchangeSaveCopy});if(result?.cancelled)return;this.notify(exchangeText("exchange113", "Копия ZIP сохранена в выбранную папку"));}catch(error){this.notify(error?.message||exchangeText("exchange114", "Не удалось сохранить копию ZIP"),true);}finally{if(button.isConnected)button.disabled=false;}}));
      target.querySelectorAll("[data-exchange-reveal-export]").forEach(button=>button.addEventListener("click",async()=>{if(button.disabled)return;button.disabled=true;try{await exchangeApi.revealExportFile({exportId:button.dataset.exchangeRevealExport});}catch(error){if(!surfaceOwner||surfaceOwner.ownerCurrent()){this.notify(error?.message||exchangeText("exchange115", "Не удалось открыть папку"),true);if(this.vm)this.paintExchangeSurface();}}finally{if(button.isConnected)button.disabled=false;}}));
    }

    editExchangeConflict() {
      return new Promise(resolve=>{
        const dialog=document.createElement('dialog');dialog.className='ia-dialog-card ia-exchange-conflict-editor';
        this.setExchangeDialogContent(dialog, "exchange116", "<h2>Итоговый текст конфликтного блока</h2><textarea aria-label=\"Итоговый текст\" rows=\"9\" style=\"width:100%;box-sizing:border-box\"></textarea><div class=\"ia-dialog-actions\"><button type=\"button\" data-cancel>Отмена</button><button type=\"button\" class=\"primary\" data-apply>Применить</button></div>");
        const input=dialog.querySelector('textarea');let done=false;
        const finish=value=>{if(done)return;done=true;this.closeExchangeDialog(dialog);resolve(value);};
        dialog.querySelector('[data-cancel]').onclick=()=>finish(null);dialog.querySelector('[data-apply]').onclick=()=>{if(!input.value.trim()){input.setCustomValidity(exchangeText("exchange117", "Введите итоговый текст"));input.reportValidity();return;}finish(input.value);};
        input.oninput=()=>input.setCustomValidity('');dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});this.showExchangeDialog(dialog,()=>finish(null));input.focus();
      });
    }

    setExchangeDialogContent(dialog,key,fallback,args={}) {
      const render=()=>exchangeText(key,fallback,typeof args==='function'?args():args);
      dialog.innerHTML=render();
      dialog._exchangeLocaleUnsubscribe=window.CanvasI18n?.subscribe(()=>{
        const template=document.createElement('template');template.innerHTML=render();
        const sameShape=(a,b)=>a.nodeType===b.nodeType&&(a.nodeType!==1||a.nodeName===b.nodeName)&&a.childNodes.length===b.childNodes.length&&[...a.childNodes].every((child,index)=>sameShape(child,b.childNodes[index]));
        if(dialog.childNodes.length!==template.content.childNodes.length||![...dialog.childNodes].every((child,index)=>sameShape(child,template.content.childNodes[index])))return;
        const update=(a,b)=>{if(a.nodeType===3){if(a.nodeValue!==b.nodeValue)a.nodeValue=b.nodeValue;return;}if(a.nodeType===1)for(const name of ['title','aria-label','placeholder']){if(b.hasAttribute(name))a.setAttribute(name,b.getAttribute(name));}for(let i=0;i<a.childNodes.length;i++)update(a.childNodes[i],b.childNodes[i]);};
        for(let i=0;i<dialog.childNodes.length;i++)update(dialog.childNodes[i],template.content.childNodes[i]);
      });
    }

    showExchangeDialog(dialog,onCancel){
      const captured=this.cmExchange,workspaceId=this.workspaceId,binding={...window.desktopAPI.workspace.binding()};
      const ownerCurrent=()=>{const now=window.desktopAPI.workspace.binding();return this.active&&this.workspaceId===workspaceId&&now.projectId===binding.projectId&&now.contextEpoch===binding.contextEpoch&&now.accountGeneration===binding.accountGeneration&&(!captured||captured.ownerCurrent());};
      const retire=()=>{if(!ownerCurrent())onCancel();};
      const events=['vsc-project-opened','vsc-selected-project-committed','vsc-idea-architect-route-changed','account-generation:changed'];
      for(const name of events)window.addEventListener(name,retire);
      const menuClosed=event=>{if(event.detail?.owner==='idea-architect'&&event.detail.reason==='owner-changed')onCancel();};document.addEventListener('vsc-context-menu-closed',menuClosed);
      dialog._exchangeCleanup=()=>{for(const name of events)window.removeEventListener(name,retire);document.removeEventListener('vsc-context-menu-closed',menuClosed);};
      document.body.append(dialog);dialog.addEventListener('cancel',event=>{event.preventDefault();onCancel();});dialog.showModal();
    }
    closeExchangeDialog(dialog){dialog._exchangeLocaleUnsubscribe?.();dialog._exchangeCleanup?.();dialog.close();dialog.remove();window.CanvasContextMenus?.restore();}

    showExchangeDetails(operation) {
      const overlay=document.createElement("dialog");
      overlay.className="ia-dialog-overlay ia-exchange-confirm";
      const preview=operation?.preview;
      const summary=preview ? [exchangeText("exchange118", "Источник: {p0}", {p0: (preview.source?.kind === "workspace" ? exchangeText("exchange119", "выбранная проработка") : exchangeText("exchange120", "чистая заготовка"))}),exchangeText("exchange121", "Поколение: {p0}", {p0: (preview.generation)}),exchangeText("exchange122", "Контекст программы: {p0}", {p0: (preview.program_status === "included" ? exchangeText("exchange123", "включённый снимок") : exchangeText("exchange124", "не включён"))}),exchangeText("exchange125", "Элементов: {p0}", {p0: (preview.totals?.entries || preview.totals?.accepted || 0)}),exchangeText("exchange126", "Объём: {p0} байт", {p0: (preview.totals?.uncompressed_bytes || 0)})].join("\n") : operation?.safe_error?.message || operation?.progress?.message || exchangeText("exchange127", "Дополнительных сведений нет.");
      this.setExchangeDialogContent(overlay, "exchange128", "<div class=\"ia-dialog-card\"><h2>Подробности операции</h2><p style=\"white-space:pre-line\">{p0}</p><div class=\"ia-dialog-actions\"><button type=\"button\" class=\"primary\" data-close>Закрыть</button></div></div>", ()=>{const summary=preview ? [exchangeText("exchange118", "Источник: {p0}", {p0: (preview.source?.kind === "workspace" ? exchangeText("exchange119", "выбранная проработка") : exchangeText("exchange120", "чистая заготовка"))}),exchangeText("exchange121", "Поколение: {p0}", {p0: (preview.generation)}),exchangeText("exchange122", "Контекст программы: {p0}", {p0: (preview.program_status === "included" ? exchangeText("exchange123", "включённый снимок") : exchangeText("exchange124", "не включён"))}),exchangeText("exchange125", "Элементов: {p0}", {p0: (preview.totals?.entries || preview.totals?.accepted || 0)}),exchangeText("exchange126", "Объём: {p0} байт", {p0: (preview.totals?.uncompressed_bytes || 0)})].join("\n") : operation?.safe_error?.message || operation?.progress?.message || exchangeText("exchange127", "Дополнительных сведений нет.");return {p0: (esc(summary))};});
      this.showExchangeDialog(overlay,()=>close());
      const close=()=>this.closeExchangeDialog(overlay);
      overlay.querySelector("[data-close]").onclick=close;
      overlay.addEventListener("click",event=>{if(event.target===overlay)close();});
    }

    confirmExchangeSnapshot(preview) {
      return new Promise(resolve=>{
        const overlay=document.createElement("dialog");
        overlay.className="ia-dialog-overlay ia-exchange-confirm";
        const warningCount=Object.values(preview.warnings||{}).filter(Boolean).length;
        const mode=preview.manifest?.mode === "deep" ? exchangeText("exchange129", "Подробный") : exchangeText("exchange130", "Быстрый");
        this.setExchangeDialogContent(overlay, "exchange131", "<div class=\"ia-dialog-card\"><h2>Проверить LLM-снимок программы</h2><p>Режим: {p0}<br>Модель: {p1}<br>Файлов: {p2}<br>Объём: {p3} байт<br>Предупреждений: {p4}</p><p>{p5}</p><p>До подтверждения снимок не записан. После записи сохранятся текущая и предыдущая версии каждого режима.</p><div class=\"ia-dialog-actions\"><button type=\"button\" data-cancel>Отмена</button><button type=\"button\" class=\"primary\" data-confirm>Сохранить снимок</button></div></div>", ()=>{const mode=preview.manifest?.mode === "deep" ? exchangeText("exchange129", "Подробный") : exchangeText("exchange130", "Быстрый");return {p0: (mode), p1: (esc(preview.model || exchangeText("exchange132", "выбранная в настройках"))), p2: (preview.manifest?.file_count || 0), p3: (preview.manifest?.total_bytes || 0), p4: (warningCount), p5: (esc(preview.selection?.summary || exchangeText("exchange133", "LLM завершила сборку и Canvas проверил точность копий.")))};});
        this.showExchangeDialog(overlay,()=>finish(false));
        const finish=value=>{this.closeExchangeDialog(overlay);resolve(value);};
        overlay.querySelector("[data-cancel]").onclick=()=>finish(false);
        overlay.querySelector("[data-confirm]").onclick=()=>finish(true);
        overlay.addEventListener("click",event=>{if(event.target===overlay)finish(false);});
      });
    }

    confirmSnapshotDelete(impact) {
      return new Promise(resolve=>{
        const overlay=document.createElement("dialog");
        overlay.className="ia-dialog-overlay ia-exchange-confirm";
        this.setExchangeDialogContent(overlay, "deleteSnapshot", "<div class=\"ia-dialog-card\"><h2>Удалить снимок?</h2><p>Ссылок в экспортах: {p0}<br>Ссылок в импортах: {p1}<br>Старые ZIP и импортированные источники не изменятся.</p><div class=\"ia-dialog-actions\"><button type=\"button\" data-cancel>Отмена</button><button type=\"button\" class=\"primary\" data-confirm>Удалить снимок</button></div></div>", {p0:impact.references?.exports || 0,p1:impact.references?.imports || 0});
        this.showExchangeDialog(overlay,()=>finish(false));
        const finish=value=>{this.closeExchangeDialog(overlay);resolve(value);};
        overlay.querySelector("[data-cancel]").onclick=()=>finish(false);
        overlay.querySelector("[data-confirm]").onclick=()=>finish(true);
        overlay.addEventListener("click",event=>{if(event.target===overlay)finish(false);});
      });
    }

    confirmExchangeApply(preview, mode) {
      return new Promise(resolve=>{
        const replacing=mode==="replace",overlay=document.createElement("dialog");
        overlay.className="ia-dialog-overlay ia-exchange-confirm";
        const title=replacing?exchangeText("exchange134", "Подготовить полную замену?"):exchangeText("exchange135", "Подготовить внедрение через ИИ?");
        const description=replacing
          ? exchangeText("exchange136", "Все пять основных документов текущей идеи будут заменены содержимым ZIP. Перед применением Canvas сохранит предыдущую ревизию для восстановления.")
          : exchangeText("exchange137", "ИИ прочитает текущие и импортированные документы, обновит все пять документов и покажет реальные конфликты до применения.");
        const warnings=[preview.requires_content_review?exchangeText("exchange138", "В архиве есть неоднозначно заполненные разделы — они будут импортированы без автоматического повышения стадии."):"",preview.duplicate?.relation==="exact"?exchangeText("exchange139", "Этот архив уже импортировался ранее."):""].filter(Boolean);
        this.setExchangeDialogContent(overlay, "exchange140", "<div class=\"ia-dialog-card\"><h2>{p0}</h2><p>{p1}</p>{p2}<div class=\"ia-dialog-actions\"><button type=\"button\" data-cancel>Отмена</button><button type=\"button\" class=\"primary\" data-confirm>Продолжить</button></div></div>", ()=>{const title=replacing?exchangeText("exchange134", "Подготовить полную замену?"):exchangeText("exchange135", "Подготовить внедрение через ИИ?");const description=replacing
          ? exchangeText("exchange136", "Все пять основных документов текущей идеи будут заменены содержимым ZIP. Перед применением Canvas сохранит предыдущую ревизию для восстановления.")
          : exchangeText("exchange137", "ИИ прочитает текущие и импортированные документы, обновит все пять документов и покажет реальные конфликты до применения.");const warnings=[preview.requires_content_review?exchangeText("exchange138", "В архиве есть неоднозначно заполненные разделы — они будут импортированы без автоматического повышения стадии."):"",preview.duplicate?.relation==="exact"?exchangeText("exchange139", "Этот архив уже импортировался ранее."):""].filter(Boolean);return {p0: (title), p1: (description), p2: (warnings.length?`<p>${warnings.map(esc).join("<br>")}</p>`:"")};});
        this.showExchangeDialog(overlay,()=>finish(false));
        const finish=value=>{this.closeExchangeDialog(overlay);resolve(value);};
        overlay.querySelector("[data-cancel]").onclick=()=>finish(false);
        overlay.querySelector("[data-confirm]").onclick=()=>finish(true);
      });
    }

    confirmExchangeImport(preview) {
      if (!preview.requires_content_review && preview.duplicate?.relation !== "exact") return Promise.resolve(true);
      return new Promise(resolve => {
        const overlay = document.createElement("dialog");
        overlay.className = "ia-dialog-overlay ia-exchange-confirm";
        const warnings = [
          preview.requires_content_review ? exchangeText("exchange141", "Часть обязательных смысловых областей не подтверждена автоматически. Стадия не будет повышена без доказательств.") : "",
          preview.duplicate?.relation === "exact" ? exchangeText("exchange142", "Этот точный результат уже импортировался. Будет создана ещё одна независимая проработка.") : ""
        ].filter(Boolean);
        this.setExchangeDialogContent(overlay, "exchange143", "<div class=\"ia-dialog-card\"><h2>Подтвердите импорт</h2>{p0}<div class=\"ia-dialog-actions\"><button type=\"button\" data-cancel>Отмена</button><button type=\"button\" class=\"primary\" data-confirm>Импортировать новой идеей</button></div></div>", ()=>{const warnings = [
          preview.requires_content_review ? exchangeText("exchange141", "Часть обязательных смысловых областей не подтверждена автоматически. Стадия не будет повышена без доказательств.") : "",
          preview.duplicate?.relation === "exact" ? exchangeText("exchange142", "Этот точный результат уже импортировался. Будет создана ещё одна независимая проработка.") : ""
        ].filter(Boolean);return {p0: (warnings.map(value => `<p>${esc(value)}</p>`).join(""))};});
        this.showExchangeDialog(overlay,()=>finish(false));
        const finish = value => { this.closeExchangeDialog(overlay); resolve(value); };
        overlay.querySelector("[data-cancel]").onclick = () => finish(false);
        overlay.querySelector("[data-confirm]").onclick = () => finish(true);
        overlay.addEventListener("click", event => { if (event.target === overlay) finish(false); });
      });
    }

    renderChatSettings(selectedTechnical) {
      const host = document.querySelector("#codexChatPanel .codex-chat-models");
      if (!host) return;
      let settings = host.querySelector("#ideaArchitectChatSettings");
      if (!settings) { settings = document.createElement("div"); settings.id = "ideaArchitectChatSettings"; settings.className = "ia-chat-settings"; host.append(settings); }
      if (this.currentStage() === "FOUNDATION") {
        settings.hidden=true;settings.replaceChildren();
        return;
      }
      const technical = stageScopeNeedsTechnical(this.currentStage());
      const working = ["IDEA", "TECHNICAL"].includes(this.currentStage());
      settings.hidden = false;
      settings.innerHTML = `${working ? `<select data-ia-autonomy title="Режим работы: кто принимает существенные решения" aria-label="Режим работы"><option value="USER_LEADS">Вы ведёте</option><option value="COLLABORATIVE">Совместно</option><option value="AI_LEADS">AI ведёт</option><option value="AUTONOMOUS">Автономно</option></select><button type="button" class="ia-compact-setting" data-ia-autonomy-compact aria-label="Режим работы">↔</button>` : `<span class="ia-chat-settings-label">Контрольная стадия</span>`}<select data-ia-access title="Права модели в Idea Architect" aria-label="Доступ в Idea Architect"><option value="partial">Частичный</option><option value="fullAccess">Полный доступ</option></select><button type="button" class="ia-compact-setting" data-ia-access-compact aria-label="Доступ в Idea Architect">🛡</button>`;
      const autonomy = settings.querySelector("[data-ia-autonomy]");
      if (autonomy) {
        autonomy.value = technical && selectedTechnical ? selectedTechnical.autonomy_mode : this.vm.metadata.autonomy_mode;
        autonomy.onchange = event => {void this.changeNativeSettings({autonomy_mode:event.target.value},{technicalWorkspaceId:technical?this.technicalWorkspaceId:null,control:event.target}).catch(()=>{});};
        const autonomyCompact=settings.querySelector("[data-ia-autonomy-compact]");if(autonomyCompact){autonomyCompact.title=`Режим работы: ${autonomy.selectedOptions?.[0]?.textContent||autonomy.value}`;autonomyCompact.onclick=()=>{try{autonomy.showPicker?.();}catch(_){autonomy.focus();autonomy.click();}};}
      }
      const access = settings.querySelector("[data-ia-access]");
      if (access) {
        access.value = this.vm.metadata.access_mode || "partial";
        access.classList.toggle("full-access", access.value === "fullAccess");
        const accessCompact=settings.querySelector("[data-ia-access-compact]");if(accessCompact){accessCompact.classList.toggle("full-access",access.value==="fullAccess");accessCompact.title=`Доступ: ${access.selectedOptions?.[0]?.textContent||access.value}`;accessCompact.onclick=()=>{try{access.showPicker?.();}catch(_){access.focus();access.click();}};}
        access.onchange = async event => {
          const previous=this.vm.metadata.access_mode||'partial',next=event.target.value,workspaceId=this.workspaceId,navigationEpoch=this.navigationEpoch,binding={...window.desktopAPI.workspace.binding()};
          event.target.value=previous;
          if(next==='fullAccess'){
            const confirm=window.requestCodexFullAccessConfirmation;if(typeof confirm!=='function')return this.notify('Не удалось открыть подтверждение полного доступа Idea Architect',true);
            const accepted=await confirm({message:window.CanvasI18n?.getState().applied?window.CanvasI18n.t('idea.chat.confirmAccess'):'Расширенный режим Idea Architect разрешит выполнять команды и использовать сеть без дополнительных подтверждений. Запись останется ограничена документами текущей фазы; код проекта не изменяется.'});
            if(!accepted)return;
          }
          const current=window.desktopAPI.workspace.binding();if(this.workspaceId!==workspaceId||this.navigationEpoch!==navigationEpoch||current?.projectId!==binding.projectId||current?.contextEpoch!==binding.contextEpoch||!event.target.isConnected)return;
          event.target.value=next;
          await this.changeNativeSettings({access_mode:next,...(next==='fullAccess'?{confirm_full_access:true}:{})},{control:event.target}).catch(()=>{});
        };
      }
    }

    technicalStageContext(stage) {
      if (!stageScopeNeedsTechnical(stage) || !this.technicalWorkspaceId) return "";
      const technical = (this.vm.technicalWorkspaces || []).find(item => item.technical_workspace_id === this.technicalWorkspaceId);
      if (!technical) return "";
      const all = this.vm.technicalWorkspaces || [];
      const control = all.length > 1 ? `<select data-ia-technical-context title="Выбрать независимую техническую проработку">${all.map(item => `<option value="${esc(item.technical_workspace_id)}"${item.technical_workspace_id === this.technicalWorkspaceId ? " selected" : ""}>${esc(item.title)}</option>`).join("")}</select>` : `<strong>${esc(technical.title)}</strong>`;
      return `<div class="ia-technical-context"><span>Техническая проработка</span>${control}</div>`;
    }

    implementationHandoff(stage, revision) {
      const technical = stage === "TECHNICAL" ? (this.vm.technicalWorkspaces || []).find(item => item.technical_workspace_id === this.technicalWorkspaceId) : null;
      const label = stage === "IDEA" ? "Идея проверена" : "Техдок проверен";
      const mark = stage === "IDEA" ? "1" : "2";
      return `<section class="ia-implementation-handoff" style="--ia-stage:102,190,164"><div class="ia-implementation-mark">${mark}</div><div class="ia-implementation-copy"><strong>Внедрение</strong><small>${label} · rev ${esc(revision)}</small></div><div class="ia-implementation-actions"><button type="button" class="secondary" data-static-hover data-ordinary-chat="new" data-ordinary-stage="${stage}"${this.busy ? " disabled" : ""}>Открыть в обычном чате</button><button type="button" class="primary" data-static-hover data-implementation-chat="new" data-implementation-stage="${stage}"${this.busy ? " disabled" : ""}>Запустить проектное внедрение</button></div></section>`;
    }

    planStatus(plan){
      const execution=plan?.execution,labels={DRAFT:"Черновик",BLOCKED:"Нужно внимание",STALE:"Источник изменился",PLAN_DRAFT:"Черновик",MAPPING:"Составление карты",REVIEWING_MAP:"Проверка карты",WRITING_GROUPS:"Подготовка групп",REVIEWING_WHOLE:"Проверка целого плана",WRITING_VERIFICATION:"Финальные проверки",PLAN_READY:"Готов к внедрению",PLAN_BLOCKED:"Нужно внимание",PLAN_STALE:"Источник изменился"};
      if(execution?.waiting_capacity)return "Ожидает свободную модель";
      if(execution?.status==="DAMAGED")return "Повреждена запись продолжения";
      if(execution?.control_intent==="stop")return "Остановлен";
      if(execution?.control_intent==="pause")return "Приостановлен";
      if(["dispatching","running"].includes(execution?.checkpoint?.status)&&!execution.running)return "Сверяется прежний ход";
      return labels[plan?.state]||plan?.current_operation||plan?.state||"Подготовка";
    }
    planBranch(plan,profile){
      const ready=plan?.state==="PLAN_READY"&&!plan.stale&&!plan.damaged;
      const accepted=plan?.groups?.filter(item=>item.status==="accepted").length||0,total=plan?.groups?.length||0;
      const title=profile==="detailed"?"Подробный план":profile==="standard"?"Обычный план":"Ветка плана";
      if(!plan)return `<section class="ia-plan-branch"><div><strong>${title}</strong><small>${profile==="detailed"?"минимальные функциональные шаги":"смысловые функциональные шаги"}</small></div><button type="button" data-create-plan="${profile}"${this.busy?" disabled":""}>Создать</button></section>`;
      const details=`<button type="button" data-plan-details="${esc(plan.plan_id)}">Информация · чаты</button>`,error=plan.last_error?.message||plan.execution?.last_error?.message;
      const head=`<div><strong>${title}</strong><small>${esc(this.planStatus(plan))} · группы ${accepted}/${total}${plan.step_index?.length?` · ${plan.step_index.length} шагов`:""}</small>${error?`<small class="ia-plan-error">${esc(error)}</small>`:""}</div>`;
      if(plan.damaged)return `<section class="ia-plan-branch damaged">${head}${details}</section>`;
      if(plan.stale||plan.state==="STALE"||plan.state==="PLAN_STALE")return `<section class="ia-plan-branch">${head}${details}<button type="button" data-create-plan="${profile}"${this.busy?" disabled":""}>Создать новый план</button></section>`;
      const pending=Boolean(plan.execution?.running)||["dispatching","running"].includes(plan.execution?.checkpoint?.status);
      const control=pending?`<div class="ia-plan-controls"><button type="button" data-plan-control="pause" data-plan-id="${esc(plan.plan_id)}">Пауза</button><button type="button" data-plan-control="stop" data-plan-id="${esc(plan.plan_id)}">Остановить</button></div>`:"";
      return `<section class="ia-plan-branch${ready?" ready":""}">${head}${details}${control}${ready?`<div class="ia-implementation-actions"><button type="button" class="secondary" data-ordinary-chat="new" data-ordinary-stage="PLAN" data-ordinary-plan-workspace="${esc(plan.plan_id)}"${this.busy?" disabled":""}>Открыть в обычном чате</button><button type="button" class="primary" data-plan-implementation="new" data-plan-workspace="${esc(plan.plan_id)}"${this.busy?" disabled":""}>Запустить проектное внедрение</button></div>`:`<button type="button" data-continue-plan="${esc(plan.plan_id)}" data-plan-profile="${esc(profile||"standard")}"${this.busy||pending||plan.execution?.status==="DAMAGED"?" disabled":""}>Продолжить план</button>`}</section>`;
    }
    planBranchesHtml(){
      const all=this.vm.planWorkspaces||[],plans=all.filter(item=>item.technical_workspace_id===this.technicalWorkspaceId||item.damaged&&!item.technical_workspace_id);
      return ["standard","detailed"].map(profile=>{const matches=plans.filter(item=>item.profile===profile);return matches.length?matches.map(plan=>this.planBranch(plan,profile)).join(""):this.planBranch(null,profile);}).join("")+plans.filter(item=>!["standard","detailed"].includes(item.profile)).map(plan=>this.planBranch(plan,plan.profile)).join("");
    }
    bindPlanActions(scope=this.root){
      scope.querySelectorAll("[data-create-plan]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.createPlan(button.dataset.createPlan,button);});
      scope.querySelectorAll("[data-continue-plan]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.continuePlan(button.dataset.continuePlan,button.dataset.planProfile,button);});
      scope.querySelectorAll("[data-plan-implementation]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.openImplementationChat("PLAN",button,button.dataset.planWorkspace);});
      scope.querySelectorAll("[data-ordinary-plan-workspace]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.openOrdinaryChat("PLAN",button,button.dataset.ordinaryPlanWorkspace);});
      scope.querySelectorAll("[data-plan-details]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.showPlanDetails(button.dataset.planDetails);});
      scope.querySelectorAll("[data-plan-control]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.controlPlan(button.dataset.planId,button.dataset.planControl,button);});
    }
    async refreshPlanProgress(){
      const workspaceId=this.workspaceId,projectPath=activeProjectPath,epoch=this.navigationEpoch,progressEpoch=this.planProgressEpoch||0;
      if(!this.active||!workspaceId||!api.planProgress)return;
      const result=await api.planProgress({workspaceId});
      if(!this.active||this.workspaceId!==workspaceId||activeProjectPath!==projectPath||this.navigationEpoch!==epoch||(this.planProgressEpoch||0)!==progressEpoch)return;
      this.vm.planWorkspaces=result.plans;
      const branches=this.root.querySelector(".ia-plan-branches");if(!branches)return;
      const html=this.planBranchesHtml();if(branches.innerHTML===html)return;
      branches.innerHTML=html;this.bindPlanActions(branches);this.layoutStages();
    }
    startPlanPolling(){
      if(this.planPollTimer||!api.planProgress)return;
      this.planPollTimer=setInterval(async()=>{
        if(!this.active){clearInterval(this.planPollTimer);this.planPollTimer=null;return;}
        if(this.planPollPending||!this.root.querySelector(".ia-plan-branches"))return;
        const workspaceId=this.workspaceId,projectPath=activeProjectPath,epoch=this.navigationEpoch;this.planPollPending=true;try{await this.refreshPlanProgress();}catch(error){if(this.active&&this.workspaceId===workspaceId&&activeProjectPath===projectPath&&this.navigationEpoch===epoch){const branches=this.root.querySelector(".ia-plan-branches");if(branches)branches.title=error.message||"Не удалось обновить состояние плана";}}finally{this.planPollPending=false;}
      },1500);
    }
    async controlPlan(planWorkspaceId,intent,button){
      const workspaceId=this.workspaceId,projectPath=activeProjectPath,epoch=this.navigationEpoch;
      const current=()=>this.active&&this.workspaceId===workspaceId&&activeProjectPath===projectPath&&this.navigationEpoch===epoch;
      button.disabled=true;
      try{await api.planControl({workspaceId,planWorkspaceId,intent});if(current()){this.planProgressEpoch=(this.planProgressEpoch||0)+1;await this.refreshPlanProgress();}}
      catch(error){if(current())this.notify(error.message||"Не удалось выполнить управление планом",true);}
      finally{if(current()&&button.isConnected)button.disabled=false;}
    }
    showPlanDetails(planWorkspaceId){
      this.planDetailsOverlay?.remove();
      const workspaceId=this.workspaceId,projectPath=activeProjectPath,epoch=this.navigationEpoch,overlay=document.createElement("div");
      overlay.className="ia-dialog-overlay ia-plan-dialog";this.planDetailsOverlay=overlay;
      overlay.innerHTML=`<div class="ia-dialog-card" role="dialog" aria-modal="true" aria-label="План и чаты"><header><strong>План</strong><button type="button" data-close aria-label="Закрыть">×</button></header><nav><button type="button" data-plan-tab="info">Информация</button><button type="button" data-plan-tab="author">Автор</button><button type="button" data-plan-tab="reviewer">Проверяющий</button><button type="button" data-plan-tab="documents">Документы</button></nav><div data-plan-content></div></div>`;
      document.body.append(overlay);let request=0;
      const current=()=>overlay.isConnected&&this.active&&this.workspaceId===workspaceId&&activeProjectPath===projectPath&&this.navigationEpoch===epoch;
      const close=()=>{overlay.remove();if(this.planDetailsOverlay===overlay)this.planDetailsOverlay=null;};
      overlay.querySelector("[data-close]").onclick=close;overlay.onclick=event=>{if(event.target===overlay)close();};
      const load=async tab=>{
        const token=++request,content=overlay.querySelector("[data-plan-content]");content.textContent="Загрузка…";
        try{
          let html;
          if(tab==="documents"){const plan=await api.planView({workspaceId,planWorkspaceId});html=plan?.documents?.length?plan.documents.map(doc=>`<article><strong>${esc(doc.relativePath)}</strong>${doc.error?`<p class="ia-plan-error">${esc(doc.error.message)}</p>`:""}<pre>${esc(doc.content)}</pre></article>`).join(""):`<p>${esc(plan?.last_error?.message||"Документы пока не подготовлены.")}</p>`;}
          else if(tab==="info"){const result=await api.planProgress({workspaceId}),plan=result.plans.find(item=>item.plan_id===planWorkspaceId);html=plan?`<p>${esc(this.planStatus(plan))}</p><p>Группы: ${plan.groups?.filter(item=>item.status==="accepted").length||0}/${plan.groups?.length||0}</p><p>${esc(plan.current_operation||"")}</p><p>${esc(plan.execution?.model_profile?.modelId||"")} ${esc(plan.execution?.model_profile?.reasoningEffort||"")}</p><p class="ia-plan-error">${esc(plan.last_error?.message||plan.execution?.last_error?.message||"")}</p>`:"<p>Ветка не найдена.</p>";}
          else{const value=await api.planConversation({workspaceId,planWorkspaceId,role:tab});html=`${value.reason?`<p>${esc(value.reason)}</p>`:""}${value.threadId?`<small>${esc(value.threadId)}</small>`:""}`+(value.messages||[]).map(message=>`<article class="ia-plan-message"><strong>${esc(message.role||"Сообщение")}</strong><pre>${esc(message.text||"")}</pre></article>`).join("");}
          if(current()&&token===request)content.innerHTML=html;
        }catch(error){if(current()&&token===request)content.textContent=error.message||"Не удалось прочитать данные";}
      };
      overlay.querySelectorAll("[data-plan-tab]").forEach(button=>button.onclick=()=>load(button.dataset.planTab));load("info");
    }

    transitionProgressAction(progress) {
      const running=["PREPARING","RUNNING","COMMITTING"].includes(progress.status);
      const steps={TRANSFORM:"Подготавливается техническая основа",AUDIT:"Проверяется полнота перехода",CORRECTION:"Исправляются замечания проверки",PUBLISH:"Сохраняются документы"};
      const [stepName,step]=progress.phase==="CHAT"?["chat","Запускается технический диалог"]
        :Object.hasOwn(steps,progress.currentStep)?[progress.currentStep,steps[progress.currentStep]]
        :["default","Выполняется переход"];
      const stop=running&&progress.status!=="COMMITTING"&&progress.operationId?`<button class="ia-transition-action secondary" type="button" data-phase-stop data-operation-id="${esc(progress.operationId)}" data-i18n-key="idea.stage.readiness.stop">Остановить</button>`:"";
      const restart=progress.phase==="DOCUMENTS"&&!running&&progress.operationId?`<button class="ia-transition-action secondary" type="button" data-static-hover data-phase-transition="TECHNICAL" data-operation-action="restart" data-operation-id="${esc(progress.operationId)}" data-i18n-key="idea.transition.restart"${this.busy?" disabled":""}>Начать заново</button><button class="ia-transition-action secondary" type="button" data-phase-cancel data-operation-id="${esc(progress.operationId)}" data-i18n-key="idea.transition.cancel"${this.busy?" disabled":""}>Отменить переход</button>`:"";
      return `<div class="ia-post-check-actions" data-transition-for="${progress.phase==="CHAT"&&this.currentStage()==="TECHNICAL"?"TECHNICAL":"IDEA"}"><button class="ia-transition-action" style="--ia-stage:133,158,229" type="button" data-static-hover data-phase-transition="TECHNICAL" data-operation-action="continue" data-technical-workspace="${esc(progress.technicalWorkspaceId||"")}" data-i18n-key="idea.transition.${running?'running':'continue'}"${running||!progress.canContinue||this.busy?" disabled":""}>${running?"Переход выполняется…":"Продолжить переход"}</button>${stop}${restart}<div class="ia-operation-progress inline" data-phase-operation-progress data-fallback="${esc(step)}" data-fallback-key="idea.transition.step.${stepName}" data-error="${esc(progress.message||"")}">${esc(progress.message||step)}</div></div>`;
    }

    transitionAction(stage) {
      const progress=this.vm.transitionProgress;
      if(progress&&(stage==="IDEA"||stage==="TECHNICAL"&&progress.phase==="CHAT"))return this.transitionProgressAction(progress);
      const session = this.session(stage);
      const revision = this.currentRevision(stage);
      const ready = session.last_outcome === "READY_TO_TRANSITION" && Number(session.last_revision) === Number(revision);
      if (!ready) return "";
      if (stage === "IDEA") {
        const hasTechnical = Boolean((this.vm.technicalWorkspaces || []).length);
        return `<div class="ia-post-check-actions" data-transition-for="IDEA"><button class="ia-transition-action" style="--ia-stage:133,158,229" type="button" data-static-hover data-phase-transition="TECHNICAL"${this.busy ? " disabled" : ""}>${hasTechnical ? "Новая техническая проработка" : "Начать техническую проработку"}</button>${this.implementationHandoff(stage,revision)}</div>`;
      }
      if (stage === "TECHNICAL") {
        const plans=(this.vm.planWorkspaces||[]).filter(item=>item.technical_workspace_id===this.technicalWorkspaceId);
        return `<div class="ia-post-check-actions" data-transition-for="TECHNICAL">${this.implementationHandoff(stage,revision)}<div class="ia-plan-branches">${this.planBranchesHtml()}</div></div>`;
      }
      return "";
    }

    foundationMaterialHtml(material, readOnly = false) {
      const frozen=readOnly?'<span class="ia-foundation-frozen">Зафиксировано при старте</span>':"";
      const diagnostic=material.status === "UNREADABLE" || material.snapshot_status === "UNREADABLE" ? `<span class="ia-foundation-material-error">${esc(material.error || material.snapshot_error || "Материал не удалось прочитать")}</span>`:"";
      return `<article class="ia-foundation-material${material.kind === "image" ? " image" : ""}" data-foundation-material="${esc(material.id)}"${material.kind === "image" ? ' data-foundation-image="true"' : ""}><div class="ia-foundation-preview">${material.kind === "image" ? '<span>▧</span>' : `<span>${material.kind === "document" ? "DOC" : material.kind === "archive" ? "ZIP" : "TXT"}</span>`}</div><div><strong title="${esc(material.name)}">${esc(material.name)}</strong><small>${esc(material.kind || "файл")} · ${Math.max(1,Math.ceil(Number(material.size || 0)/1024))} КиБ</small>${frozen}${diagnostic}</div>${readOnly ? "" : `<button type="button" data-foundation-remove="${esc(material.id)}" aria-label="Убрать материал">×</button>`}</article>`;
    }

    renderFoundation() {
      const foundation=this.vm.foundation;
      if(!foundation)return '<div class="ia-foundation-legacy">Этот workspace создан до появления Фазы 0.</div>';
      const completed=foundation.status==="COMPLETED";
      const materials=completed?(this.vm.foundationSnapshot?.materials||[]):(this.vm.foundationMaterials||[]);
      if(completed)return `<div class="ia-foundation-panel completed"><div class="ia-foundation-readonly-head"><span>✓</span><div><strong>Основание зафиксировано</strong><small>${formatDateTime(foundation.completed_at)}</small></div></div>${this.vm.foundationSnapshot?.intent_text?`<section class="ia-foundation-intent-readonly"><strong>Исходное намерение</strong><p>${esc(this.vm.foundationSnapshot.intent_text)}</p></section>`:""}<div class="ia-foundation-materials">${materials.length?materials.map(item=>this.foundationMaterialHtml(item,true)).join(""):'<div class="ia-foundation-no-materials">Запуск выполнен без дополнительных материалов.</div>'}</div><div class="ia-foundation-mode-readonly">Учёт реализации: <strong>${esc(this.vm.foundationSnapshot?.implementation_mode||"OFF")}</strong></div></div>`;
      const capability=this.vm.foundationCapabilities?.implementation||{available:false,reason:"Проект недоступен"};
      const starting=foundation.status==="STARTING"||this.busy;
      const runtimeBlocked=Boolean(capability.blocking);
      const intent=this.foundationDraft==null?foundation.intent_text:this.foundationDraft;
      const stopLaunch=starting&&this.foundationLaunchRequestId?`<button class="ia-foundation-stop" type="button" data-foundation-stop${this.foundationLaunchStopRequested?" disabled":""}>${this.foundationLaunchStopRequested?"Останавливаю…":"Остановить запуск"}</button>`:"";
      return `<div class="ia-foundation-panel editable" data-foundation-drop><div class="ia-foundation-intro"><span>0</span><div><h2>Основание идеи</h2><p>Добавьте любой набор источников — или запустите разработку только по капсуле.</p></div></div><div class="ia-foundation-drop"><strong>Перетащите файлы, изображения и ZIP сюда</strong><small>До 12 файлов · 20 МиБ каждый · 60 МиБ всего</small><button type="button" data-foundation-choose${starting?" disabled":""}>Выбрать материалы</button></div><label class="ia-foundation-intent"><span>Что вы хотите изменить или создать?</span><textarea data-foundation-intent maxlength="32768" placeholder="Необязательно. Опишите цель, пожелания или важную развилку…"${starting?" disabled":""}>${esc(intent||"")}</textarea><small>Сохраняется автоматически · до 32 КиБ UTF-8</small></label><label class="ia-foundation-implementation${capability.available?"":" disabled"}"><input type="checkbox" data-foundation-implementation${foundation.include_implementation?" checked":""}${!capability.available||starting?" disabled":""}><span><strong>Учитывать текущую реализацию</strong><small>${esc(capability.available?"AI посмотрит только релевантные части подключённого проекта; права не изменятся.":capability.reason||"Проект недоступен.")}</small></span></label>${runtimeBlocked?`<div class="ia-foundation-runtime-error" role="alert">${esc(capability.reason)}</div>`:""}<div class="ia-foundation-materials">${materials.map(item=>this.foundationMaterialHtml(item,false)).join("")}</div><button class="ia-foundation-launch" type="button" data-foundation-launch${starting||runtimeBlocked?" disabled":""}>${starting?"Запускаю Фазу 1…":"Начать разработку идеи"}</button>${stopLaunch}<small class="ia-foundation-launch-note">Один стартовый AI-ход создаст первое понимание и направление Фазы 1.</small></div>`;
    }

    renderStage(stage, expanded) {
      const current = this.currentStage() === stage;
      const collapsed = expanded !== stage;
      const docs = this.selectedStageDocuments(stage);
      const access = this.stageAccess(stage);
      const working = ["IDEA", "TECHNICAL"].includes(stage);
      const disabled = this.busy ? " disabled" : "";
      const transitionStarting=stage==="TECHNICAL"&&this.vm.transitionProgress?.phase==="CHAT"&&this.vm.transitionProgress?.technicalWorkspaceId===this.technicalWorkspaceId;
      const pendingCheck=this.vm.pendingPhaseOperation?.kind===`${stage}_READINESS`?this.vm.pendingPhaseOperation:null;
      const checkRunning=pendingCheck&&["PREPARING","RUNNING"].includes(pendingCheck.status),checkCommitting=pendingCheck?.status==="COMMITTING";
      const readiness=checkCommitting?['saving','Сохраняю проверку…']:checkRunning?['running','Проверка выполняется…']:pendingCheck?['resume','Продолжить проверку']:['check','Проверить этап'];
      const checkText=esc(tr('stage.readiness.'+readiness[0],readiness[1]));
      const action = !collapsed && working ? transitionStarting
        ? ""
        : `<div class="ia-stage-actions">${checkRunning||checkCommitting?`<button class="ia-check-action" type="button" data-ia-readiness="${readiness[0]}" disabled>${checkText}</button>${checkCommitting?"":`<button type="button" data-phase-stop data-operation-id="${esc(pendingCheck.operationId)}">${esc(tr('stage.readiness.stop','Остановить'))}</button>`}`:`<button class="ia-check-action" type="button" data-ia-readiness="${readiness[0]}" data-check-stage="${stage}"${disabled}>${checkText}</button>${pendingCheck?.canCancel?`<button type="button" data-phase-cancel data-operation-id="${esc(pendingCheck.operationId)}"${this.busy?" disabled":""}>${esc(tr('stage.readiness.cancel','Отменить'))}</button>`:""}`}</div>` : "";
      const transition = !collapsed && current ? this.transitionAction(stage) : "";
      const readingControls = !collapsed && working ? this.documentReadingControls(stage) : "";
      return `<section class="ia-stage-zone${current ? " is-current" : ""}${collapsed ? " is-collapsed" : ""}${access.available ? "" : " is-locked"}" data-stage="${stage}" data-stage-number="${STAGE_META[stage].number}" style="top:${STAGE_Y[stage]}px"><header class="ia-zone-header"><span class="ia-zone-number">${STAGE_META[stage].number}</span><button type="button" data-open-stage="${stage}"${access.available ? "" : " disabled"} title="${esc(access.reason || STAGE_META[stage].title)}">${esc(STAGE_META[stage].title)}</button><span class="ia-zone-state">${esc(access.available ? this.stageState(stage) + this.stageRevision(stage) : "Недоступно")}</span></header>${readingControls}${this.technicalStageContext(stage)}${collapsed ? "" : stage === "FOUNDATION" ? this.renderFoundation() : `${this.renderStageDocuments(stage, docs)}${action}`}</section>${transition}`;
    }

    renderDocument(stage, document, index, available, gridColumn = index + 1) {
      const key = this.documentKey(document);
      const revision = this.revisionSelection.get(key);
      const shown = revision == null ? document : document.revisions?.find(item => item.revision === revision) || document;
      const revisionCacheKey = value => `${this.workspaceId}:${key}:${value}`;
      const content = shown === document ? document.content || "" : shown.content ?? this.loadedDocumentRevisions.get(revisionCacheKey(shown.revision)) ?? "";
      const compare = this.compareDocuments.has(key) && (document.revisions || []).length > 1;
      const compareRevision = revisionForComparison(document, shown);
      const compareContent = compareRevision?.content ?? this.loadedDocumentRevisions.get(revisionCacheKey(compareRevision?.revision)) ?? "";
      const loadingCaption=`<span data-ia-loading-sheet>${esc(tr('sheet.waiting','Версия загружается…'))}</span>`;
      const emptyCaption=shown===document?`<span data-ia-empty-sheet>${esc(tr('sheet.empty','Документ появится после работы с AI на этой стадии.'))}</span>`:loadingCaption;
      const comparedVersion=compareRevision?.revision??"—";
      const documentBody = compare ? `<div class="ia-document-compare"><section><b data-ia-revision-label="currentRevision" data-ia-revision="${esc(document.revision)}">${esc(tr('sheet.currentRevision','Текущая · rev '+document.revision,{revision:document.revision}))}</b>${markdown(document.content || "")}</section><section><b data-ia-revision-label="comparedRevision" data-ia-revision="${esc(comparedVersion)}">${esc(tr('sheet.comparedRevision','Сравнение · rev '+comparedVersion,{revision:comparedVersion}))}</b>${compareContent ? markdown(compareContent) : loadingCaption}</section></div>` : (content ? markdown(content) : `<div class="ia-document-empty">${emptyCaption}</div>`);
      const hidden = (this.vm.viewState?.hidden_documents || []).includes(key);
      const options = available.map(item => `<option value="${esc(item.relativePath)}"${item.relativePath === document.relativePath ? " selected" : ""}>${esc(documentTitle(item))}</option>`).join("");
      const revisionTabs = (document.revisions || []).length > 1 ? `<div class="ia-revisions">${document.revisions.map(item => `<button type="button" data-doc-revision="${item.revision}" data-doc-key="${esc(key)}" class="${shown.revision === item.revision ? "active" : ""}"${item.current?' data-ia-current-revision':''}>${item.current ? esc(tr('sheet.current','текущая')) : `v${item.revision}`}</button>`).join("")}<button type="button" data-doc-compare data-doc-key="${esc(key)}" class="${compare ? "active" : ""}">${esc(tr('sheet.compare','Сравнить'))}</button></div>` : "";
      const localToc = this.localToc === key ? this.localTocHtml(document) : "";
      const sheet=document.scope==="source"?['source','Источник · только чтение']:index===1||available.length===1?['primary','Главный лист']:['secondary','Вспомогательный лист'];
      const scopeLabel=esc(tr('sheet.'+sheet[0],sheet[1]));
      const outlineLabel=esc(tr('sheet.outline','Оглавление документа'));
      return `<article class="ia-document${index === 1 || available.length === 1 ? " is-primary" : ""}${hidden ? " is-collapsed" : ""}${compare ? " is-comparing" : ""}" style="grid-column:${gridColumn};grid-row:1" data-doc-key="${esc(key)}" data-doc-stage="${stage}" data-doc-path="${esc(document.relativePath)}" data-scope="${esc(document.scope)}"><div class="ia-document-kicker" data-ia-sheet="${sheet[0]}">${scopeLabel}</div><header class="ia-document-head"><select data-doc-slot="${index}" data-doc-stage="${stage}" aria-label="${esc(tr('sheet.slot','Документ в этой области'))}">${options}</select><button type="button" data-doc-collapse title="${esc(tr('sheet.toggleTitle','Свернуть или развернуть'))}" aria-label="${esc(tr('sheet.toggle','Свернуть или развернуть документ'))}">${hidden ? "+" : "−"}</button></header>${hidden ? "" : `<div class="ia-document-body">${documentBody}</div>${revisionTabs}`}<button class="ia-local-toc" type="button" data-doc-toc title="${outlineLabel}" aria-label="${outlineLabel}">☷</button>${localToc}</article>`;
    }

    documentKey(document) {
      return `${document.scope}:${this.technicalWorkspaceId || "idea"}:${document.relativePath}`;
    }

    documentByKey(key) {
      return (this.vm?.documents || []).find(document => this.documentKey(document) === key) || null;
    }

    async ensureDocumentRevision(key, revision) {
      const document = this.documentByKey(key);
      const selected = document?.revisions?.find(item => Number(item.revision) === Number(revision));
      if (!document || !selected) throw new Error("Версия документа больше недоступна.");
      const cacheKey=`${this.workspaceId}:${key}:${revision}`;
      if (selected.content !== null && selected.content !== undefined) { this.loadedDocumentRevisions.set(cacheKey,selected.content); return selected; }
      if(this.loadedDocumentRevisions.has(cacheKey)){selected.content=this.loadedDocumentRevisions.get(cacheKey);return selected;}
      const loaded = await api.documentRevision({
        workspaceId:this.workspaceId,
        scope:document.scope,
        technicalWorkspaceId:document.scope === "technical" ? this.technicalWorkspaceId : null,
        relativePath:document.relativePath,
        revision:Number(revision)
      });
      Object.assign(selected, loaded, {deferred:false});
      this.loadedDocumentRevisions.set(cacheKey,selected.content);
      return selected;
    }

    globalTocHtml() {
      const stage = this.currentStage();
      return this.selectedStageDocuments(stage).map((document, index) => {
        const items = contentHeadings(document.content);
        const headingItems = items.map(item => `<button type="button" class="ia-global-toc-heading" data-toc-heading data-toc-stage="${stage}" data-toc-path="${esc(document.relativePath)}" data-toc-index="${item.headingIndex}" style="--toc-level:${item.level}">${esc(item.text)}</button>`).join("");
        return `<section class="ia-global-toc-column" data-outline-column="${index}" data-outline-path="${esc(document.relativePath)}"><header><span>${index + 1}</span><strong title="${esc(documentTitle(document))}">${esc(documentTitle(document))}</strong></header><div class="ia-global-toc-column-scroll">${headingItems || "<small>В этом листе пока нет заголовков.</small>"}</div></section>`;
      }).join("");
    }
    quickMenuHtml() {
      const stage = this.currentStage();
      return this.selectedStageDocuments(stage).map(document => `<button type="button" role="menuitem" data-jump-document="${esc(document.relativePath)}">${esc(documentTitle(document))}</button>`).join("");
    }
    localTocHtml(document) {
      return `<div class="ia-local-toc-popover">${headings(document.content).map((item, headingIndex) => `<button type="button" data-heading="${headingIndex}" style="padding-left:${8 + item.level * 9}px">${esc(item.text)}</button>`).join("") || "В документе пока нет заголовков."}</div>`;
    }

    isCompletedStage(stage) {
      if (stage === "FOUNDATION") return this.vm.foundation?.status === "COMPLETED";
      return this.session(stage).last_outcome === "READY_TO_TRANSITION";
    }

    renderStageStrip() {
      const current = this.currentStage();
      const visibleStages = STAGES.filter(stage => stage === current || this.isCompletedStage(stage));
      this.stageStrip.innerHTML = visibleStages.map(stage => { const access = this.stageAccess(stage); return `<button type="button" data-stage="${stage}" class="${stage === current ? "active" : ""}${this.isCompletedStage(stage) ? " complete" : ""}" title="${esc(access.reason || STAGE_META[stage].title)}" aria-current="${stage === current ? "step" : "false"}"${access.available ? "" : " disabled"}>${esc(STAGE_META[stage].title)}</button>`; }).join("");
      this.stageStrip.querySelectorAll("button").forEach(button => button.onclick = () => this.openStage(button.dataset.stage));
    }

    applyDocumentColumns(container, widths) {
      container.style.gridTemplateColumns = this.documentGridTemplate(widths);
    }

    async persistDocumentColumns(stage, widths) {
      const documentColumns = {...(this.vm.viewState.document_column_widths || {}), [this.documentLayoutKey(stage)]: widths.map(width => Math.round(width))};
      this.vm.viewState.document_column_widths = documentColumns;
      await api.updateView({workspaceId:this.workspaceId, patch:{document_column_widths:documentColumns}});
    }

    async resetStageLayout(stage) {
      const documentColumns = {...(this.vm.viewState.document_column_widths || {})};
      const documentRowHeights = {...(this.vm.viewState.document_row_heights || {})};
      delete documentColumns[this.documentLayoutKey(stage)];
      delete documentRowHeights[this.documentLayoutKey(stage)];
      const cameraKey = stageScopeNeedsTechnical(stage) && this.technicalWorkspaceId ? `technical:${this.technicalWorkspaceId}` : "idea";
      const bounds = this.canvasBounds();
      const camera = {
        zoom: INITIAL_WORKBENCH_ZOOM,
        pan_x: bounds.center - this.stageCenter(stage) * INITIAL_WORKBENCH_ZOOM,
        pan_y: 76 - this.stageTop(stage) * INITIAL_WORKBENCH_ZOOM
      };
      const cameras = {...(this.vm.viewState.cameras || {}), [cameraKey]: camera};
      this.camera = {zoom:camera.zoom, panX:camera.pan_x, panY:camera.pan_y};
      this.cameraUserAdjusted = true;
      this.vm.viewState.document_column_widths = documentColumns;
      this.vm.viewState.document_row_heights = documentRowHeights;
      this.vm.viewState.cameras = cameras;
      this.vm.viewState.camera_initialized = true;
      await api.updateView({workspaceId:this.workspaceId, patch:{document_column_widths:documentColumns,document_row_heights:documentRowHeights,camera,cameras,camera_initialized:true}});
      this.render();
      this.notify("Исходный вид этапа восстановлен");
    }

    resizeColumns(stage, kind, index, start, delta) {
      const widths = [...start];
      if (kind === "between") {
        const minimumDelta = 320 - start[index];
        const maximumDelta = start[index + 1] - 320;
        const safeDelta = Math.max(minimumDelta, Math.min(maximumDelta, delta));
        widths[index] = start[index] + safeDelta;
        widths[index + 1] = start[index + 1] - safeDelta;
      } else {
        const target = kind === "start" ? 0 : widths.length - 1;
        const signedDelta = kind === "start" ? -delta : delta;
        widths[target] = Math.max(320, Math.min(1080, start[target] + signedDelta));
      }
      return widths.map(width => Math.round(width));
    }

    beginDocumentResize(handle, event) {
      event.preventDefault();
      event.stopPropagation();
      const stage = handle.dataset.documentResizeStage;
      const container = handle.closest(".ia-docs-resizable");
      if (!container) return;
      const start = this.documentColumns(stage, container.querySelectorAll(".ia-document").length);
      const resize = {pointerId:event.pointerId, stage, kind:handle.dataset.documentResize, index:Number(handle.dataset.documentResizeIndex), start, container, origin:event.clientX, scale:this.camera.zoom};
      handle.classList.add("is-resizing");
      this.root.classList.add("ia-document-resizing");
      const move = moveEvent => {
        if (moveEvent.pointerId !== resize.pointerId) return;
        const widths = this.resizeColumns(resize.stage, resize.kind, resize.index, resize.start, (moveEvent.clientX - resize.origin) / Math.max(.1, resize.scale));
        resize.widths = widths;
        this.applyDocumentColumns(resize.container, widths);
      };
      const release = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", cancel);
        handle.classList.remove("is-resizing");
        this.root.classList.remove("ia-document-resizing");
      };
      const finish = async finishEvent => {
        if (finishEvent.pointerId !== resize.pointerId) return;
        release();
        if (!resize.widths) return;
        try { await this.persistDocumentColumns(resize.stage, resize.widths); }
        catch (error) { this.applyDocumentColumns(resize.container, resize.start); this.notify("Не удалось сохранить ширину листов", true); }
      };
      const cancel = cancelEvent => {
        if (cancelEvent.pointerId !== resize.pointerId) return;
        release();
        this.applyDocumentColumns(resize.container, resize.start);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", cancel);
    }

    beginDocumentHeightResize(handle, event) {
      event.preventDefault();
      event.stopPropagation();
      const stage = handle.dataset.documentHeightResizeStage;
      const container = handle.closest(".ia-docs-resizable");
      if (!container) return;
      const start = this.documentHeight(stage);
      const resize = {pointerId:event.pointerId, stage, start, container, origin:event.clientY, scale:this.camera.zoom, camera:{panX:this.camera.panX,panY:this.camera.panY}};
      this.documentHeightResizeActive = true;
      handle.classList.add("is-resizing");
      this.root.classList.add("ia-document-height-resizing");
      const move = moveEvent => {
        if (moveEvent.pointerId !== resize.pointerId) return;
        moveEvent.preventDefault();
        resize.height = this.applyDocumentHeight(resize.container, resize.start + (moveEvent.clientY - resize.origin) / Math.max(.1, resize.scale));
      };
      const release = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", cancel);
        handle.classList.remove("is-resizing");
        this.root.classList.remove("ia-document-height-resizing");
      };
      const settleCamera = () => requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!this.active) { this.documentHeightResizeActive = false; return; }
        this.layoutStages();
        this.camera.panX = resize.camera.panX;
        this.camera.panY = resize.camera.panY;
        this.applyTransform({constrain:false});
        this.documentHeightResizeActive = false;
        this.scheduleViewSave();
      }));
      const finish = async finishEvent => {
        if (finishEvent.pointerId !== resize.pointerId) return;
        release();
        if (!resize.height) { this.documentHeightResizeActive = false; return; }
        try { await this.persistDocumentHeight(resize.stage, resize.height); }
        catch (error) { this.applyDocumentHeight(resize.container, resize.start); this.notify("Не удалось сохранить высоту листов", true); }
        settleCamera();
      };
      const cancel = cancelEvent => {
        if (cancelEvent.pointerId !== resize.pointerId) return;
        release();
        this.applyDocumentHeight(resize.container, resize.start);
        settleCamera();
      };
      window.addEventListener("pointermove", move, {passive:false});
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", cancel);
    }

    bindDocumentResizers() {
      this.root.querySelectorAll("[data-document-resize]").forEach(handle => handle.addEventListener("keydown", async event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const stage = handle.dataset.documentResizeStage;
        const container = handle.closest(".ia-docs-resizable");
        if (!container) return;
        const start = this.documentColumns(stage, container.querySelectorAll(".ia-document").length);
        const amount = (event.shiftKey ? 48 : 16) * (event.key === "ArrowRight" ? 1 : -1);
        const widths = this.resizeColumns(stage, handle.dataset.documentResize, Number(handle.dataset.documentResizeIndex), start, amount);
        this.applyDocumentColumns(container, widths);
        try { await this.persistDocumentColumns(stage, widths); } catch (error) { this.applyDocumentColumns(container, start); this.notify("Не удалось сохранить ширину листов", true); }
      }));
      this.root.querySelectorAll("[data-document-height-resize]").forEach(handle => handle.addEventListener("keydown", async event => {
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const stage = handle.dataset.documentHeightResizeStage;
        const container = handle.closest(".ia-docs-resizable");
        if (!container) return;
        const start = this.documentHeight(stage);
        const amount = (event.shiftKey ? 64 : 24) * (event.key === "ArrowDown" ? 1 : -1);
        const height = this.applyDocumentHeight(container, start + amount);
        try { await this.persistDocumentHeight(stage, height); } catch (error) { this.applyDocumentHeight(container, start); this.notify("Не удалось сохранить высоту листов", true); }
      }));
    }

    foundationDraftKey(workspaceId=this.workspaceId) {return `${activeProjectPath}\0${workspaceId}`;}

    scheduleFoundationSave(value) {
      this.foundationDraft=value;
      this.detachedFoundationDrafts.set(this.foundationDraftKey(),value);
      clearTimeout(this.foundationSaveTimer);
      this.foundationSaveTimer=setTimeout(()=>this.flushFoundationDraft().catch(error=>this.notify(error?.message||"Не удалось сохранить текст основания",true)),450);
    }

    async flushFoundationDraft() {
      clearTimeout(this.foundationSaveTimer);
      this.foundationSaveTimer=null;
      if(this.foundationDraft==null||!this.vm?.foundation||this.vm.foundation.status!=="EDITABLE")return;
      const value=this.foundationDraft,workspaceId=this.workspaceId,view=this.vm,key=this.foundationDraftKey();
      this.detachedFoundationDrafts.set(key,value);
      this.foundationDraft=null;
      try {
        const result=await api.updateFoundation({workspaceId,expectedFoundationRevision:view.foundation.revision,intentText:value,compact:true});
        view.foundation=result.foundation;
        if(this.detachedFoundationDrafts.get(key)===value)this.detachedFoundationDrafts.delete(key);
      } catch (error) {
        if(this.workspaceId===workspaceId&&this.vm===view&&this.foundationDraft==null)this.foundationDraft=value;
        throw error;
      }
    }

    async chooseFoundationMaterials() {
      await this.flushFoundationDraft();
      const result=await api.chooseFoundationMaterials({workspaceId:this.workspaceId,expectedFoundationRevision:this.vm.foundation.revision});
      if(result?.viewModel){this.vm=result.viewModel;this.render();}
    }

    async addFoundationPaths(paths) {
      if(!paths?.length)return;
      await this.flushFoundationDraft();
      const result=await api.addFoundationMaterials({workspaceId:this.workspaceId,expectedFoundationRevision:this.vm.foundation.revision,paths});
      this.vm=result.viewModel;this.render();
    }

    async launchFoundation(button) {
      if(this.busy)return;
      const requestId=`foundation-${crypto.randomUUID()}`;
      this.busy=true;button.disabled=true;button.textContent="Запускаю Фазу 1…";
      this.root.querySelectorAll("[data-foundation-intent],[data-foundation-implementation],[data-foundation-choose],[data-foundation-remove]").forEach(control=>control.disabled=true);
      try{
        await this.flushFoundationDraft();
        this.foundationLaunchRequestId=requestId;
        this.foundationLaunchStopRequested=false;
        this.render();
        const result=await api.launchFoundation({workspaceId:this.workspaceId,expectedFoundationRevision:this.vm.foundation.revision,requestId});
        this.vm=result.ideaArchitect?.viewModel||await api.view({workspaceId:this.workspaceId});
        this.foundationDraft=null;
        if(result.cancelled){this.notify("Запуск остановлен. Основание сохранено — выберите модель и запустите снова.");return;}
        this.vm.viewState={...this.vm.viewState,expanded_stage:"IDEA",global_toc_open:false};
        await api.updateView({workspaceId:this.workspaceId,patch:{expanded_stage:"IDEA",global_toc_open:false}});
        await this.refreshLibrary({render:false});
        this.notify("Основание зафиксировано · Фаза 1 начата");
      }catch(error){this.notify(error?.message||"Не удалось начать разработку идеи",true);this.vm=await api.view({workspaceId:this.workspaceId}).catch(()=>this.vm);}
      finally{this.busy=false;this.foundationLaunchRequestId=null;this.foundationLaunchStopRequested=false;if(this.vm){this.render();this.jumpToStage(this.currentStage(),{smooth:false});}}
    }

    async stopFoundationLaunch(button) {
      if(!this.foundationLaunchRequestId||this.foundationLaunchStopRequested)return;
      this.foundationLaunchStopRequested=true;
      button.disabled=true;
      button.textContent="Останавливаю…";
      try{
        const result=await api.stopFoundationLaunch({workspaceId:this.workspaceId,requestId:this.foundationLaunchRequestId});
        if(result.committed)this.notify("Фаза 1 уже зафиксирована — остановка пришла после завершения.");
        else if(result.stopped)this.notify("AI-ход остановлен, очищаю незавершённый запуск…");
        else{this.foundationLaunchStopRequested=false;button.disabled=false;button.textContent="Остановить запуск";}
      }catch(error){this.foundationLaunchStopRequested=false;button.disabled=false;button.textContent="Остановить запуск";this.notify(error?.message||"Не удалось остановить запуск",true);}
    }

    bindFoundation() {
      const textarea=this.root.querySelector("[data-foundation-intent]");
      if(textarea)textarea.oninput=event=>this.scheduleFoundationSave(event.target.value);
      if(textarea&&window.VoiceRecorder){
        const shell=document.createElement("div");
        shell.className="ia-foundation-intent-shell";
        textarea.before(shell);
        shell.append(textarea);
        const actions=document.createElement("div");
        actions.className="ia-foundation-voice-actions";
        actions.setAttribute("aria-label","Голосовой ввод");
        actions.innerHTML='<button class="voice-record" type="button" data-foundation-voice-record title="Записать голос" aria-label="Записать голос" aria-pressed="false">🎙</button><button class="voice-cancel" type="button" data-foundation-voice-cancel title="Отменить запись" aria-label="Отменить запись" hidden>×</button><button class="voice-retry" type="button" data-foundation-voice-retry title="Повторить распознавание сохранённой записи" aria-label="Повторить распознавание сохранённой записи" hidden>↻</button>';
        const status=document.createElement("span");
        status.className="ia-foundation-voice-status";
        status.dataset.foundationVoiceStatus="";
        status.setAttribute("role","status");
        status.setAttribute("aria-live","polite");
        status.hidden=true;
        shell.append(actions);
        shell.after(status);
        this.foundationVoiceController=window.VoiceRecorder.attach({
          button:actions.querySelector("[data-foundation-voice-record]"),
          cancelButton:actions.querySelector("[data-foundation-voice-cancel]"),
          retryButton:actions.querySelector("[data-foundation-voice-retry]"),
          input:textarea,
          status
        });
      }
      const toggle=this.root.querySelector("[data-foundation-implementation]");
      if(toggle)toggle.onchange=async event=>{toggle.disabled=true;try{await this.flushFoundationDraft();const result=await api.updateFoundation({workspaceId:this.workspaceId,expectedFoundationRevision:this.vm.foundation.revision,includeImplementation:event.target.checked,compact:true});this.vm.foundation=result.foundation;this.render();}catch(error){this.notify(error?.message||"Не удалось сохранить настройку реализации",true);this.render();}};
      this.root.querySelector("[data-foundation-choose]")?.addEventListener("click",()=>this.chooseFoundationMaterials().catch(error=>this.notify(error?.message||"Не удалось добавить материалы",true)));
      this.root.querySelectorAll("[data-foundation-remove]").forEach(button=>button.onclick=async()=>{button.disabled=true;try{await this.flushFoundationDraft();const result=await api.removeFoundationMaterial({workspaceId:this.workspaceId,materialId:button.dataset.foundationRemove,expectedFoundationRevision:this.vm.foundation.revision});this.vm=result.viewModel;this.render();}catch(error){this.notify(error?.message||"Не удалось убрать материал",true);button.disabled=false;}});
      const drop=this.root.querySelector("[data-foundation-drop]");
      if(drop){drop.ondragover=event=>{event.preventDefault();drop.classList.add("dragging");};drop.ondragleave=()=>drop.classList.remove("dragging");drop.ondrop=event=>{event.preventDefault();drop.classList.remove("dragging");const paths=[...(event.dataTransfer?.files||[])].map(file=>window.desktopAPI.getFilePath(file)).filter(Boolean);this.addFoundationPaths(paths).catch(error=>this.notify(error?.message||"Не удалось добавить материалы",true));};}
      const launch=this.root.querySelector("[data-foundation-launch]");
      if(launch)launch.onclick=()=>this.launchFoundation(launch);
      const stop=this.root.querySelector("[data-foundation-stop]");
      if(stop)stop.onclick=()=>this.stopFoundationLaunch(stop);
      this.root.querySelectorAll("[data-foundation-image]").forEach(async card=>{const preview=card.querySelector(".ia-foundation-preview");try{const value=await api.foundationThumbnail({workspaceId:this.workspaceId,materialId:card.dataset.foundationMaterial});if(value?.available&&card.isConnected){const image=document.createElement("img");image.alt="";image.loading="lazy";image.src=value.data_url;preview.replaceChildren(image);}}catch(_){}});
    }

    bindRendered() {
      this.root.querySelectorAll(".ia-stage-zone:not(.is-collapsed)").forEach(zone => {
        const reset = document.createElement("button");
        reset.type = "button";
        reset.className = "ia-layout-reset";
        reset.dataset.resetLayout = zone.dataset.stage;
        reset.title = "Вернуть исходный вид: размеры листов и 100%";
        reset.setAttribute("aria-label", "Вернуть исходный вид этапа");
        reset.textContent = "↺";
        reset.onclick = () => this.resetStageLayout(reset.dataset.resetLayout).catch(error => this.notify(error?.message || "Не удалось восстановить исходный вид", true));
        zone.append(reset);
      });
      this.root.querySelector(".ia-back")?.addEventListener("click", () => this.close());
      this.root.querySelector(".ia-autonomy")?.addEventListener("change", async event => { this.vm = await api.updateSettings({workspaceId: this.workspaceId, technicalWorkspaceId: stageScopeNeedsTechnical(this.currentStage()) ? this.technicalWorkspaceId : null, patch: {autonomy_mode: event.target.value}}); this.render(); });
      this.root.querySelector(".ia-technical-select")?.addEventListener("change", async event => { if (!event.target.value) return; this.technicalWorkspaceId = event.target.value; this.vm = await api.selectTechnical({workspaceId: this.workspaceId, technicalWorkspaceId: this.technicalWorkspaceId}); await this.openStage("TECHNICAL"); });
      this.root.querySelector(".ia-new-tech")?.addEventListener("click", event => this.runTransition("TECHNICAL", event.currentTarget));
      this.root.querySelector(".ia-archive-workspace")?.addEventListener("click", async () => { await api.archive({workspaceId:this.workspaceId,archived:true}); this.notify("Идея перемещена в архив"); await this.close(); });
      this.root.querySelectorAll("[data-ia-technical-context]").forEach(select => select.onchange = async event => { this.technicalWorkspaceId = event.target.value; this.vm = await api.selectTechnical({workspaceId:this.workspaceId,technicalWorkspaceId:this.technicalWorkspaceId}); const current=this.currentStage();const target = this.stageAccess(current).available ? current : "TECHNICAL"; await this.openStage(target); });
      const sourceButton = this.root.querySelector(".ia-source-diverged");
      if (sourceButton) sourceButton.onclick = async () => { sourceButton.disabled = true; try { this.vm = await api.syncSubject({workspaceId: this.workspaceId}); this.render(); } catch (error) { this.notify(error?.message || "Не удалось обновить источник", true); } };
      this.root.querySelectorAll("[data-open-stage]").forEach(button => button.onclick = () => this.openStage(button.dataset.openStage));
      this.root.querySelectorAll("[data-document-reading]").forEach(button => button.onclick = event => { event.stopPropagation(); this.adjustDocumentReading(button.dataset.documentReading).catch(error => this.notify(error?.message || "Не удалось сохранить настройки текста", true)); });
      this.bindDocumentFind();
      this.root.querySelectorAll("[data-phase-transition]").forEach(button => button.onclick = event => { event.stopPropagation(); this.runTransition(button.dataset.phaseTransition, button); });
      this.root.querySelectorAll("[data-phase-stop]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.stopPhaseOperation(button).catch(error=>this.notify(error?.message||"Не удалось остановить операцию",true));});
      this.root.querySelectorAll("[data-phase-cancel]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.cancelPhaseOperation(button).catch(error=>this.notify(error?.message||"Не удалось отменить операцию",true));});
      this.root.querySelectorAll("[data-implementation-chat]").forEach(button => button.onclick = event => { event.stopPropagation(); this.openImplementationChat(button.dataset.implementationStage || "TECHNICAL", button); });
      this.root.querySelectorAll("[data-ordinary-chat]").forEach(button=>button.onclick=event=>{event.stopPropagation();this.openOrdinaryChat(button.dataset.ordinaryStage||"TECHNICAL",button,button.dataset.ordinaryPlanWorkspace||null);});
      this.bindPlanActions();
      this.root.querySelectorAll("[data-check-stage]").forEach(button => button.onclick = () => this.checkStage(button.dataset.checkStage, button));
      const outlineButton = this.root.querySelector(".ia-global-toc>button");
      if (outlineButton) outlineButton.onclick = async () => { const open = !this.vm.viewState.global_toc_open; this.quickOpen = false; this.localToc = null; this.vm.viewState = {...this.vm.viewState, global_toc_open: open}; await api.updateView({workspaceId: this.workspaceId, patch: {global_toc_open: open}}); this.render(); };
      this.root.querySelector(".ia-action-trigger")?.addEventListener("click", event => {
        if(window.CanvasContextMenus){const r=event.currentTarget.getBoundingClientRect();window.CanvasContextMenus.open("idea-architect",{stage:this.currentStage()},{target:event.currentTarget,clientX:r.left,clientY:r.bottom});return;}
        const nextOpen=!this.actionMenuOpen;this.exchangePanelOpen=false;this.actionMenuPoint=null;this.actionMenuDirection="left";this.actionMenuOpen=nextOpen;this.actionMenuSection=null;this.actionMenuConfirm=null;this.render();
      });
      this.root.querySelectorAll("[data-action-root]").forEach(button => button.onclick = event => {
        event.stopPropagation();
        const section = button.dataset.actionRoot;
        const exchange = section === "export" || section === "import";
        const closing = this.actionMenuSection === section && (!exchange || this.exchangePanelOpen);
        this.actionMenuSection = closing ? null : section;
        this.actionMenuConfirm = null;
        this.exchangePanelOpen = exchange && !closing;
        if (exchange && !closing) this.exchangeTab = section;
        this.render();
        if(exchange&&!closing)void this.refreshExchange().then(()=>{if(this.active&&this.exchangePanelOpen)this.render();}).catch(error=>this.notify(error?.message||"Не удалось загрузить состояние обмена",true));
      });
      this.root.querySelectorAll("[data-action-open-stage]").forEach(button => button.onclick = async event => { event.stopPropagation(); if (button.disabled) return; const stage = button.dataset.actionOpenStage; this.closeActionMenuState(); await this.openStage(stage); });
      this.root.querySelectorAll("[data-control-action]").forEach(button => button.onclick = event => { event.stopPropagation(); if (button.dataset.controlConfirm === "true") { this.actionMenuConfirm = this.actionMenuConfirm === button.dataset.controlAction ? null : button.dataset.controlAction; this.render(); return; } this.runControlMenuAction(button.dataset.controlAction).catch(error => this.notify(error?.message || "Не удалось выполнить действие", true)); });
      this.root.querySelectorAll("[data-control-run]").forEach(button => button.onclick = event => { event.stopPropagation(); this.runControlMenuAction(button.dataset.controlRun).catch(error => this.notify(error?.message || "Не удалось выполнить действие", true)); });
      this.root.querySelectorAll("[data-control-cancel]").forEach(button => button.onclick = event => { event.stopPropagation(); this.actionMenuConfirm = null; this.render(); });
      this.root.querySelectorAll("[data-action-nav-document]").forEach(button => button.onclick = async event => { event.stopPropagation(); const stage = button.dataset.actionNavStage; const path = button.dataset.actionNavDocument; this.closeActionMenuState(); if (this.currentStage() !== stage) await this.openStage(stage); else this.render(); this.jumpToDocument(path); });
      this.root.querySelectorAll("[data-jump-stage]").forEach(button => button.onclick = event => { event.stopPropagation(); const stage = button.dataset.jumpStage; this.quickOpen = false; this.localToc = null; if (this.vm.viewState.global_toc_open) { this.vm.viewState.global_toc_open = false; api.updateView({workspaceId: this.workspaceId, patch: {global_toc_open: false}}).catch(()=>{}); } this.render(); this.jumpToStage(stage); } );
      this.root.querySelectorAll("[data-jump-document]").forEach(button => button.onclick = event => { event.stopPropagation(); this.jumpToDocument(button.dataset.jumpDocument); });
      this.root.querySelectorAll("[data-toc-heading]").forEach(button => button.onclick = event => { event.stopPropagation(); this.jumpToTocHeading(button.dataset.tocStage, button.dataset.tocPath, Number(button.dataset.tocIndex)); });
      this.root.querySelectorAll("[data-doc-collapse]").forEach(button => button.onclick = () => this.toggleDocument(button.closest(".ia-document").dataset.docKey));
      this.root.querySelectorAll("[data-doc-toc]").forEach(button => button.onclick = async event => { event.stopPropagation(); const key = button.closest(".ia-document").dataset.docKey; this.localToc = this.localToc === key ? null : key; this.quickOpen = false; if (this.vm.viewState.global_toc_open) { this.vm.viewState.global_toc_open = false; await api.updateView({workspaceId: this.workspaceId, patch: {global_toc_open: false}}); } this.render(); });
      this.root.querySelectorAll("[data-heading]").forEach(button => button.onclick = event => { event.stopPropagation(); const article = button.closest(".ia-document"), target = article?.querySelectorAll(".ia-document-body h1,.ia-document-body h2,.ia-document-body h3")[Number(button.dataset.heading)]; this.focusCanvasElement(target, {horizontalTarget: article}); });
      this.root.querySelectorAll("[data-doc-slot]").forEach(select => select.onchange = () => this.swapDocument(select.dataset.docStage, Number(select.dataset.docSlot), select.value));
      this.root.querySelectorAll("[data-doc-revision]").forEach(button => button.onclick = async () => {
        const key=button.dataset.docKey,revision=Number(button.dataset.docRevision);
        button.disabled=true;
        try { await this.ensureDocumentRevision(key,revision); this.revisionSelection.set(key,revision); this.render(); }
        catch(error){button.disabled=false;this.notify(error?.message||"Не удалось загрузить версию документа",true);}
      });
      this.root.querySelectorAll("[data-doc-compare]").forEach(button => button.onclick = async () => {
        const key=button.dataset.docKey;
        if(this.compareDocuments.has(key)){this.compareDocuments.delete(key);this.render();return;}
        const document=this.documentByKey(key),selectedRevision=this.revisionSelection.get(key),shown=selectedRevision==null?document:document?.revisions?.find(item=>Number(item.revision)===Number(selectedRevision))||document;
        const comparison=revisionForComparison(document,shown);
        button.disabled=true;
        try { if(comparison)await this.ensureDocumentRevision(key,comparison.revision);this.compareDocuments.add(key);this.render(); }
        catch(error){button.disabled=false;this.notify(error?.message||"Не удалось загрузить сравнение",true);}
      });
      this.bindDocumentResizers();
      this.bindFoundation();
      this.root.querySelectorAll("[data-exchange-open]").forEach(button=>button.addEventListener("click",()=>{this.exchangeTab=button.dataset.exchangeOpen==="import"?"import":"export";this.exchangePanelOpen=true;this.render();}));
      this.root.querySelector("[data-exchange-close]")?.addEventListener("click",()=>{this.exchangePanelOpen=false;if (["export","import"].includes(this.actionMenuSection)) this.actionMenuSection=null;this.render();});
      this.bindExchange();
    }

    contextMenuItems(context) {
      const {command,section}=window.CanvasContextMenuProviders;
      const navigate=async(stage,path,invocation)=>{await this.flushFoundationDraft();if(!invocation.current())return;if(this.currentStage()!==stage)await this.openStage(stage);if(invocation.current()&&path)this.jumpToDocument(path);};
      const documents=()=>STAGES.filter(stage=>this.stageAccess(stage).available&&!this.stageAccess(stage).requires_technical_workspace).map(stage=>section("IA-01:"+stage,STAGE_META[stage].title,"groups",[
        command("IA-01:open:"+stage,exchangeText("menu018", "Открыть этап"),"view",invocation=>navigate(stage,null,invocation),{current:stage===this.currentStage()}),
        ...this.selectedStageDocuments(stage).map(doc=>command("IA-02:"+stage+":"+doc.relativePath,documentTitle(doc),"document",invocation=>navigate(stage,doc.relativePath,invocation),{current:stage===context.stage&&doc.relativePath===context.path}))
      ]));
      const controls=()=>this.controlMenuActions().map(action=>{
        const run=()=>this.runControlMenuAction(action.id);
        const entry=command("IA-04:"+action.id,action.label,action.kind==="check"?"check":action.kind==="plan"?"outline":"groups",run,{disabled:this.busy,reason:action.detail});
        if(action.confirm||action.completed&&action.kind!=="implementation"){delete entry.run;entry.children=[{caption:exchangeText("menu019", "Повторить действие?")},command("IA-04:confirm:"+action.id,exchangeText("menu020", "Да, выполнить"),"check",run),command("ia:cancel-confirm",exchangeText("menu021", "Нет"),"close",()=>{})];}
        return entry;
      });
      const result=[];
      if(context.selectionText)result.push(command("ia:copy",exchangeText("menu022", "Копировать текст"),"copy",()=>navigator.clipboard.writeText(context.selectionText)),{separator:true});
      if(context.article){const headings=[...context.article.querySelectorAll('.ia-document-body h1,.ia-document-body h2,.ia-document-body h3')];if(headings.length)result.push(section("IA-03",exchangeText("menu023", "Оглавление документа"),"outline",headings.map((h,i)=>command("IA-03:"+i,h.textContent.trim()||exchangeText("menu024", "Заголовок"),"document",()=>this.jumpToTocHeading(context.stage,context.path,i)))));}
      result.push(section("ia:stages",exchangeText("menu025", "Этапы"),"check",controls),section("ia:documents",exchangeText("menu026", "Документы этапа"),"document",documents),{separator:true},
        {id:"IA-05",label:exchangeText("menu027", "Экспорт…"),icon:"export",form:ctx=>this.mountExchangeSurface(ctx,"export")},
        {id:"IA-06",label:exchangeText("menu028", "Импорт…"),icon:"import",form:ctx=>this.mountExchangeSurface(ctx,"import")});
      return result;
    }

    mountExchangeSurface(ctx,tab) {
      const binding={...window.desktopAPI.workspace.binding()},workspaceId=this.workspaceId,capsuleId=this.vm?.metadata?.subject?.id;
      const ownerCurrent=()=>{const now=window.desktopAPI.workspace.binding();return this.active&&this.workspaceId===workspaceId&&this.vm?.metadata?.subject?.id===capsuleId&&now?.projectId===binding.projectId&&now?.contextEpoch===binding.contextEpoch&&now?.accountGeneration===binding.accountGeneration;};
      const ownerKey=JSON.stringify([binding.projectId,binding.contextEpoch,binding.accountGeneration,workspaceId,capsuleId]);
      if(this.cmExchangeOwnerKey!==ownerKey){this.exchangeBusyLanes=new Set();this.exchangeLaneTokens=new Map();this.cmExchangeOwnerKey=ownerKey;}
      const origin={ctx,tab,binding,workspaceId,capsuleId,ownerCurrent,signature:null,disposed:false,loading:true};
      // contextBridge freezes exposed methods; wrap a configurable local copy.
      origin.api=new Proxy({...exchangeApi},{get:(target,name)=>typeof target[name]==="function"?async(...args)=>{
        if(!ownerCurrent())throw Error(exchangeText("exchange144", "Идея уже переключена."));
        const call=()=>target[name](...args),nativeDialog=['selectImportArchive','addSnapshotFiles','saveExportCopy'].includes(name);
        const result=await (nativeDialog&&ctx.current()?ctx.duringDialog(call):call());
        if(!ownerCurrent())throw Error(exchangeText("exchange145", "Идея уже переключена."));return result;
      }:target[name]});
      this.cmExchange=origin;this.exchangeTab=tab;
      if(this.exchangeState?.capsule_id!==capsuleId)this.exchangeState={capsule_id:capsuleId,disabled_reason:exchangeText("exchange146", "Загружаю состояние…"),operations:{}};
      const header=document.createElement('header');header.className='vsc-cm-form-head';const title=document.createElement('strong');title.textContent=tab==='export'?exchangeText("exchange147", "Экспорт проекта"):exchangeText("exchange148", "Импорт проекта");
      const close=document.createElement('button');close.type='button';close.className='vsc-cm-row vsc-cm-close';close.setAttribute('aria-label',exchangeText("exchange149", "Закрыть"));close.append(window.CanvasContextMenuIcons.create('close'));close.onclick=ctx.close;
      header.append(title,close);origin.body=document.createElement('div');ctx.container.append(header,origin.body);this.paintExchangeSurface();
      const refresh=async()=>{try{const value=await origin.api.getState({capsuleId});if(this.cmExchange!==origin||!ctx.current())return;this.exchangeState=value;origin.loading=false;this.paintExchangeSurface();const op=this.activeExchangeOperation(tab);if(op&&!['SUCCEEDED','FAILED','CANCELLED','AWAITING_CONFIRMATION'].includes(op.status))this.startExchangePolling(capsuleId);}catch(error){if(ctx.current()){origin.loading=false;this.exchangeState={capsule_id:capsuleId,disabled_reason:error.message,operations:{}};this.paintExchangeSurface();ctx.relayout();}}};
      void refresh();
      return ()=>{origin.disposed=true;if(this.cmExchange===origin){this.cmExchange=null;this.stopExchangePolling();}};
    }

    paintExchangeSurface() {
      const origin=this.cmExchange;if(!origin?.ctx.current()||!origin.ownerCurrent())return;
      const previous=this.exchangePanelOpen;this.exchangePanelOpen=true;this.exchangeTab=origin.tab;
      let html;try{html=this.renderExchange(false);}finally{this.exchangePanelOpen=previous;}
      const template=document.createElement('template');template.innerHTML=html;
      const body=template.content.querySelector('.ia-exchange-drawer-body');if(!body)return;
      const config=body.querySelector('.ia-exchange-config');let currentConfig=origin.body.querySelector(':scope>.ia-exchange-config');
      if(config){
        if(!currentConfig){currentConfig=config;origin.body.prepend(config);}else for(const incoming of config.querySelectorAll('select')){const attribute=[...incoming.attributes].find(a=>a.name.startsWith('data-exchange-'));const current=currentConfig.querySelector('['+attribute.name+']');if(current){current.disabled=incoming.disabled;if(current.value!==incoming.value)current.value=incoming.value;}}
        if(config.parentNode===body)config.remove();
      }
      const live=body.querySelector('[data-exchange-live]');live?.remove();body.querySelector('.ia-exchange-history.empty')?.remove();
      const operation=this.activeExchangeOperation(origin.tab),view=this.exchangeStatusPresentation(operation);
      const foreignSnapshot=origin.tab==='export'&&operation?.kind==='SNAPSHOT'&&operation.input?.capsule_id&&String(operation.input.capsule_id)!==String(origin.capsuleId);
      if(origin.loading)view.title=exchangeText("exchange150", "Загружаю состояние…");
      else if(foreignSnapshot)view.title=exchangeText("exchange151", "Снимок другой капсулы");
      const panel=body.querySelector('.ia-exchange-panel');
      if(panel&&origin.tab==='export'&&view.tone==='idle'){panel.querySelector(':scope>b')?.remove();panel.querySelector(':scope>p')?.remove();}
      let content=origin.body.querySelector(':scope>.vsc-cm-exchange-content');if(!content){content=document.createElement('div');content.className='vsc-cm-exchange-content';origin.body.append(content);}
      const signature=body.innerHTML;
      if(origin.signature!==signature){
        const focus=document.activeElement,attribute=content.contains(focus)?[...focus.attributes].find(a=>a.name.startsWith('data-exchange-')):null;
        content.innerHTML=signature;origin.signature=signature;
        // Generated pictograms replace the old file-list glyphs too.
        for(const button of content.querySelectorAll('[data-exchange-snapshot-exclude]'))button.replaceChildren(window.CanvasContextMenuIcons.create('close'));
        for(const button of content.querySelectorAll('[data-exchange-snapshot-restore]'))button.replaceChildren(window.CanvasContextMenuIcons.create('back'));
        for(const node of content.querySelectorAll('.ia-export-file-icon'))node.replaceChildren(window.CanvasContextMenuIcons.create('document'));
        for(const node of content.querySelectorAll('.ia-export-file-group>header>span[aria-hidden]'))node.replaceChildren(window.CanvasContextMenuIcons.create('catalog'));
        for(const button of content.querySelectorAll('[data-exchange-snapshot-add]')){const type=button.dataset.exchangeSnapshotAdd;button.replaceChildren(window.CanvasContextMenuIcons.create('add'),document.createTextNode(type==='folder'?exchangeText("exchange152", " Папка"):exchangeText("exchange153", " Файлы")));}
        const footer=content.querySelector('.ia-exchange-panel-actions')||content.querySelector('.ia-exchange-panel>div:last-child');
        if(footer){footer.classList.add('vsc-cm-footer');const status=document.createElement('span');status.className='vsc-cm-status';status.dataset.cmExchangeStatus='';footer.prepend(status);}
        this.bindExchange(origin.body);
        if(attribute){const restored=content.querySelector('['+attribute.name+'="'+CSS.escape(attribute.value)+'"]');restored?.focus({preventScroll:true});}
      }
      const status=content.querySelector('[data-cm-exchange-status]');if(status&&status.textContent!==view.title)status.textContent=view.title;
      origin.body.inert=origin.loading;
      if(foreignSnapshot)for(const control of content.querySelectorAll('[data-exchange-finalize],[data-exchange-snapshot-exclude],[data-exchange-snapshot-restore],[data-exchange-snapshot-add],[data-exchange-cancel]'))control.disabled=true;
      origin.ctx.relayout();
    }

    closeActionMenuState() {
      this.exchangePanelOpen = false;
      this.actionMenuOpen = false;
      this.actionMenuSection = null;
      this.actionMenuConfirm = null;
      this.actionMenuPoint = null;
      this.actionMenuDirection = "left";
    }

    async runControlMenuAction(actionId) {
      const action = this.controlMenuActions().find(item => item.id === actionId);
      if (!action || this.busy) return;
      const workspaceId=this.workspaceId,binding={...window.desktopAPI.workspace.binding()};
      this.closeActionMenuState();
      if (this.currentStage() !== action.stage || this.vm.viewState?.expanded_stage !== action.stage) await this.openStage(action.stage);
      else this.render();
      const now=window.desktopAPI.workspace.binding();if(!this.active||this.workspaceId!==workspaceId||now.projectId!==binding.projectId||now.contextEpoch!==binding.contextEpoch||now.accountGeneration!==binding.accountGeneration||!this.controlMenuActions().some(item=>item.id===actionId))return;
      if (action.kind === "check") {
        const button = this.root.querySelector(`[data-check-stage="${action.stage}"]`);
        if (!button) throw new Error("Проверка этого этапа сейчас недоступна.");
        await this.checkStage(action.stage, button);
        return;
      }
      if (action.kind === "transition") {
        const button = this.root.querySelector(`[data-phase-transition="${action.target}"]`);
        if (!button) throw new Error("Переход этого этапа сейчас недоступен.");
        await this.runTransition(action.target, button);
        return;
      }
      if (action.kind === "implementation") {
        const button = this.root.querySelector(`[data-implementation-stage="${action.stage}"][data-implementation-chat="new"]`);
        if (!button) throw new Error("Переход к реализации сейчас недоступен.");
        await this.openImplementationChat(action.stage, button);
        return;
      }
      if(action.kind==="plan"){const button=this.root.querySelector(`[data-create-plan="${action.profile}"]`)||document.createElement("button");await this.createPlan(action.profile,button);return;}
      if(action.kind==="plan-implementation"){const fresh=this.root.querySelector(`[data-plan-workspace="${action.planWorkspaceId}"][data-plan-implementation="new"]`);await this.openImplementationChat("PLAN",fresh,action.planWorkspaceId);}
    }

    async openStage(stage) {
      const access = this.stageAccess(stage);
      if (!access.available) return this.notify(access.reason || "Эта стадия пока недоступна", true);
      if (access.requires_technical_workspace) return this.notify("Начните техническую проработку кнопкой под проверенной идеей", true);
      if (stageScopeNeedsTechnical(stage) && !this.technicalWorkspaceId) return this.notify("Сначала создайте техническую проработку", true);
      const workspaceId=this.workspaceId,technicalWorkspaceId=this.technicalWorkspaceId;
      const navigationEpoch=++this.navigationEpoch;
      const current=()=>this.active&&navigationEpoch===this.navigationEpoch&&workspaceId===this.workspaceId;
      try {
        const loaded=await api.readScreen({workspaceId,stage,technicalWorkspaceId,epoch:navigationEpoch});
        if(!current())return;
        this.vm=loaded;
        this.vm.viewState.expanded_stage=loaded.viewedStage;
        this.vm.viewState.global_toc_open=false;
        this.render();this.jumpToStage(loaded.viewedStage,{smooth:false});
        window.dispatchEvent(new Event("vsc-idea-architect-route-changed"));
        this.persistSessionRoute();
        void api.openScreenChat({workspaceId,stage:loaded.viewedStage,technicalWorkspaceId,epoch:navigationEpoch}).catch(error=>{if(current())this.notify(error?.message||"Чат временно недоступен",true);});
        void api.updateView({workspaceId,patch:{expanded_stage:loaded.viewedStage,global_toc_open:false}}).catch(error=>{if(current())this.notify(error?.message||"Не удалось сохранить вид стадии",true);});
        await window.saveCurrentWorkspaceUiSession?.();
      } catch(error) {
        if(current()){void api.cancelScreen?.(navigationEpoch).catch(()=>{});this.notify(error?.message||"Не удалось открыть стадию",true);}
      }
    }

    async closeGlobalToc() {
      if (!this.vm?.viewState?.global_toc_open) return;
      this.vm.viewState = {...this.vm.viewState, global_toc_open: false};
      await api.updateView({workspaceId: this.workspaceId, patch: {global_toc_open: false}});
      this.render();
    }

    jumpToDocument(relativePath) {
      this.quickOpen = false;
      this.render();
      const document = [...this.root.querySelectorAll(".ia-document")].find(item => item.dataset.docStage === this.currentStage() && item.dataset.docPath === relativePath);
      if (!document) return;
      this.focusCanvasElement(document);
    }

    focusCanvasElement(target, {horizontalTarget = target} = {}) {
      if (!target || !horizontalTarget) return;
      const rootRect = this.root.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const horizontalRect = horizontalTarget.getBoundingClientRect();
      const bounds = this.canvasBounds();
      const documentBody = target.closest?.(".ia-document-body");
      if (documentBody) {
        this.camera.panX += rootRect.left + bounds.center - (horizontalRect.left + horizontalRect.width / 2);
        this.applyTransform();
        const bodyRect = documentBody.getBoundingClientRect();
        const nextTargetRect = target.getBoundingClientRect();
        documentBody.scrollTop += (nextTargetRect.top - bodyRect.top) / Math.max(.1, this.camera.zoom) - documentBody.clientHeight * .18;
        const key = documentBody.closest(".ia-document")?.dataset.docKey;
        if (key) this.documentScrollPositions.set(key, documentBody.scrollTop);
        this.scheduleViewSave();
        return;
      }
      const outlineCenter = Number.parseFloat(getComputedStyle(this.root).getPropertyValue("--ia-outline-center")) || rootRect.height / 2;
      this.camera.panX += rootRect.left + bounds.center - (horizontalRect.left + horizontalRect.width / 2);
      this.camera.panY += rootRect.top + outlineCenter - (targetRect.top + targetRect.height / 2);
      this.applyTransform();
      this.scheduleViewSave();
    }

    async jumpToTocHeading(stage, relativePath, headingIndex) {
      this.quickOpen = false;
      this.localToc = null;
      const document = [...this.root.querySelectorAll(".ia-document")].find(item => item.dataset.docStage === stage && item.dataset.docPath === relativePath);
      const target = document?.querySelectorAll(".ia-document-body h1,.ia-document-body h2,.ia-document-body h3")[headingIndex];
      if (target) {
        await this.closeGlobalToc();
        const renderedDocument = [...this.root.querySelectorAll(".ia-document")].find(item => item.dataset.docStage === stage && item.dataset.docPath === relativePath);
        const renderedTarget = renderedDocument?.querySelectorAll(".ia-document-body h1,.ia-document-body h2,.ia-document-body h3")[headingIndex];
        this.focusCanvasElement(renderedTarget, {horizontalTarget: renderedDocument});
        return;
      }
      this.vm.viewState = {...this.vm.viewState, global_toc_open: false, expanded_stage: stage};
      await api.updateView({workspaceId: this.workspaceId, patch: {global_toc_open: false, expanded_stage: stage}});
      this.render();
      this.jumpToStage(stage);
      requestAnimationFrame(() => {
        const renderedDocument = [...this.root.querySelectorAll(".ia-document")].find(item => item.dataset.docStage === stage && item.dataset.docPath === relativePath);
        const heading = renderedDocument?.querySelectorAll(".ia-document-body h1,.ia-document-body h2,.ia-document-body h3")[headingIndex];
        this.focusCanvasElement(heading, {horizontalTarget: renderedDocument});
      });
    }

    async runTransition(targetStage, button) {
      if (this.busy) return;
      const technical = targetStage === "TECHNICAL";
      if(!technical)return;
      const workspaceId=this.workspaceId,navigationEpoch=this.navigationEpoch;
      const busyToken=Symbol("phase-operation");this.phaseBusyToken=busyToken;
      this.busy = true; button.disabled = true; button.textContent = "Подготавливаю техническую основу…";
      let revealTimer=null;
      try {
        const operationAction=button.dataset.operationAction||"create",operationId=button.dataset.operationId||null;
        const operation = operationAction==="restart"
            ? api.restartPhaseOperation({workspaceId,operationId})
            : api.createTechnical({workspaceId,technicalWorkspaceId:button.dataset.technicalWorkspace||null,expectedIdeaRevision:this.vm.metadata.idea_revision});
        revealTimer=setTimeout(()=>{if(!this.active||this.workspaceId!==workspaceId||this.navigationEpoch!==navigationEpoch)return;void api.view({workspaceId,technicalWorkspaceId:this.technicalWorkspaceId}).then(vm=>{if(this.active&&this.workspaceId===workspaceId&&this.navigationEpoch===navigationEpoch){this.vm=vm;if(this.phaseBusyToken===busyToken){this.phaseBusyToken=null;this.busy=false;}this.render();}}).catch(()=>{});},180);
        const result = await operation;
        if(!this.active||this.workspaceId!==workspaceId||this.navigationEpoch!==navigationEpoch)return result;
        this.technicalWorkspaceId = result.technical_workspace_id;
        this.vm = await api.view({workspaceId,technicalWorkspaceId:this.technicalWorkspaceId});
        this.vm.viewState = {...this.vm.viewState, expanded_stage:targetStage, global_toc_open:false};
        await api.updateView({workspaceId,patch:{expanded_stage:targetStage,global_toc_open:false}});
        this.notify(result?.startup_error ? `Документы подготовлены, но стартовый ответ не получен: ${result.startup_error}` : "Техническая основа подготовлена", Boolean(result?.startup_error));
        await this.refreshLibrary({render:false});
        this.render();
        this.jumpToStage(targetStage,{smooth:false});
        window.dispatchEvent(new Event("vsc-idea-architect-route-changed"));
      } catch (error) { if(this.active&&this.workspaceId===workspaceId&&this.navigationEpoch===navigationEpoch){this.notify(error?.message || "Не удалось выполнить переход", true);this.vm=await api.view({workspaceId,technicalWorkspaceId:this.technicalWorkspaceId}).catch(()=>this.vm);this.render();} }
      finally { clearTimeout(revealTimer);this.operationProgress = null;if(this.phaseBusyToken===busyToken){this.phaseBusyToken=null;this.busy=false;if(this.active&&this.workspaceId===workspaceId&&this.navigationEpoch===navigationEpoch&&this.vm){this.render();window.dispatchEvent(new Event("vsc-idea-architect-route-changed"));}} }
    }

    async stopPhaseOperation(button){
      const workspaceId=this.workspaceId,operationId=button.dataset.operationId||this.vm?.pendingPhaseOperation?.operationId;
      if(!workspaceId||!operationId)return;
      button.disabled=true;button.textContent="Останавливаю…";
      const result=await api.stopPhaseOperation({workspaceId,operationId});
      if(!result?.stopped)throw new Error("Активный ход этой операции уже завершился. Обновляю состояние.");
      clearTimeout(this.phaseOperationRefreshTimer);
      const refreshAfterStop=async()=>{
        if(!this.active||this.workspaceId!==workspaceId)return;
        await this.refresh().catch(()=>{});
        if(this.vm?.pendingPhaseOperation?.status==="RUNNING"){
          clearTimeout(this.phaseOperationRefreshTimer);
          this.phaseOperationRefreshTimer=setTimeout(refreshAfterStop,750);
        }
      };
      this.phaseOperationRefreshTimer=setTimeout(refreshAfterStop,250);
    }

    async cancelPhaseOperation(button){
      const workspaceId=this.workspaceId,operationId=button.dataset.operationId||this.vm?.pendingPhaseOperation?.operationId;
      if(!workspaceId||!operationId)return;
      button.disabled=true;button.textContent="Отменяю…";
      const result=await api.cancelPhaseOperation({workspaceId,operationId});
      if(this.active&&this.workspaceId===workspaceId){this.vm=result.viewModel||await api.view({workspaceId,technicalWorkspaceId:this.technicalWorkspaceId});this.render();}
    }

    async checkStage(stage, button) {
      if (this.busy) return;
      const workspaceId=this.workspaceId,technicalWorkspaceId=this.technicalWorkspaceId,navigationEpoch=this.navigationEpoch;
      const busyToken=Symbol("stage-check");this.phaseBusyToken=busyToken;
      this.busy = true; button.disabled = true; button.textContent = "Модель проверяет…";
      let revealTimer=null;
      try {
        const operation=api.checkStage({workspaceId,stage,technicalWorkspaceId,expectedRevision:this.currentRevision(stage)});
        revealTimer=setTimeout(()=>{if(!this.active||this.workspaceId!==workspaceId||this.navigationEpoch!==navigationEpoch)return;void api.view({workspaceId,technicalWorkspaceId}).then(vm=>{if(this.active&&this.workspaceId===workspaceId&&this.navigationEpoch===navigationEpoch){this.vm=vm;if(this.phaseBusyToken===busyToken){this.phaseBusyToken=null;this.busy=false;}this.render();}}).catch(()=>{});},180);
        const result = await operation;
        if(!this.active||this.workspaceId!==workspaceId||this.navigationEpoch!==navigationEpoch)return result;
        if (result.phase === "error") throw new Error(result.error?.userMessage || "Проверка этапа завершилась ошибкой.");
        this.vm = result.ideaArchitect?.viewModel || await api.view({workspaceId,technicalWorkspaceId});
        const outcome = result.ideaArchitect?.result?.outcome;
        const failed = outcome === "NEEDS_WORK";
        const successMessage = stage === "TECHNICAL" ? "Технический документ готов" : "Этап проверен";
        this.notify(result.ideaArchitect?.result?.message || (failed ? "Этапу нужна доработка" : successMessage), failed);
        await this.refreshLibrary({render:false});
        this.render();
      } catch (error) { if(this.active&&this.workspaceId===workspaceId&&this.navigationEpoch===navigationEpoch){this.notify(error?.message || "Не удалось проверить этап", true);this.vm=await api.view({workspaceId,technicalWorkspaceId}).catch(()=>this.vm);this.render();} }
      finally { clearTimeout(revealTimer);if(this.phaseBusyToken===busyToken){this.phaseBusyToken=null;this.busy=false;if(this.active&&this.workspaceId===workspaceId&&this.navigationEpoch===navigationEpoch&&this.vm)this.render();} }
    }

    async runPlanRequest(payload,button,continuing=false){
      if(this.busy)return;
      const workspaceId=this.workspaceId,technicalWorkspaceId=this.technicalWorkspaceId,navigationEpoch=this.navigationEpoch,projectPath=activeProjectPath;
      const token=Symbol("plan-request");this.phaseBusyToken=token;this.busy=true;
      const current=()=>this.active&&this.workspaceId===workspaceId&&this.technicalWorkspaceId===technicalWorkspaceId&&this.navigationEpoch===navigationEpoch&&activeProjectPath===projectPath;
      if(button){button.disabled=true;button.textContent=continuing?"Продолжаю с сохранённой операции…":payload.profile==="detailed"?"Готовлю подробный план…":"Готовлю обычный план…";}
      try{
        const result=await (continuing?api.continuePlan:api.createPlan)({workspaceId,technicalWorkspaceId,...payload});
        if(!current())return;
        this.planProgressEpoch=(this.planProgressEpoch||0)+1;this.vm=result.viewModel;this.notify(payload.profile==="detailed"?"Подробный план принят":"Обычный план принят");
        await this.refreshLibrary({render:false});if(current())this.render();
      }catch(error){
        if(!current())return;
        this.notify(error?.message||(continuing?"Не удалось продолжить план":"Не удалось подготовить план"),true);
        const refreshed=await api.view({workspaceId,technicalWorkspaceId}).catch(()=>null);
        if(current()){this.planProgressEpoch=(this.planProgressEpoch||0)+1;if(refreshed)this.vm=refreshed;this.render();}
      }finally{
        if(this.phaseBusyToken===token){this.phaseBusyToken=null;this.busy=false;if(current()&&this.vm)this.render();}
      }
    }

    async createPlan(profile,button){return this.runPlanRequest({profile},button);}
    async continuePlan(planWorkspaceId,profile,button){return this.runPlanRequest({planWorkspaceId,profile},button,true);}

    async openOrdinaryChat(stage,button,planWorkspaceId=null){
      if(this.busy)return;
      this.busy=true;
      this.root.querySelectorAll("button").forEach(item=>item.disabled=true);
      if(button)button.textContent="Открываю обычный чат…";
      try{
        const result=await api.openOrdinaryChat({workspaceId:this.workspaceId,stage,technicalWorkspaceId:["TECHNICAL","PLAN"].includes(stage)?this.technicalWorkspaceId:null,planWorkspaceId});
        if(!result?.chatState?.implementationContext?.packageId)throw new Error("Не удалось привязать документы к новому чату");
        this.busy=false;
        await this.close({skipDraftFlush:true});
        document.getElementById("ideaMapView")?.focus();
        await window.saveCurrentWorkspaceUiSession?.();
        await api.close();
      }catch(error){
        this.busy=false;
        this.notify(error?.message||"Не удалось открыть обычный чат",true);
        if(this.vm)this.render();
      }
    }

    async openImplementationChat(stage, button, planWorkspaceId = null) {
      if (this.busy) return;
      this.busy = true;
      this.root.querySelectorAll("button").forEach(item => item.disabled = true);
      button.textContent = "Передаю во внедрение…";
      try {
        const result=await api.openImplementationChat({workspaceId:this.workspaceId,stage,technicalWorkspaceId:["TECHNICAL","PLAN"].includes(stage)?this.technicalWorkspaceId:null,planWorkspaceId});
        if (!result?.projectWorkspace?.projectId || !result?.projectWorkspace?.taskId) throw new Error("Не удалось открыть проектное внедрение");
        this.busy = false;
        await this.close({skipBackend:true});
      } catch (error) {
        this.busy = false;
        this.notify(error?.message || "Не удалось подготовить внедрение", true);
        if (this.vm) this.render();
      }
    }

    async swapDocument(stage, slot, relativePath) {
      const state = {...(this.vm.viewState.stage_documents || {})};
      const selected = this.selectedStageDocuments(stage).map(item => item.relativePath);
      selected[slot] = relativePath; state[stage] = [...new Set(selected)];
      this.vm.viewState.stage_documents = state;
      await api.updateView({workspaceId: this.workspaceId, patch: {stage_documents: state}}); this.render();
    }
    async toggleDocument(key) {
      const hidden = new Set(this.vm.viewState.hidden_documents || []); hidden.has(key) ? hidden.delete(key) : hidden.add(key);
      this.vm.viewState.hidden_documents = [...hidden]; await api.updateView({workspaceId: this.workspaceId, patch: {hidden_documents: [...hidden]}}); this.render();
    }

    layoutStages() {
      const plane = this.root.querySelector(".ia-plane");
      if (!plane) return;
      const expanded = plane.querySelector(".ia-stage-zone:not(.is-collapsed)");
      const expandedCenter = expanded ? expanded.offsetLeft + expanded.offsetWidth / 2 : 1210;
      const exchange = plane.querySelector(".ia-exchange-zone");
      let top = STAGE_Y.IDEA;
      for (const stage of STAGES) {
        const zone = plane.querySelector(`[data-stage="${stage}"]`);
        if (!zone) continue;
        zone.style.left = zone.classList.contains("is-collapsed")
          ? `${Math.round(expandedCenter - zone.offsetWidth / 2)}px`
          : stage === "FOUNDATION" && exchange
            ? `${Math.round(exchange.offsetWidth + 92)}px`
            : "100px";
        zone.style.top = `${Math.round(top)}px`;
        const transition = plane.querySelector(`[data-transition-for="${stage}"]`);
        if (transition) {
          transition.style.left = `${Math.round(zone.offsetLeft + zone.offsetWidth / 2)}px`;
          transition.style.top = `${Math.round(top + zone.offsetHeight + 22)}px`;
        }
        top += zone.offsetHeight + (transition ? 136 : 24);
      }
      if (exchange) {
        const foundation = plane.querySelector('[data-stage="FOUNDATION"]');
        exchange.style.left = foundation ? `${Math.max(40,foundation.offsetLeft - exchange.offsetWidth - 52)}px` : "40px";
        exchange.style.top = foundation ? `${foundation.offsetTop}px` : `${STAGE_Y.IDEA}px`;
      }
      const widest = [...plane.querySelectorAll(".ia-stage-zone")].reduce((value, zone) => Math.max(value, zone.offsetLeft + zone.offsetWidth + 100), 2600);
      plane.style.width = `${Math.ceil(widest)}px`;
      plane.style.minHeight = `${Math.max(4100, Math.ceil(top + 150))}px`;
    }

    observeExpandedStageLayout() {
      this.stageLayoutObserver.disconnect();
      if (this.stageLayoutFrame !== null) cancelAnimationFrame(this.stageLayoutFrame);
      this.stageLayoutFrame = null;
      const zone = this.root.querySelector(".ia-stage-zone:not(.is-collapsed)");
      this.observedStageZone = zone;
      this.observedStageHeight = zone ? Math.round(zone.offsetHeight) : null;
      if (zone) this.stageLayoutObserver.observe(zone);
    }

    stageTop(stage) {
      const zone = this.root.querySelector(`[data-stage="${stage}"]`);
      return zone ? zone.offsetTop : STAGE_Y[stage];
    }

    stageCenter(stage) {
      const zone = this.root.querySelector(`[data-stage="${stage}"]`);
      return zone ? zone.offsetLeft + zone.offsetWidth / 2 : 1210;
    }

    focusStageCamera(stage, {fit = false} = {}) {
      const bounds = this.canvasBounds();
      this.camera.zoom = INITIAL_WORKBENCH_ZOOM;
      const zone = this.root.querySelector(`[data-stage="${stage}"]`);
      if (fit && zone?.offsetWidth) this.camera.zoom = Math.max(.1, Math.min(INITIAL_WORKBENCH_ZOOM, (bounds.width - 32) / zone.offsetWidth));
      this.camera.panX = bounds.center - this.stageCenter(stage) * this.camera.zoom;
      this.camera.panY = 76 - this.stageTop(stage) * this.camera.zoom;
      this.applyTransform();
    }

    focusExchange() {
      const zone=this.root.querySelector(".ia-exchange-zone");
      if(!zone)return;
      const bounds=this.canvasBounds();
      this.camera.panX=bounds.center-(zone.offsetLeft+zone.offsetWidth/2)*this.camera.zoom;
      this.camera.panY=76-zone.offsetTop*this.camera.zoom;
      this.applyTransform();
      this.scheduleViewSave();
    }

    jumpToStage(stage, {smooth = true} = {}) {
      const bounds = this.canvasBounds();
      this.camera.panY = 76 - this.stageTop(stage) * this.camera.zoom;
      this.camera.panX = bounds.center - this.stageCenter(stage) * this.camera.zoom;
      this.applyTransform(); this.scheduleViewSave();
      if (smooth) this.root.querySelector(`[data-stage="${stage}"]`)?.animate([{opacity:.55},{opacity:1}], {duration:360});
    }

    canvasBounds() {
      const styles = getComputedStyle(this.root);
      const left = Number.parseFloat(styles.getPropertyValue("--ia-chrome-left")) || 0;
      const right = Number.parseFloat(styles.getPropertyValue("--ia-chrome-right")) || 0;
      const width = Math.max(320, this.root.clientWidth - left - right);
      return {left, right, width, center:left + width / 2};
    }

    cameraViewport() {
      const styles = getComputedStyle(this.root);
      const rootWidth = this.root.clientWidth;
      const rootHeight = this.root.clientHeight;
      const left = Number.parseFloat(styles.getPropertyValue("--ia-chrome-left")) || 0;
      const right = Number.parseFloat(styles.getPropertyValue("--ia-chrome-right")) || 0;
      const top = Number.parseFloat(styles.getPropertyValue("--ia-outline-top")) || 10;
      const outlineHeight = Number.parseFloat(styles.getPropertyValue("--ia-outline-height"));
      const bottom = Math.max(top + 120, Math.min(rootHeight - 10, top + (Number.isFinite(outlineHeight) ? outlineHeight : rootHeight - top - 10)));
      return {left, right:Math.max(left + 120, rootWidth - right), top, bottom};
    }

    cameraStageZone() {
      return this.root.querySelector(".ia-stage-zone:not(.is-collapsed)") || this.root.querySelector(`[data-stage="${this.currentStage()}"]`);
    }

    cameraOverscan(viewport) {
      const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
      return {
        x: clamp((viewport.right - viewport.left) * CAMERA_OVERSCAN.horizontal.ratio, CAMERA_OVERSCAN.horizontal.min, CAMERA_OVERSCAN.horizontal.max),
        y: clamp((viewport.bottom - viewport.top) * CAMERA_OVERSCAN.vertical.ratio, CAMERA_OVERSCAN.vertical.min, CAMERA_OVERSCAN.vertical.max)
      };
    }

    cameraVerticalBounds() {
      const elements = this.root.querySelectorAll(".ia-plane > .ia-exchange-zone, .ia-plane > .ia-stage-zone, .ia-plane > [data-transition-for]");
      if (!elements.length) return null;
      let top = Infinity;
      let bottom = -Infinity;
      elements.forEach(element => {
        top = Math.min(top, element.offsetTop);
        bottom = Math.max(bottom, element.offsetTop + element.offsetHeight);
      });
      return Number.isFinite(top) && Number.isFinite(bottom) ? {top, bottom} : null;
    }

    constrainCamera() {
      const zone = this.cameraStageZone();
      if (!zone || !this.root.clientWidth || !this.root.clientHeight) return false;
      const action = this.root.querySelector(`[data-transition-for="${zone.dataset.stage}"]`);
      const worldLeft = action ? Math.min(zone.offsetLeft, action.offsetLeft) : zone.offsetLeft;
      const verticalBounds = this.cameraVerticalBounds();
      const worldTop = verticalBounds?.top ?? (action ? Math.min(zone.offsetTop, action.offsetTop) : zone.offsetTop);
      const worldRight = action ? Math.max(zone.offsetLeft + zone.offsetWidth, action.offsetLeft + action.offsetWidth) : zone.offsetLeft + zone.offsetWidth;
      const worldBottom = verticalBounds?.bottom ?? (action ? Math.max(zone.offsetTop + zone.offsetHeight, action.offsetTop + action.offsetHeight) : zone.offsetTop + zone.offsetHeight);
      const viewport = this.cameraViewport();
      const overscan = this.cameraOverscan(viewport);
      const zoom = Math.max(.1, Number(this.camera.zoom) || INITIAL_WORKBENCH_ZOOM);
      const range = (start, end, viewportStart, viewportEnd, gutter) => {
        const min = viewportStart + gutter - end * zoom;
        const max = viewportEnd - gutter - start * zoom;
        return min <= max ? {min, max} : {min:(min + max) / 2, max:(min + max) / 2};
      };
      const x = range(worldLeft, worldRight, viewport.left, viewport.right, overscan.x);
      const y = range(worldTop, worldBottom, viewport.top, viewport.bottom, overscan.y);
      const nextX = Math.max(x.min, Math.min(x.max, this.camera.panX));
      const nextY = Math.max(y.min, Math.min(y.max, this.camera.panY));
      const changed = Math.abs(nextX - this.camera.panX) > .01 || Math.abs(nextY - this.camera.panY) > .01;
      this.camera.panX = nextX;
      this.camera.panY = nextY;
      return changed;
    }

    reconcileCameraAfterLayout() {
      if (this.documentHeightResizeActive) return false;
      if (!this.constrainCamera()) return false;
      this.applyTransform({constrain:false});
      this.scheduleViewSave();
      return true;
    }

    positionChrome() {
      const rootRect = this.root.getBoundingClientRect();
      if (!rootRect.width || !rootRect.height) return;
      const leftSidebar = document.getElementById("leftSidebar")?.getBoundingClientRect();
      const rightSidebar = document.getElementById("inspector")?.getBoundingClientRect();
      const left = leftSidebar ? Math.max(12, Math.min(rootRect.width - 12, leftSidebar.right - rootRect.left + 10)) : 12;
      const right = rightSidebar ? Math.max(12, Math.min(rootRect.width - 12, rootRect.right - rightSidebar.left + 10)) : 12;
      this.root.style.setProperty("--ia-chrome-left", `${left}px`);
      this.root.style.setProperty("--ia-chrome-right", `${right}px`);
      this.root.style.setProperty("--ia-chrome-center", `${left + Math.max(0, rootRect.width - left - right) / 2}px`);
      const workspaceBody = document.getElementById("workspaceBody");
      const chatPanel = document.getElementById("codexChatPanel");
      const freeTop = 10;
      const chatRect = chatPanel?.getBoundingClientRect();
      const bottomChatOpen = Boolean(workspaceBody?.contains(chatPanel) && !workspaceBody.classList.contains("codex-collapsed") && chatRect?.width && chatRect?.height);
      const bottomBoundary = bottomChatOpen
        ? chatRect.top - rootRect.top - 10
        : rootRect.height - 10;
      const chatTop = Math.max(freeTop + 120, Math.min(rootRect.height - 10, bottomBoundary));
      const freeHeight = Math.max(120, chatTop - freeTop);
      const outlineWidth = Math.max(240, Math.min(326, Math.round(rightSidebar?.width || 286)));
      this.root.style.setProperty("--ia-outline-top", `${freeTop}px`);
      this.root.style.setProperty("--ia-outline-height", `${freeHeight}px`);
      this.root.style.setProperty("--ia-outline-center", `${freeTop + freeHeight / 2}px`);
      this.root.style.setProperty("--ia-outline-width", `${outlineWidth}px`);
      this.root.style.setProperty("--ia-quick-top", `${Math.max(freeTop, Math.min(chatTop - 32, freeTop + freeHeight / 2 + 98))}px`);
      const clearance = Math.max(10, rootRect.height - chatTop + (bottomChatOpen ? 14 : 4));
      this.root.style.setProperty("--ia-chat-clearance", `${clearance}px`);
      this.positionActionSurfaces();
    }

    positionActionSurfaces() {
      const drawer = this.root.querySelector(".ia-exchange-drawer");
      const menu = this.root.querySelector(".ia-action-menu");
      if (!drawer || !menu || !this.actionMenuOpen || !this.exchangePanelOpen) return;
      const rootRect = this.root.getBoundingClientRect();
      const anchorRect = menu.getBoundingClientRect();
      if (!rootRect.width || !rootRect.height || !anchorRect.width || !anchorRect.height) return;
      const style = getComputedStyle(this.root);
      const chromeLeft = Number.parseFloat(style.getPropertyValue("--ia-chrome-left")) || 12;
      const chromeRight = Number.parseFloat(style.getPropertyValue("--ia-chrome-right")) || 12;
      const chatClearance = Number.parseFloat(style.getPropertyValue("--ia-chat-clearance")) || 18;
      const leftBound = Math.max(8, chromeLeft + 8);
      const rightBound = Math.max(leftBound + 280, rootRect.width - chromeRight - 8);
      const topBound = 10;
      const bottomBound = Math.max(topBound + 180, rootRect.height - chatClearance - 8);
      const anchor = {left:anchorRect.left-rootRect.left, right:anchorRect.right-rootRect.left, top:anchorRect.top-rootRect.top, bottom:anchorRect.bottom-rootRect.top};
      const gap = 4;
      const leftSpace = Math.max(0, anchor.left - leftBound - gap);
      const rightSpace = Math.max(0, rightBound - anchor.right - gap);
      const availableWidth = Math.max(280, rightBound - leftBound);
      const opensRight = this.actionMenuPoint && this.actionMenuDirection === "right";
      const sideSpace = opensRight ? rightSpace : leftSpace;
      const stacked = sideSpace < 300;
      const width = Math.min(420, stacked ? availableWidth : sideSpace);
      const x = stacked ? leftBound : opensRight ? anchor.right + gap : anchor.left - gap - width;
      drawer.style.width = `${Math.round(width)}px`;
      const drawerRect = drawer.getBoundingClientRect();
      const surfaceBottomBound = !stacked && !this.actionMenuPoint ? Math.max(bottomBound, anchor.bottom) : bottomBound;
      const availableHeight = Math.max(180, surfaceBottomBound - topBound);
      const height = Math.min(drawerRect.height || availableHeight, availableHeight);
      let y;
      if (stacked) {
        const below = anchor.bottom + gap;
        y = below + height <= surfaceBottomBound ? below : Math.max(topBound, anchor.top - gap - height);
      } else if (this.actionMenuPoint) y = Math.max(topBound, Math.min(surfaceBottomBound - height, anchor.top));
      else y = Math.max(topBound, anchor.bottom - height);
      drawer.classList.toggle("is-action-stacked", stacked);
      drawer.style.left = `${Math.round(x)}px`;
      drawer.style.right = "auto";
      drawer.style.top = `${Math.round(y)}px`;
      drawer.style.bottom = "auto";
      drawer.style.maxHeight = `${Math.round(Math.max(180, surfaceBottomBound - y))}px`;
      if (!stacked) {
        const positioned = drawer.getBoundingClientRect();
        const correction = opensRight ? anchorRect.right + gap - positioned.left : anchorRect.left - gap - positioned.right;
        if (Math.abs(correction) > .5) drawer.style.left = `${Math.round(x + correction)}px`;
      }
    }

    scrollDocumentBody(body, event) {
      const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? body.clientHeight : 1;
      const scale = Math.max(.1, this.camera.zoom);
      const x = (Number(event.deltaX) || 0) * unit / scale;
      const y = (Number(event.deltaY) || 0) * unit / scale;
      const horizontal = event.target.closest?.(".ia-document-code,.ia-document-table-wrap");
      if ((x || event.shiftKey) && horizontal?.scrollWidth > horizontal.clientWidth) horizontal.scrollLeft += x || y;
      else if (!event.shiftKey) body.scrollTop += y;
      const key = body.closest(".ia-document")?.dataset.docKey;
      if (key) this.documentScrollPositions.set(key, body.scrollTop);
    }

    bindCamera() {
      this.root.addEventListener("wheel", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){if(event.ctrlKey)event.preventDefault();return;}
        if (!this.active) return;
        if (event.ctrlKey) {
          if (event.target.closest(".ia-global-toc,.ia-quick-menu")) return;
          event.preventDefault();
          this.stopWheelPan({persist:false});
          this.stopWheelStep({persist:false});
          this.zoomBy(event.deltaY > 0 ? -1 : 1, {x:event.clientX, y:event.clientY});
          return;
        }
        const documentBody = event.target.closest?.(".ia-document-body");
        if (documentBody) {
          event.preventDefault();
          this.stopWheelPan({persist:false});
          this.stopWheelStep({persist:false});
          this.activateDocumentFindArticle(documentBody.closest(".ia-document"));
          this.scrollDocumentBody(documentBody, event);
          return;
        }
        if (event.target.closest("button,select,.ia-global-toc,.ia-quick-menu")) return;
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? this.root.clientHeight * .82 : 1;
        if (WHEEL_NAVIGATION_MODE === "stepped") this.queueWheelStep(event.deltaY * unit);
        else this.queueWheelPan(event.deltaY * unit);
      }, {passive:false});
      this.root.addEventListener("pointerdown", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){return;}
        const heightResizeHandle = event.target.closest?.("[data-document-height-resize]");
        if (this.active && heightResizeHandle && event.button === 0) { this.beginDocumentHeightResize(heightResizeHandle, event); return; }
        const resizeHandle = event.target.closest?.("[data-document-resize]");
        if (this.active && resizeHandle && event.button === 0) { this.beginDocumentResize(resizeHandle, event); return; }
        if (!this.active || event.button !== 1) return;
        this.stopWheelPan({persist:false});
        this.stopWheelStep({persist:false});
        event.preventDefault(); this.cameraUserAdjusted = true; this.drag = {x:event.clientX,y:event.clientY,panX:this.camera.panX,panY:this.camera.panY,id:event.pointerId}; this.root.classList.add("ia-camera-panning"); this.root.setPointerCapture(event.pointerId);
      });
      this.root.addEventListener("pointermove", event => { if (!this.drag || event.pointerId !== this.drag.id) return; this.camera.panX = this.drag.panX + event.clientX - this.drag.x; this.camera.panY = this.drag.panY + event.clientY - this.drag.y; this.applyTransform({moving:true}); });
      ["pointerup","pointercancel"].forEach(type => this.root.addEventListener(type, event => { if (this.drag?.id === event.pointerId) { this.drag = null; this.root.classList.remove("ia-camera-panning"); if (this.root.hasPointerCapture(event.pointerId)) this.root.releasePointerCapture(event.pointerId); this.scheduleViewSave(); } }));
    }
    queueWheelPan(delta) {
      const normalized = Math.max(-240, Math.min(240, Number(delta) || 0));
      if (!normalized) return;
      this.cameraUserAdjusted = true;
      this.wheelVelocityY = Math.max(-WHEEL_PAN.maxVelocity, Math.min(WHEEL_PAN.maxVelocity, this.wheelVelocityY - normalized * WHEEL_PAN.impulse));
      if (this.wheelAnimationFrame != null) return;
      this.wheelLastFrameAt = performance.now();
      this.wheelAnimationFrame = requestAnimationFrame(timestamp => this.advanceWheelPan(timestamp));
    }
    advanceWheelPan(timestamp) {
      if (!this.active) return this.stopWheelPan({persist:false});
      const frames = Math.max(.5, Math.min(2, (timestamp - this.wheelLastFrameAt) / (1000 / 60)));
      this.wheelLastFrameAt = timestamp;
      this.camera.panY += this.wheelVelocityY * frames;
      this.wheelVelocityY *= Math.pow(WHEEL_PAN.damping, frames);
      if (this.applyTransform({moving:true})) this.wheelVelocityY = 0;
      if (Math.abs(this.wheelVelocityY) <= WHEEL_PAN.stopVelocity) return this.stopWheelPan();
      this.wheelAnimationFrame = requestAnimationFrame(nextTimestamp => this.advanceWheelPan(nextTimestamp));
    }
    stopWheelPan({persist = true} = {}) {
      if (this.wheelAnimationFrame != null) cancelAnimationFrame(this.wheelAnimationFrame);
      this.wheelAnimationFrame = null;
      this.wheelVelocityY = 0;
      this.wheelLastFrameAt = 0;
      if (persist && this.active) this.scheduleViewSave();
    }
    queueWheelStep(delta) {
      const direction = Math.sign(Number(delta) || 0);
      if (!direction) return;
      const now = performance.now();
      const continuesBurst = direction === this.wheelStepDirection && now - this.wheelStepLastInputAt <= WHEEL_STEP.burstWindow;
      this.wheelStepBurst = continuesBurst ? Math.min(this.wheelStepBurst + 1, WHEEL_STEP.distances.length) : 1;
      this.wheelStepDirection = direction;
      this.wheelStepLastInputAt = now;
      const distance = WHEEL_STEP.distances[this.wheelStepBurst - 1];
      this.wheelStepMultiplier = distance / WHEEL_STEP.distances[0];
      // A fresh gesture (including a reverse direction) starts from the
      // visible position. A continuing gesture adds to the existing goal.
      if (this.wheelStepTargetY == null || !continuesBurst) this.wheelStepTargetY = this.camera.panY;
      this.wheelStepTargetY -= direction * distance;
      this.cameraUserAdjusted = true;
      if (this.wheelStepAnimationFrame != null) return;
      this.wheelStepLastFrameAt = now;
      this.wheelStepAnimationFrame = requestAnimationFrame(timestamp => this.advanceWheelStep(timestamp));
    }
    advanceWheelStep(timestamp) {
      if (!this.active || this.wheelStepTargetY == null) return this.stopWheelStep({persist:false});
      const frames = Math.max(.5, Math.min(2, (timestamp - this.wheelStepLastFrameAt) / (1000 / 60)));
      this.wheelStepLastFrameAt = timestamp;
      const remaining = this.wheelStepTargetY - this.camera.panY;
      const follow = 1 - Math.pow(1 - WHEEL_STEP.followFactor, frames);
      this.camera.panY += remaining * follow;
      if (this.applyTransform({moving:true})) this.wheelStepTargetY = this.camera.panY;
      if (Math.abs(this.wheelStepTargetY - this.camera.panY) <= WHEEL_STEP.settleDistance) {
        this.camera.panY = this.wheelStepTargetY;
        this.applyTransform({moving:true});
        this.wheelStepAnimationFrame = null;
        this.scheduleViewSave();
        return;
      }
      this.wheelStepAnimationFrame = requestAnimationFrame(nextTimestamp => this.advanceWheelStep(nextTimestamp));
    }
    stopWheelStep({persist = true} = {}) {
      if (this.wheelStepAnimationFrame != null) cancelAnimationFrame(this.wheelStepAnimationFrame);
      this.wheelStepAnimationFrame = null;
      this.wheelStepTargetY = null;
      this.wheelStepBurst = 0;
      this.wheelStepDirection = 0;
      this.wheelStepLastInputAt = 0;
      this.wheelStepMultiplier = 1;
      this.wheelStepLastFrameAt = 0;
      if (persist && this.active) this.scheduleViewSave();
    }
    zoomBy(direction, anchor = null) {
      const delta = Math.sign(Number(direction));
      if (!delta) return;
      const current = this.camera.zoom;
      const next = delta > 0 ? ZOOM_STEPS.find(value => value > current + .001) : [...ZOOM_STEPS].reverse().find(value => value < current - .001);
      if (next == null) return;
      const rect = this.root.getBoundingClientRect();
      const x = anchor ? anchor.x - rect.left : rect.width / 2;
      const y = anchor ? anchor.y - rect.top : rect.height / 2;
      const worldX = (x - this.camera.panX) / current, worldY = (y - this.camera.panY) / current;
      this.cameraUserAdjusted = true;
      this.camera.panX = x - worldX * next;
      this.camera.panY = y - worldY * next;
      this.camera.zoom = next;
      this.applyTransform({moving:true});
      this.scheduleViewSave();
    }
    focusCurrentStage() {
      const stage=this.currentStage();
      if(!this.active||!stage||!STAGE_META[stage]||!this.root?.isConnected)return false;
      this.cameraUserAdjusted=true;this.focusStageCamera(stage,{fit:true});this.scheduleViewSave();return true;
    }
    applyTransform({moving = false, constrain = true} = {}) {
      const constrained = constrain && this.constrainCamera();
      const plane = this.root.querySelector(".ia-plane");
      if (plane) {
        if (moving) {
          plane.style.willChange = "transform";
          clearTimeout(this.rasterTimer);
          this.rasterTimer = setTimeout(() => {
            if (!this.active || this.drag) return;
            plane.style.willChange = "auto";
            requestAnimationFrame(() => {});
          }, 140);
        }
        plane.style.transform = `translate(${this.camera.panX}px,${this.camera.panY}px) scale(${this.camera.zoom})`;
      }
      const zoomLabel = document.getElementById("zoomLabel");
      if (zoomLabel) zoomLabel.textContent = `${Math.round(this.camera.zoom * 100)}%`;
      return constrained;
    }
    scheduleViewSave() { clearTimeout(this.saveViewTimer); this.saveViewTimer = setTimeout(() => { if (!this.active) return; const camera = {zoom:this.camera.zoom,pan_x:this.camera.panX,pan_y:this.camera.panY}; const stage=this.currentStage();const key = stageScopeNeedsTechnical(stage) && this.technicalWorkspaceId ? `technical:${this.technicalWorkspaceId}` : "idea"; const cameras = {...(this.vm?.viewState?.cameras || {}), [key]: camera}; if (this.vm?.viewState) { this.vm.viewState.cameras = cameras; this.vm.viewState.camera_initialized = true; } api.updateView({workspaceId:this.workspaceId,patch:{camera,cameras,camera_initialized:true}}).catch(()=>{}); }, 180); }
    notify(message, error = false, presentation = null) { if (typeof window.toast === "function") window.toast(message, error ? "error" : undefined,presentation); else console[error ? "error" : "log"](message); }
  }

  function stageScopeNeedsTechnical(stage) { return stage === "TECHNICAL"; }
  window.IdeaArchitectUI = new Workbench();
})();
