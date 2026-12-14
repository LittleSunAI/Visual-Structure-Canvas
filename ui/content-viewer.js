(function(){
  "use strict";

  let overlay = null, body = null, titleNode = null, closeButton = null, returnFocus = null;
  let requestGeneration = 0, contextFrame = null, contextDispose = null;
  const wrappedSources = new Map();

  const selectionInside = source => {
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.toString().trim()) return false;
    return [...Array(selection.rangeCount)].some((_item,index) => {
      const range = selection.getRangeAt(index);
      const container = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
      return Boolean(container && (source.contains(container) || container.contains(source)));
    });
  };

  function ensureViewer(){
    if (overlay) return;
    overlay = document.createElement("div");
    overlay.className = "content-viewer-overlay";
    overlay.hidden = true;
    overlay.innerHTML = '<section class="content-viewer-card" role="dialog" aria-modal="true" aria-labelledby="contentViewerTitle"><header class="content-viewer-head"><h2 id="contentViewerTitle" class="content-viewer-title">Просмотр</h2><button class="content-viewer-close" type="button" aria-label="Закрыть просмотр">×</button></header><div class="content-viewer-body"></div></section>';
    document.body.append(overlay);
    body = overlay.querySelector(".content-viewer-body");
    titleNode = overlay.querySelector(".content-viewer-title");
    closeButton = overlay.querySelector(".content-viewer-close");
    closeButton.addEventListener("click", close);
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
    document.addEventListener("keydown", event => { if (!overlay.hidden && event.key === "Escape") { event.preventDefault(); close(); } });
  }

  function resetBody(kind){
    body.replaceChildren();
    body.className = `content-viewer-body is-${kind}`;
  }

  function detachContext(){
    const dispose = contextDispose; contextDispose = null;
    if (contextFrame) {
      const card = contextFrame.querySelector(".content-viewer-card");
      if (card) overlay.append(card);
      contextFrame.remove(); contextFrame = null;
      overlay.classList.remove("has-content-context");
    }
    dispose?.();
  }

  function show(kind,title,content,options={}){
    ensureViewer();
    requestGeneration += 1; detachContext();
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resetBody(kind);
    titleNode.textContent = String(title || "Просмотр").trim() || "Просмотр";
    if (content) body.append(content);
    if (typeof options.contentContext?.mount === "function") {
      const card = overlay.querySelector(".content-viewer-card"), left = document.createElement("aside"), right = document.createElement("aside");
      left.className = "content-document-panel is-left"; right.className = "content-document-panel is-right";
      contextFrame = document.createElement("div"); contextFrame.className = "content-document-frame";
      contextFrame.append(left, card, right); overlay.append(contextFrame); overlay.classList.add("has-content-context");
      contextDispose = options.contentContext.mount({left, right, card, body, frame: contextFrame, overlay, close}) || null;
    }
    overlay.hidden = false;
    document.documentElement.classList.add("content-viewer-open");
    window.SafeMarkdown?.fitTables?.(body,{maxLines:3});
    closeButton.focus({preventScroll:true});
    return true;
  }

  function close(){
    requestGeneration += 1;
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    detachContext();
    body.replaceChildren();
    document.documentElement.classList.remove("content-viewer-open");
    const target = returnFocus;
    returnFocus = null;
    if (target?.isConnected) target.focus({preventScroll:true});
  }

  function headingFor(source){
    const content = source.closest(".codex-message-content");
    if (!content) return null;
    const headings = [...content.querySelectorAll("h1,h2,h3")];
    return headings.filter(heading => Boolean(heading.compareDocumentPosition(source) & Node.DOCUMENT_POSITION_FOLLOWING)).at(-1) || null;
  }

  function cleanClone(source){
    const clone = source.cloneNode(true);
    clone.querySelectorAll?.("[data-content-viewer-control]").forEach(node => node.remove());
    [clone,...clone.querySelectorAll("*")].forEach(node => {
      node.classList?.remove("content-viewer-source","content-viewer-heading");
      node.removeAttribute?.("tabindex");
      node.removeAttribute?.("role");
      node.removeAttribute?.("aria-label");
      node.removeAttribute?.("title");
    });
    return clone;
  }

  function openElement(source,options={}){
    if (!(source instanceof Element)) return false;
    const tableSource = source.matches(".markdown-table-wrap") ? source : source.closest(".markdown-table-wrap");
    const codeSource = source.matches("pre") ? source : source.closest("pre");
    const actual = tableSource || codeSource;
    if (!actual) return false;
    const heading = headingFor(actual);
    const title = options.title || heading?.textContent || (tableSource ? "Таблица" : "Текстовый блок");
    return show(tableSource ? "table" : "code",title,cleanClone(actual));
  }

  function setWrapButtonState(button,wrapped){
    button.setAttribute("aria-pressed",String(wrapped));
    button.setAttribute("aria-label",wrapped ? "Не переносить длинные строки" : "Переносить длинные строки");
    button.title = wrapped ? "Не переносить длинные строки" : "Переносить длинные строки";
  }

  function setSourceWrapping(source,wrapped,{remember=true}={}){
    const enabled = Boolean(wrapped);
    const scrollHost = source.closest(".codex-chat-history");
    const previousScrollTop = scrollHost?.scrollTop;
    const previousOverflowAnchor = scrollHost?.style.overflowAnchor || "";
    if (scrollHost) scrollHost.style.overflowAnchor = "none";
    if (enabled) source.dataset.contentViewerNoWrapScrollLeft = String(source.scrollLeft || 0);
    source.classList.toggle("content-viewer-wrap-lines",enabled);
    source.dataset.contentViewerWrap = enabled ? "1" : "0";
    const wrapButton = source.querySelector("[data-content-viewer-wrap]");
    if (wrapButton) setWrapButtonState(wrapButton,enabled);
    source.scrollLeft = enabled ? 0 : Math.max(0,Number(source.dataset.contentViewerNoWrapScrollLeft) || 0);
    if (remember && source.dataset.contentViewerId) wrappedSources.set(source.dataset.contentViewerId,enabled);
    if (scrollHost && Number.isFinite(previousScrollTop)) {
      scrollHost.scrollTop = previousScrollTop;
      requestAnimationFrame(() => {
        if (!scrollHost.isConnected) return;
        scrollHost.scrollTop = previousScrollTop;
        scrollHost.style.overflowAnchor = previousOverflowAnchor;
      });
    }
    return enabled;
  }

  function addTextBlockActions(source){
    if (!source.matches("pre") || source.querySelector(":scope > [data-content-viewer-actions]")) return;
    const actions = document.createElement("span");
    actions.className = "content-viewer-block-actions";
    actions.dataset.contentViewerActions = "1";
    actions.dataset.contentViewerControl = "1";

    const wrap = document.createElement("button");
    wrap.type = "button";
    wrap.className = "content-viewer-block-action wrap";
    wrap.dataset.contentViewerWrap = "1";
    wrap.dataset.contentViewerControl = "1";
    setWrapButtonState(wrap,source.classList.contains("content-viewer-wrap-lines"));
    wrap.addEventListener("click",event => {
      event.preventDefault();
      event.stopPropagation();
      setSourceWrapping(source,!source.classList.contains("content-viewer-wrap-lines"));
    });

    const expand = document.createElement("button");
    expand.type = "button";
    expand.className = "content-viewer-block-action expand";
    expand.dataset.contentViewerExpand = "1";
    expand.dataset.contentViewerControl = "1";
    expand.setAttribute("aria-label","Открыть текстовый блок");
    expand.title = "Открыть текстовый блок";
    expand.addEventListener("click",event => {
      event.preventDefault();
      event.stopPropagation();
      openElement(source);
    });
    actions.append(wrap,expand);
    source.append(actions);
  }

  function markdownNode(content,images=[]){
    const article = document.createElement("article");
    article.className = "content-viewer-markdown file-preview-markdown";
    const local=new Map((Array.isArray(images)?images:[]).filter(image=>typeof image.target==='string'&&/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image.dataUrl||'')).map(image=>[image.target,image.dataUrl]));
    if (window.SafeMarkdown?.render) article.innerHTML = window.SafeMarkdown.render(content,{emptyHtml:"<p>Пустой документ.</p>",tableWrapperClass:"markdown-table-wrap",resolveImage:target=>local.get(target)||null});
    else article.textContent = String(content || "");
    return article;
  }

  function tableNode(content,format){
    const host = document.createElement("div");
    host.innerHTML = window.SafeMarkdown?.renderDelimited
      ? window.SafeMarkdown.renderDelimited(content,{delimiter:format === "tsv" ? "\t" : ",",tableWrapperClass:"markdown-table-wrap"})
      : "";
    return host.firstElementChild || host;
  }

  function previewContent(fileData){
    if (fileData.kind === "owned-media-file") {
      const article=document.createElement("article");article.className="content-viewer-markdown content-viewer-connection";
      for(const text of [(fileData.resourceType==="video"?"Видео":"Аудио")+" · локальный файл",fileData.description||"",String(fileData.byteLength)+" байт · целостность копии подтверждена",fileData.hash||"","Содержимое, формат и отображение ещё не проверены."]){if(!text)continue;const node=document.createElement("p");node.textContent=text;node.style.overflowWrap="anywhere";article.appendChild(node);}
      return {kind:"connection",node:article};
    }
    if (fileData.kind === "external-link") {
      // Descriptor only: no remote frame/player/request or media quality claim.
      const article = document.createElement("article");
      article.className = "content-viewer-markdown content-viewer-connection";
      const types = {text:"Текст",image:"Изображение",audio:"Аудио",video:"Видео"};
      for (const [tag,text] of [["p",`${types[fileData.resourceType] || "Материал"} · подключение ссылкой`],
        ["p",fileData.description || ""],["p",fileData.url || ""],
        ...(fileData.finalUrl && fileData.finalUrl !== fileData.url ? [["p",`Адрес после перенаправления: ${fileData.finalUrl}`]] : []),
        ["p",`Доступность проверена: ${fileData.availability?.checkedAt || "дата неизвестна"} (HTTP ${fileData.availability?.status || "—"}).`],
        ["p","Файл не скачан. Содержимое и отображение ещё не проверены."]]) {
        if (!text) continue;
        const node = document.createElement(tag);node.textContent = text;node.style.overflowWrap = "anywhere";article.appendChild(node);
      }
      return {kind:"connection",node:article};
    }
    if (fileData.kind === "image") {
      const image = document.createElement("img");
      image.src = fileData.dataUrl;
      image.alt = fileData.relativePath || "Изображение";
      return {kind:"image",node:image};
    }
    if (fileData.kind === "pdf") {
      const frame = document.createElement("iframe");
      frame.src = fileData.dataUrl;
      frame.title = fileData.relativePath || "PDF";
      return {kind:"pdf",node:frame};
    }
    if (fileData.kind === "media") {
      const media = document.createElement(fileData.mime?.startsWith("video/") ? "video" : "audio");
      media.controls = true;
      media.src = fileData.dataUrl;
      return {kind:"media",node:media};
    }
    if (fileData.kind === "text" && fileData.tabular) return {kind:"table",node:tableNode(fileData.content,fileData.tabular)};
    if (fileData.kind === "text" && fileData.markdown) return {kind:"markdown",node:markdownNode(fileData.content,fileData.markdownImages)};
    if (fileData.kind === "text") {
      const text = document.createElement("pre");
      text.textContent = fileData.content || "";
      return {kind:"text",node:text};
    }
    return null;
  }

  async function openFile(sourcePath,options={}){
    const target = String(sourcePath || "").trim();
    if (!target || !window.desktopAPI?.previewFile) return false;
    const ticket = ++requestGeneration;
    try {
      const fileData = await window.desktopAPI.previewFile(target);
      if (ticket !== requestGeneration) return false;
      const preview = previewContent(fileData || {});
      if (!preview) return false;
      return show(preview.kind,options.title || fileData.relativePath || "Файл",preview.node,options);
    } catch (_) {
      return false;
    }
  }

  function openPreview(fileData,options={}){
    if (options.requestTicket !== undefined && options.requestTicket !== requestGeneration) return false;
    const preview = previewContent(fileData || {});
    if (!preview) return false;
    return show(preview.kind,options.title || fileData.relativePath || "Файл",preview.node,options);
  }

  function markSource(source,label){
    if (!source || source.dataset.contentViewerReady === "1") return;
    source.dataset.contentViewerReady = "1";
    source.classList.add("content-viewer-source");
    if (source.matches("pre")) {
      const remembered = wrappedSources.get(source.dataset.contentViewerId);
      if (typeof remembered === "boolean") setSourceWrapping(source,remembered,{remember:false});
      addTextBlockActions(source);
    } else {
      source.tabIndex = 0;
      source.setAttribute("role","button");
      source.setAttribute("aria-label",label);
      source.title = label;
      source.querySelectorAll("th").forEach(cell => {
        cell.tabIndex = 0;
        cell.setAttribute("role","button");
        cell.setAttribute("aria-label",label);
      });
    }
    const heading = headingFor(source);
    if (heading && heading.nextElementSibling === source) {
      heading.classList.add("content-viewer-heading");
      heading.tabIndex = 0;
      heading.setAttribute("role","button");
      heading.setAttribute("aria-label",label);
      heading.dataset.contentViewerTarget = source.dataset.contentViewerId;
    }
  }

  function enhance(root,{fitTables=true}={}){
    if (!(root instanceof Element)) return;
    if(fitTables)window.SafeMarkdown?.fitTables?.(root,{maxLines:3});
    if (root.matches(".codex-message-content")) [...root.children].forEach(child => {
      const wide = child.matches("pre,.markdown-table-wrap");
      child.classList.toggle("codex-wide-block",wide);
      child.classList.toggle("codex-readable-block",!wide);
    });
    let sequence = 0;
    const sources = root.querySelectorAll(":scope > pre,:scope > .markdown-table-wrap");
    root.closest(".codex-message")?.classList.toggle("has-wide-content",sources.length > 0);
    const messageId = root.closest(".codex-message")?.dataset.messageId || "";
    sources.forEach(source => {
      const sourceIndex = sequence++;
      source.dataset.contentViewerId ||= messageId ? `message-${messageId}-content-${sourceIndex}` : `content-${Date.now()}-${sourceIndex}`;
      markSource(source,source.matches("pre") ? "Открыть текстовый блок" : "Открыть таблицу");
    });
  }

  function sourceFromEvent(target){
    const heading = target.closest?.(".codex-message-content .content-viewer-heading");
    if (heading) return heading.parentElement?.querySelector(`[data-content-viewer-id="${CSS.escape(heading.dataset.contentViewerTarget || "")}"]`) || null;
    const source = target.closest?.(".codex-message-content .content-viewer-source");
    if (!source) return null;
    if (source.matches(".markdown-table-wrap") && !target.closest("th")) return null;
    return source;
  }

  document.addEventListener("click", event => {
    const source = sourceFromEvent(event.target);
    if (!source || event.target.closest("a,button,input,select,textarea") || selectionInside(source)) return;
    event.preventDefault();
    openElement(source);
  });
  document.addEventListener("keydown", event => {
    if (!['Enter',' '].includes(event.key)) return;
    const source = sourceFromEvent(event.target);
    if (!source) return;
    event.preventDefault();
    openElement(source);
  });

  window.ContentViewer = Object.freeze({enhance,openElement,openFile,openPreview,beginRequest:()=>++requestGeneration,close,isOpen:()=>Boolean(overlay && !overlay.hidden)});
})();
