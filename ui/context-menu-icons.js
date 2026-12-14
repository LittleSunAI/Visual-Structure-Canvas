"use strict";
((scope)=>{
  const common=new Set(["preview","library","compare","view","outline","reading","catalog","journal","groups","text","fit","check","search","more","back","chevron"]);
  const fresh=new Set(["export","import","document","edit","copy","trash","close","template","capsule","image","music","link","file","add","pin","structure"]);
  function path(id){if(!common.has(id)&&!fresh.has(id))throw new Error("Unknown generated context icon: "+id);return `assets/${common.has(id)?"canvas-ui":"context-menu"}/${id}@3x.png`;}
  function html(id){return `<span class="vsc-cm-icon" aria-hidden="true" data-cm-icon="${id}" style="--cm-icon:url('${path(id)}')"></span>`;}
  function create(id){const n=document.createElement("span");n.className="vsc-cm-icon";n.setAttribute("aria-hidden","true");n.dataset.cmIcon=id;n.style.setProperty("--cm-icon",`url("${new URL(path(id),document.baseURI).href}")`);return n;}
  scope.CanvasContextMenuIcons=Object.freeze({create,html,path,ids:Object.freeze([...common,...fresh])});
})(window);
