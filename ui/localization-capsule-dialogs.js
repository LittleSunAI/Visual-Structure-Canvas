'use strict';
(()=>{
 const i18n=window.CanvasI18n;if(!i18n)return;const temporary=new WeakMap(),searchOutputs=new WeakMap(),headingLabels=new WeakMap(),byId=id=>document.getElementById(id);
 const bind=(node,key,options)=>node?i18n.bind(node,key,options):()=>{};
 function caption(node,key){if(!node)return;const slot=node.querySelector('.canvas-ui-label')||node,text=[...slot.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());bind(slot,key,text&&slot.childNodes.length>1?{textNode:text}:{});}
 function field(id,key){const label=byId(id)?.closest('label');if(!label)return;const span=label.querySelector(':scope > span:not(.required-mark)'),text=[...label.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(span)bind(span,key);else if(text)bind(label,key,{textNode:text});}
 function transient(id,key,args={}){const node=byId(id);if(!node)return;temporary.get(node)?.();temporary.delete(node);if(key)temporary.set(node,bind(node,key,{args}));}
 const colors={'#ffca66':'amber','#ff9f43':'orange','#ffe66d':'yellow','#7ad7ff':'sky','#54a0ff':'blue','#a48cff':'violet','#6c5ce7':'indigo','#c8a2ff':'lilac','#72e3a6':'green','#a3cb38':'lime','#2ed8b6':'turquoise','#8ef6d2':'mint','#ff96ca':'pink','#f368e0':'raspberry','#ff7d91':'red','#c44569':'burgundy','#b7794a':'brown','#b4becf':'gray','#8395a7':'steel','#f5f7ff':'white'};
 function color(){const value=document.querySelector('input[name="customColor"]:checked')?.value;if(!value)bind(byId('customColorLabel'),'capsule.colorByType');else if(Object.hasOwn(colors,value))bind(byId('customColorLabel'),'capsule.selectedColor',{args:()=>{const locale=i18n.getState().applied?.locale||'ru',name=i18n.t('capsule.colorName.'+colors[value]);return {color:name.toLocaleLowerCase(locale)};}});}
 function documentSize(role,bytes){transient('customDocumentStatus','capsule.documentSize',()=>({role:i18n.t('capsule.documentRole.'+(role==='technical'?'technical':'supporting')),bytes:i18n.getState().applied?.locale==='ru'||!Number.isFinite(bytes)?String(bytes):i18n.formatNumber(bytes),unit:i18n.t('capsule.byte.'+(i18n.pluralCategory(bytes)==='one'?'one':'other'))}));}
 function documentEditor(role,name){bind(byId('customDocumentEditor'),role==='technical'?'capsule.technicalMarkdown':'capsule.supportingDocument',{attribute:'aria-label',args:{name}});}
 function confirmation({documentName='',titles=[],permanent=false,saved=false}={}){
  if(documentName){bind(byId('capsuleDeleteConfirmTitle'),'capsule.deleteDocumentTitle');bind(byId('capsuleDeleteConfirmText'),'capsule.deleteDocumentText',{args:{name:documentName}});bind(byId('capsuleDeleteConfirmRetention'),'capsule.deleteDocumentRetention');caption(byId('capsuleDeleteConfirmApplyLabel'),'capsule.delete');return;}
  const suffix=(permanent?'permanent':'trash')+(titles.length===1?'Single':'Multiple');
  bind(byId('capsuleDeleteConfirmTitle'),'capsule.confirmTitle.'+suffix);bind(byId('capsuleDeleteConfirmText'),'capsule.confirmText.'+suffix,{args:()=>({name:titles[0]||i18n.t('capsule.fallbackTitle'),count:titles.length})});bind(byId('capsuleDeleteConfirmRetention'),'capsule.retention.'+(permanent?'permanent':saved?'saved':'unsaved'));caption(byId('capsuleDeleteConfirmApplyLabel'),permanent||!saved?'capsule.delete':'capsule.moveToTrash');
 }
 function trash(items){
  const rows=[...document.querySelectorAll('#canvasTrashList .canvas-trash-item')],entries=new Map(items.filter(item=>item.entityKind==='capsule').map(item=>[item.entryId,item]));
  if(!rows.length){transient('canvasTrashList',null);bind(document.querySelector('#canvasTrashList .canvas-trash-empty'),'capsule.trashEmpty');return;}
  transient('canvasTrashList',null);
  for(const row of rows){const item=entries.get(row.dataset.trashEntry);if(!item)continue;if(!item.title)bind(row.querySelector('strong'),'capsule.fallbackTitle');bind(row.querySelector('div > span'),'capsule.trashEntry',{args:()=>({date:new Date(item.deletedAt).toLocaleString(i18n.getState().applied?.locale==='ru'?'ru-RU':i18n.getState().applied?.locale||'ru-RU'),days:Number(item.daysRemaining)||0})});caption(row.querySelector('[data-trash-action="restore"]'),'capsule.restore');caption(row.querySelector('[data-trash-action="delete"]'),'capsule.deletePermanently');}
 }
 function reading(scope=document){
  const actions={'previous-match':'previousMatch','next-match':'nextMatch','close-search':'closeSearch','font-up':'fontUp','font-down':'fontDown',brighter:'brighter',dimmer:'dimmer','edit-document':'edit'};
  for(const dock of scope.matches?.('.capsule-reading-tools')?[scope]:scope.querySelectorAll('.capsule-reading-tools')){
   const modal=dock.hasAttribute('data-reading-modal');bind(dock,'capsule.reading.'+(modal?'reader':'searchOutline'),{attribute:'aria-label'});
   const input=dock.querySelector('.capsule-reading-search input');bind(input,'capsule.reading.'+(modal?'findDocument':'findHeading'),{attribute:'placeholder'});bind(input,'capsule.reading.'+(modal?'findDocument':'findHeading'),{attribute:'aria-label'});
   for(const node of dock.querySelectorAll('[data-reading-action]')){const action=node.dataset.readingAction,key=action==='outline'?(node.getAttribute('aria-pressed')==='true'?'full':'outline'):action==='search'?(modal?'findDocument':'findHeadings'):actions[action];if(!key)continue;bind(node,'capsule.reading.'+key,{attribute:'aria-label'});if(node.hasAttribute('title'))bind(node,'capsule.reading.'+key,{attribute:'title'});}
   bind(dock.querySelector('.capsule-reading-pair:first-child'),'capsule.reading.textSize',{attribute:'aria-label'});bind(dock.querySelector('.capsule-reading-pair:nth-child(2)'),'capsule.reading.textBrightness',{attribute:'aria-label'});
   const output=dock.querySelector('output');if(output){searchOutputs.get(output)?.();searchOutputs.delete(output);if(output.dataset.readingNoMatches==='true')searchOutputs.set(output,bind(output,'capsule.reading.notFound'));}
  }
  for(const heading of scope.querySelectorAll('.capsule-reader-content h1,.capsule-reader-content h2,.capsule-reader-content h3,.capsule-reader-content h4')){headingLabels.get(heading)?.();headingLabels.delete(heading);if(heading.getAttribute('role')==='button')headingLabels.set(heading,bind(heading,'capsule.reading.openSection',{attribute:'aria-label',args:{title:heading.dataset.sectionTitle||heading.textContent.trim()}}));}
 }
 function readerHeader({system=false,hasTitle=false}={}){transient('capsuleReaderTitle',hasTitle?null:'capsule.reading.document');const path=byId('capsuleReaderTitle')?.closest('.canvas-ui-breadcrumbs'),back=path?.querySelector('button'),key=system?'capsule.reading.implementation':'capsule.reading.ideas';bind(path,'capsule.reading.path',{attribute:'aria-label'});caption(back,key);bind(back,key,{attribute:'aria-label'});bind(back,key,{attribute:'title'});}
 function readerEditor(name){bind(document.querySelector('.capsule-reader-editor header strong'),'capsule.reading.editTitle');caption(document.querySelector('[data-capsule-reader-edit="cancel"]'),'action.cancel');caption(document.querySelector('[data-capsule-reader-edit="save"]'),'action.save');bind(document.querySelector('.capsule-reader-editor textarea'),'capsule.reading.editFile',{attribute:'aria-label',args:{name}});}
 const groupPrefix='capsule.groupSurface.';
 const groupNames=new WeakMap();
 function groupName(node,title){
  if(!node)return;
  groupNames.get(node)?.();
  groupNames.delete(node);
  node.textContent=title||'Группа без названия';
  if(!title)groupNames.set(node,bind(node,groupPrefix+'untitled'));
 }
 function groupQuantity(unit,count){
  return i18n.t(groupPrefix+unit+'.'+i18n.pluralCategory(count),{count:i18n.formatNumber(count)});
 }
 function groupPresentation(root){
  for(const [marker,attribute] of [['groupLabel',null],['groupTitle','title'],['groupAria','aria-label'],['groupPlaceholder','placeholder']]){
   const selector='[data-'+marker.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase())+']';
   for(const node of root.querySelectorAll(selector)){
    if(marker==='groupLabel'&&node.dataset.groupLabel==='untitled'){
     delete node.dataset.groupLabel;
     groupName(node,'');
    }else bind(node,groupPrefix+node.dataset[marker],{attribute});
   }
  }
  for(const node of root.querySelectorAll('[data-group-capsules]')){
   const {groupCapsules,groupDocuments,groupNested}=node.dataset;
   const capsules=Number(groupCapsules),documents=Number(groupDocuments),nested=Number(groupNested);
   const key=groupPrefix+(nested?'canvasSummaryNested':'canvasSummary');
   bind(node,key,{args:()=>({
    capsules:groupQuantity('capsules',capsules),documents:groupQuantity('documents',documents),
    ...(nested?{nested:i18n.formatNumber(nested)}:{})
   })});
  }
  for(const node of root.querySelectorAll('[data-group-inspector-counts]')){
   const [capsules,documents,nested]=node.dataset.groupInspectorCounts.split(' ').map(Number);
   bind(node,groupPrefix+'inspectorSummary',{args:()=>({
    capsules:i18n.formatNumber(capsules),documents:i18n.formatNumber(documents),nested:i18n.formatNumber(nested)
   })});
  }
  for(const node of root.querySelectorAll('[data-group-area-count]')){
   const count=Number(node.dataset.groupAreaCount);
   bind(node,groupPrefix+'areaCount',{args:()=>({count:i18n.formatNumber(count)})});
  }
 }
 function structureBreadcrumbs(){bind(byId('customJsonBreadcrumbs')?.querySelector('button:not([data-custom-json-breadcrumb])'),'capsule.fallbackTitle');}
 function structure({all=[],rootCount=0,nestedCount=0,matches=null}={}){
  bind(byId('customJsonMeta'),all.length?'capsule.structure.counts':'capsule.structure.notCreated',{args:{roots:rootCount,nested:nestedCount,total:all.length}});
  bind(document.querySelector('#customJsonTree .custom-json-tree-hint'),matches?'capsule.structure.treeNotFound':'capsule.structure.treeAddFirst');bind(document.querySelector('#customJsonEditor .custom-json-document-empty'),matches?'capsule.structure.notFound':'capsule.structure.addFirst');structureBreadcrumbs();
  const rows=new Map(all.map(node=>[encodeURIComponent(JSON.stringify(node.path)),node]));
  for(const block of document.querySelectorAll('#customJsonEditor .custom-capsule-card')){
   const node=rows.get(block.dataset.customJsonBlock);if(!node)continue;const count=Array.isArray(node.value?.children)?node.value.children.length:0,head=block.querySelector(':scope > header'),toggle=head?.querySelector('[data-custom-json-toggle]');bind(toggle,toggle?.classList.contains('expanded')?'capsule.structure.collapse':'capsule.structure.expand',{attribute:'aria-label'});bind(head?.querySelector('.custom-capsule-title'),'capsule.structure.name',{attribute:'aria-label'});if(count)bind(head?.querySelector('.custom-capsule-summary'),'capsule.structure.inside',{args:{count}});
   for(const [kind,key]of [['explanation','explanation'],['details','content']]){const input=block.querySelector(':scope > .custom-capsule-body > .custom-capsule-content [data-custom-capsule-content="'+kind+'"]');caption(input?.closest('label'),'capsule.structure.'+key);bind(input,'capsule.structure.'+key+'Placeholder',{attribute:'placeholder'});}
   const children=block.querySelector(':scope > .custom-capsule-body > .custom-capsule-children');bind(children,'capsule.structure.nested',{attribute:'aria-label'});bind(children?.querySelector(':scope > .custom-capsule-children-heading'),'capsule.structure.nestedCount',{args:{count}});
  }
  for(const row of document.querySelectorAll('#customJsonTree [data-custom-outline-row]')){
   const node=rows.get(row.dataset.customOutlineRow);if(!node)continue;const args={title:node.title},toggle=row.querySelector('[data-custom-json-toggle]'),drag=row.querySelector('[data-custom-outline-drag]'),add=row.querySelector('[data-custom-outline-add]');bind(row,'capsule.structure.dragRow',{attribute:'title'});bind(toggle,toggle?.classList.contains('expanded')?'capsule.structure.collapseNamed':'capsule.structure.expandNamed',{attribute:'aria-label',args});bind(drag,'capsule.structure.drag',{attribute:'title'});bind(drag,'capsule.structure.dragNamed',{attribute:'aria-label',args});bind(row.querySelector('[data-custom-json-select]'),'capsule.structure.open',{attribute:'title'});bind(add,'capsule.structure.appendNested',{attribute:'title'});bind(add,'capsule.structure.addInside',{attribute:'aria-label',args});bind(row.querySelector('summary'),'capsule.structure.actions',{attribute:'aria-label'});caption(row.querySelector('[data-custom-outline-duplicate]'),'capsule.structure.duplicate');caption(row.querySelector('[data-custom-outline-delete]'),'capsule.delete');
  }
  for(const row of document.querySelectorAll('#customJsonTree [data-custom-outline-content]')){const node=rows.get(row.dataset.customOutlineContent);if(!node)continue;const button=row.querySelector('[data-custom-outline-content-select]');bind(button,'capsule.structure.openText',{attribute:'title'});bind(button?.querySelector('strong'),'capsule.structure.text');if(!String(node.value?.explanation||node.value?.details||'').replace(/\s+/g,' ').trim())bind(button?.querySelector('span'),'capsule.structure.emptyText');}
 }
 function refresh(){
  for(const [id,key]of Object.entries({customJsonStructureTitle:'title',customJsonCreateRoot:'createFirst',customJsonAddRoot:'append',customJsonUndo:'undo'}))caption(byId(id),'capsule.structure.'+key);bind(document.querySelector('#customJsonEmpty > span'),'capsule.structure.empty');bind(document.querySelector('.custom-json-search > .sr-only'),'capsule.structure.search');bind(byId('customJsonSearch'),'capsule.structure.searchPlaceholder',{attribute:'placeholder'});
  for(const [id,key]of [['customJsonOutlineClose','hide'],['customJsonOutlineToggle','toggle']])for(const attribute of ['title','aria-label'])bind(byId(id),'capsule.structure.'+key,{attribute});for(const [id,key,attribute]of [['customJsonTree','tree','aria-label'],['customJsonDivider','resize','aria-label'],['customJsonBreadcrumbs','path','aria-label'],['customJsonAddRoot','appendTitle','title'],['customJsonUndo','undoTitle','title']])bind(byId(id),'capsule.structure.'+key,{attribute});
  for(const [id,key]of [['capsuleReaderPrevious','capsule.documentPrevious'],['capsuleReaderNext','capsule.documentNext'],['capsuleReaderClose','capsule.reading.close']])bind(byId(id),key,{attribute:'aria-label'});reading();
  bind(byId('canvasTrashTitle'),'capsule.trashTitle');bind(document.querySelector('#canvasTrashModal header p'),'capsule.trashRetention');bind(byId('canvasTrashClose'),'capsule.closeTrash',{attribute:'aria-label'});caption(byId('capsuleDeleteConfirmCancel'),'action.cancel');
  for(const [id,key]of Object.entries({customTitle:'capsule.name',customCategory:'capsule.category',customType:'capsule.type',textCardTitle:'capsule.name',textCardType:'capsule.appearanceType',fileCapsuleTitle:'capsule.name',fileCapsuleType:'capsule.appearanceType',cardTitle:'capsule.name',cardType:'capsule.appearanceType',cardUrl:'capsule.link',groupTitleInput:'capsule.name',groupDescriptionInput:'capsule.description',groupColorInput:'capsule.color',groupOpacityInput:'capsule.groupOpacity',groupTextScaleInput:'capsule.groupTextSize'}))field(id,key);
  for(const id of ['textCardUseTypeColor','fileCapsuleUseTypeColor','cardUseTypeColor'])field(id,'capsule.byType');
  for(const [selector,key]of [['.text-card-color-field > span','capsule.color'],['.file-color-field > span','capsule.color'],['#textCardModal .text-card-editor-label','capsule.text'],['#cardModal .text-card-editor-label','capsule.description'],['.custom-description-label','capsule.description'],['#customDetailsSection > summary','capsule.additionalItems'],['#jsonModal h2','capsule.jsonTitle'],['#jsonModal .modal-note','capsule.jsonHelp'],['#fileModal .modal-note','capsule.fileNote']])for(const node of document.querySelectorAll(selector))bind(node,key);
  for(const [id,key]of Object.entries({customBasicTab:'capsule.basic',customDocumentTab:'capsule.technicalDocument',customStructureTab:'capsule.oldStructure',createCustomWithIdea:'capsule.developWithAi',openCustomIdea:'capsule.idea',openGroupIdea:'capsule.idea',cancelCustom:'action.cancel',cancelTextCard:'action.cancel',cancelFiles:'action.cancel',cancelCard:'action.cancel',groupCancel:'action.cancel',cancelJson:'action.cancel',applyJson:'capsule.applyJson',chooseAttachments:'capsule.addFiles',chooseFiles:'capsule.files',chooseFolder:'capsule.folder',chooseCardFile:'capsule.chooseFile'}))caption(byId(id),key);
  caption(document.querySelector('#groupModal button[type="submit"]'),'action.save');caption(byId('jsonFileInput')?.closest('label'),'capsule.loadFromComputer');
  for(const [id,key]of Object.entries({customCategory:'capsule.categoryPlaceholder',customDetails:'capsule.onePerLine',textCardTitle:'capsule.textNamePlaceholder',fileCapsuleTitle:'capsule.fileTitlePlaceholder',cardTitle:'capsule.textTitlePlaceholder',cardDescription:'capsule.descriptionPlaceholder',groupTitleInput:'capsule.groupTitlePlaceholder',groupDescriptionInput:'capsule.groupDescriptionPlaceholder'}))bind(byId(id),key,{attribute:'placeholder'});
  for(const [id,key]of [['textCardContent','capsule.textPlaceholder'],['customDescription','capsule.customDescriptionPlaceholder']])bind(byId(id),key,{attribute:'data-placeholder'});
  for(const id of ['customType','textCardType','fileCapsuleType','cardType'])for(const option of byId(id)?.options||[])if(['core','signal','system','subsystem','memory','micro'].includes(option.value))bind(option,'capsule.type.'+option.value);
  for(const [selector,key]of [['.custom-editor-tabs','capsule.editorSections'],['#customEditorClose','capsule.closeEditor'],['.rich-toolbar[data-editor="#customDescription"]','capsule.formatDescription'],['.rich-toolbar[data-editor="#textCardContent"]','capsule.formatText']])for(const node of document.querySelectorAll(selector))bind(node,key,{attribute:'aria-label'});
  bind(byId('customEditorClose'),'capsule.closeEditor',{attribute:'title'});
  for(const command of ['bold','italic','underline','insertUnorderedList','insertOrderedList','indent','outdent'])for(const node of document.querySelectorAll('#customModal .rich-toolbar [data-command="'+command+'"],#textCardModal .rich-toolbar [data-command="'+command+'"]')){bind(node,'capsule.format.'+command,{attribute:'title'});bind(node,'capsule.format.'+command,{attribute:'aria-label'});const symbol=node.querySelector('b,i,u');if(symbol)bind(symbol,'capsule.'+command+'Symbol');}
  bind(document.querySelector('#customColorPicker .color-palette'),'capsule.colorPalette',{attribute:'aria-label'});for(const control of document.querySelectorAll('input[name="customColor"]')){const key=control.value?Object.hasOwn(colors,control.value)?'capsule.colorName.'+colors[control.value]:null:'capsule.typeColorHelp';if(key)bind(control.closest('label'),key,{attribute:'title'});}color();
  for(const [id,key]of Object.entries({customDocumentPrevious:'capsule.documentPrevious',customDocumentNext:'capsule.documentNext',customDocumentAdd:'capsule.documentAdd',customDocumentRename:'capsule.documentRename',customDocumentMoveLeft:'capsule.documentMoveLeft',customDocumentMoveRight:'capsule.documentMoveRight',customDocumentDelete:'capsule.documentDelete'})){bind(byId(id),key,{attribute:'aria-label'});if(!['customDocumentPrevious','customDocumentNext'].includes(id))bind(byId(id),key,{attribute:'title'});}
  bind(document.querySelector('.custom-document-actions'),'capsule.documentActions',{attribute:'aria-label'});bind(document.querySelector('label[for="customDocumentNameInput"]'),'capsule.documentName');caption(byId('customDocumentNameApply'),'capsule.done');bind(byId('customDocumentNameCancel'),'action.cancel',{attribute:'aria-label'});bind(byId('customDocumentEditor'),'capsule.documentPlaceholder',{attribute:'placeholder'});
 }
 const mode=(title,button,newKey,editKey,editing,newButton='capsule.add',editButton='action.save')=>{bind(byId(title),editing?editKey:newKey);caption(byId(button),editing?editButton:newButton);};
 window.CanvasCapsuleLocale=Object.freeze({bind,refresh,transient,color,documentSize,documentEditor,confirmation,trash,reading,readerHeader,readerEditor,structure,structureBreadcrumbs,groupPresentation,groupName,groupCapsules:count=>groupQuantity('capsules',count),t:(key,fallback,args={})=>i18n.getState().applied?i18n.t(key,args):fallback,textCard:editing=>mode('textCardModalTitle','applyTextCard','capsule.newText','capsule.editText',editing),file:editing=>mode('fileModalTitle','applyFiles','capsule.newFile','capsule.editFile',editing,'capsule.addFileCapsule','capsule.saveChanges'),card:(kind,editing)=>mode('cardModalTitle','applyCard','capsule.new.'+(['image','music'].includes(kind)?kind:'link'),'capsule.edit.'+(['image','music'].includes(kind)?kind:'link'),editing),custom:editing=>mode('customModalTitle','createCustom','capsule.new','capsule.edit',editing,'capsule.add','capsule.saveChanges'),group:isNew=>bind(byId('groupModalTitle'),isNew?'capsule.newGroup':'capsule.editGroup')});
 refresh();groupPresentation(document);i18n.subscribe(refresh);
})();
