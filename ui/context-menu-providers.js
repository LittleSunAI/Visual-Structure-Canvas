"use strict";
((global)=>{
  const menus=global.CanvasContextMenus;if(!menus)return;
  const command=(id,label,icon,run,extra={})=>({id,label,icon,run,...extra});
  function point(event){const r=event.target.getBoundingClientRect?.()||{};return {x:Number.isFinite(event.clientX)?event.clientX:r.left+Math.min(20,(r.width||0)/2),y:Number.isFinite(event.clientY)?event.clientY:r.top+Math.min(20,(r.height||0)/2)};}
  function selectedText(root){const selection=global.getSelection();return selection?.rangeCount&&root?.contains(selection.anchorNode)&&root.contains(selection.focusNode)?selection.toString():"";}
  function section(id,label,icon,children){return {id,label,icon,children};}
  function focus(node){if(!node?.isConnected)return false;node.scrollIntoView({block:"nearest",inline:"nearest"});node.focus?.({preventScroll:true});return true;}
  function paged(items,build,size=60){if(items.length<=size)return items.map(build);const pages=[];for(let i=0;i<items.length;i+=size){const part=items.slice(i,i+size);pages.push(section('page:'+i,`${i+1}–${i+part.length}`,'catalog',()=>part.map(build)));}return pages;}
  global.CanvasContextMenuProviders=Object.freeze({command,section,point,selectedText,focus,paged});
  function maps(){
    if(typeof state==="undefined"||typeof workspaceView==="undefined"||typeof getNode!=="function")return;
    const canvasRoot=document.getElementById("viewport"),inspectorRoot=document.getElementById("inspectorContent"),app=document.getElementById("appShell");
    const active=()=>workspaceView==="ideas"&&!app.classList.contains("implementation-space-mode")&&!global.WorkspaceModeHost?.activeOwner&&!global.IdeaArchitectUI?.active&&document.getElementById('workspaceProjectsSurface')?.hidden!==false&&document.getElementById('workspaceControlCenterSurface')?.hidden!==false;
    const nativePoint=ctx=>{const r=canvasRoot.getBoundingClientRect();return {clientX:r.left+state.canvas.panX+ctx.world.x*state.canvas.zoom,clientY:r.top+state.canvas.panY+ctx.world.y*state.canvas.zoom};};
    const nodeCommand=(ctx,run)=>async()=>{const n=getNode(ctx.nodeId);if(!n)throw Error("Капсула уже удалена.");return run(n);};
    menus.register({id:"my-ideas",label:"Мои идеи",priority:10,roots:()=>[canvasRoot,inspectorRoot],active,context:()=>[activeProjectPath,workspaceView],
      resolve:event=>{
        if(event.target.closest?.('.workspace-mode-slot,.canvas-ui-overlay,.implementation-canvas-layer'))return false;
        const el=event.target.closest?.('.node[data-id]'),group=event.target.closest?.('[data-layout-id]'),p=point(event),r=canvasRoot.getBoundingClientRect();
        const nodeId=el?.dataset.id||(inspectorRoot.contains(event.target)&&selectedNodeIds.size===1?[...selectedNodeIds][0]:null);
        return {nodeId,groupId:group?.dataset.layoutId,ids:nodeId&&selectedNodeIds.has(nodeId)?[...selectedNodeIds]:nodeId?[nodeId]:[],world:{x:(p.x-r.left-state.canvas.panX)/state.canvas.zoom,y:(p.y-r.top-state.canvas.panY)/state.canvas.zoom},selectionText:selectedText(el||inspectorRoot)};
      },
      items:ctx=>{
        const items=[],n=ctx.nodeId&&getNode(ctx.nodeId);
        if(n){
          if(canvasRoot.querySelector(`.node[data-id="${CSS.escape(n.id)}"] .reader-btn`))items.push(command("MI-08","Читать документ","document",nodeCommand(ctx,node=>openCapsuleReader(node.id,capsuleDocumentState(node.id).documentId))));
          items.push(command("MI-07","Изменить капсулу…","edit",nodeCommand(ctx,node=>node.fileCapsule?openFileModal(null,node):node.textCard?openTextCardModal(null,node):node.imageCard?openCardModal("image",null,node):node.musicCard?openCardModal("music",null,node):node.linkCard?openCardModal("link",null,node):openCustomModal(null,node))));
          items.push(command("MI-09","Создать копию","copy",nodeCommand(ctx,node=>duplicateNode(node.id))));
          if(!n.fileCapsule&&!n.imageCard&&!n.musicCard)items.push(command("MI-11","Сохранить в мои шаблоны","template",nodeCommand(ctx,node=>saveNodeAsTemplate(node))));
          items.push({separator:true},command("MI-10",ctx.ids.length>1?`Удалить капсулы (${ctx.ids.length})…`:"Удалить капсулу…","trash",()=>deleteNodes(ctx.ids.filter(id=>getNode(id))),{danger:true}));
        }else if(ctx.groupId){
          const layout=getLayout(ctx.groupId);if(layout&&isSemanticGroup(layout))items.push(command("MI-12","Изменить группу…","groups",()=>{const current=getLayout(ctx.groupId);if(current&&isSemanticGroup(current))openGroupEditor(current);}));
          else if(layout)items.push(command("MI-12:view","Показать свойства области","view",()=>{selectedLayoutId=ctx.groupId;selectedGroupIds=new Set([ctx.groupId]);renderInspector();}));
        }else{
          items.push(section("mi:create","Создать","add",[
            command("MI-01","Новый элемент…","capsule",()=>openCustomModal(nativePoint(ctx))),
            command("MI-02","Текстовая карточка…","text",()=>openTextCardModal(nativePoint(ctx))),
            command("MI-03","Файл-капсула…","file",()=>openFileModal(nativePoint(ctx))),
            ...[["image","Картинка…"],["music","Музыка…"],["link","Ссылка…"]].map(([kind,label])=>command("MI-04:"+kind,label,kind,()=>openCardModal(kind,nativePoint(ctx))))
          ]));
          const group=LAYOUT_ITEMS.find(item=>item.layoutKind==="group");if(group)items.push(command("MI-05","Создать группу…","groups",()=>addLayout(group,nativePoint(ctx))));
          if(projectTemplates().length)items.push(section("mi:templates","Мои шаблоны","template",()=>projectTemplates().map(t=>command("MI-06:"+t.templateId,t.title||"Шаблон","template",()=>{const fresh=projectTemplates().find(row=>row.templateId===t.templateId);if(fresh)addFromCatalog(fresh,nativePoint(ctx));}))));
        }
        if(ctx.selectionText)items.unshift(command("mi:copy-text","Копировать текст","copy",()=>navigator.clipboard.writeText(ctx.selectionText)),{separator:true});
        if(state.nodes.length)items.push({separator:true},section("mi:view","Вид","view",[command("MI-13","Уместить капсулы в окне","fit",()=>fitView())]));
        return items;
      }});
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",maps,{once:true});else maps();
})(window);
