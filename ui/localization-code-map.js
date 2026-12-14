(function(){
 'use strict';
 const i18n=window.CanvasI18n;if(!i18n)return;
 const text=(selector,key)=>i18n.bind(document.querySelector(selector),key);
 const attr=(selector,key,attribute='title')=>i18n.bind(document.querySelector(selector),key,{attribute});
 const countMessages=new Set(['codeMap.metrics','codeMap.readyMetrics','codeMap.folderMetrics','codeMap.foldersUpdated','codeMap.summaryCode','codeMap.summaryFiles','codeMap.work.refreshTreeNotice','codeMap.work.refreshTreeFeedback']);
 const countRules={ru:new Intl.PluralRules('ru'),en:new Intl.PluralRules('en')};
 function unitCount(unit,count){
  const locale=i18n.getState().applied.locale;
  const category=countRules[locale].select(Number(count));
  const display=typeof count==='number'&&Number.isFinite(count)?i18n.formatNumber(count):count;
  return i18n.t('codeMap.unit.'+unit+'.'+category,{count:display});
 }
 function countArgs(key,args={}){
  if(!i18n.getState().applied||!countMessages.has(key))return args;
  const result={...args};
  for(const name of ['files','folders','symbols']){
   if(!Object.hasOwn(args,name))continue;
   const unit=name==='symbols'&&key==='codeMap.summaryCode'?'elements':name;
   result[name]=unitCount(unit,args[name]);
  }
  return result;
 }
 const caption=(id,key)=>{const label=document.getElementById(id),node=label&&[...label.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n.bind(label,key,{textNode:node});};
 for(const [id,key]of [['codeMapIndexHeading','index'],['codeMapPresentationHeading','presentation'],['codeMapProjectionFolders','folders'],['codeMapProjectionCode','code'],['codeMapDescriptionSettingsHeading','description'],['codeMapDescriptionScopeSelected','selected'],['codeMapDescriptionScopeAll','wholeProject'],['codeMapSearchHeading','searchHeading'],['codeMapSearchDomainProject','projectDomain'],['codeMapSearchDomainCode','code']])text('#'+id,'codeMap.'+key);
 for(const tab of ['project','details','relations','run']){
  const selector='[data-code-map-tab="'+tab+'"]',key='codeMap.tab.'+tab;
  text(selector,key);attr(selector,key);
 }
 attr('.code-map-right-tabs','codeMap.panelAccessible','aria-label');
 attr('#codeMapFolderBreadcrumbs','codeMap.currentFolderPath','aria-label');
 text('.code-map-projection-field > span','codeMap.mode');text('label[for="codeMapDescriptionModeSelect"]','codeMap.describe');text('label[for="codeMapDescriptionModelSelect"]','settings.model');text('label[for="codeMapDescriptionReasoningSelect"]','codeMap.reasoningLabel');text('.code-map-description-policy > span','codeMap.updateChanged');text('.code-map-description-scope-head > span','codeMap.scope');text('#codeMapSearchRun','action.find');
 for(const [id,key]of [['codeMapCodeViewLabel','presentation'],['codeMapCallDirectionLabel','direction'],['codeMapDependencyScopeLabel','objects'],['codeMapColorModeLabel','color'],['codeMapFolderDisplayLabel','files'],['codeMapFolderGroupingLabel','groups'],['codeMapFolderColumnsLabel','columns']])caption(id,'codeMap.'+key);
 for(const [id,prefix]of [['codeMapCodeView','view'],['codeMapSignificance','significance'],['codeMapCallDirection','direction'],['codeMapDependencyScope','scope'],['codeMapColorMode','color'],['codeMapFolderDisplay','display'],['codeMapFolderGrouping','grouping'],['codeMapFolderColumns','columns']])for(const option of document.getElementById(id)?.options||[])i18n.bind(option,'codeMap.option.'+prefix+'.'+option.value);
 for(const [value,key]of [['project','projectDomain'],['code','code']])text('#codeMapDescriptionModeSelect option[value="'+value+'"]','codeMap.'+key);
 for(const [selector,key]of [['#codeMapDescriptionModeSelect','descriptionTarget'],['[data-code-description-help="decode"]','descriptionHelp'],['[data-code-description-help="model"]','descriptionModelHelp'],['#codeMapDescriptionModelSelect','descriptionModel'],['[data-code-description-help="reasoning"]','reasoningHelp'],['#codeMapDescriptionReasoningSelect','reasoningTitle'],['.code-map-description-policy','updatePolicy'],['[data-code-description-help="changed"]','updateHelp'],['[data-code-description-help="scope"]','scopeHelp'],['#codeMapAnalyzeDescriptions','startDescriptions'],['#codeMapPauseDescriptions','pauseDescriptions'],['#codeMapStopDescriptions','stopDescriptions'],['#codeMapSearchDomainProject','searchProjectHelp'],['#codeMapSearchDomainCode','searchCodeHelp'],['#codeMapSearchClose','closeSearch'],['#codeMapSearchRun','findHelp']])attr(selector,'codeMap.'+key);
 for(const [selector,key]of [['#codeMapProjectionSwitch','mode'],['.code-map-description-scope','descriptionScope'],['.code-map-search-domain','searchDomain'],['#codeMapSearchClose','closeSearchAccessible'],['#codeMapSearchInput','searchInputHelp']])attr(selector,'codeMap.'+key,'aria-label');
 let projection=null,search=null;
 function projectionText(){if(!projection)return;const {mode,view,folderRoot}=projection;text('#codeMapSignificanceLabelText','codeMap.'+(view==='structure'?'detail':view==='file'?'elements':'functions'));text('#codeMapProjectionHint','codeMap.hint.'+(mode==='folders'?(folderRoot?'folder':'project'):view));}
 function searchText(){if(!search)return;const {active,domain,total,count}=search,byCode=domain==='code';i18n.bind(document.getElementById('codeMapSearchCount'),active?'codeMap.search.count':'codeMap.search.'+(byCode?'byCode':'byNames'),{args:{total}});attr('#codeMapSearchInput','codeMap.search.'+(byCode?'codePlaceholder':'projectPlaceholder'),'placeholder');i18n.bind(document.getElementById('codeMapSearchStatus'),'codeMap.search.'+(active?(total?(total>count?'partial':'shown'):'none'):(byCode?'codeOnly':'projectOnly')),{args:{count,total}});}
 function searchBanner(container,query,total){
  i18n.bind(container.querySelector('.code-map-search-banner-label'),'codeMap.search.bannerQuery',{args:{query}});
  i18n.bind(container.querySelector('.code-map-search-banner-count'),'codeMap.search.count',{args:()=>({total:i18n.formatNumber(total)})});
  i18n.bind(container.querySelector('[data-close-code-map-search]'),'codeMap.folder.closeSearch');
 }
 function descriptionText(){text('#codeMapDescriptionModeHeading','codeMap.'+(description.mode==='code'?'describeCode':'describeFiles'));}
 let description={mode:'project'},status=null;
 function statusText(){
  if(!status||!i18n.getState().applied)return;description={mode:status.mode};descriptionText();const tr=(key,args)=>i18n.t('codeMap.'+key,countArgs('codeMap.'+key,args)),node=document.getElementById('codeMapDescriptionsStatus'),button=document.getElementById('codeMapAnalyzeDescriptions');
  if(status.errorKind){node.textContent=tr(status.errorKind,{error:status.error||tr('error')});return;}
  const job=status.job;
  if(job){const metrics=job.metrics||{},scope=job.scope?.path||tr('wholeProjectLower'),current=metrics.current?(metrics.current.path||(metrics.current.kind==='folder'?tr('projectLower'):'')):'',tokens=Number(metrics.usage?.totalTokens)||0;
   node.textContent=tr('jobLine',{label:tr(['running','pausing','stopping'].includes(job.status)?'job.'+job.status:'description'),target:tr(job.mode==='code'?'codeLower':'filesLower'),phase:tr('phase.'+(['preparing','model','saving'].includes(job.phase)?job.phase:'waiting')),progress:Number(metrics.total)>0?' · '+Number(metrics.completed||0)+'/'+Number(metrics.total):'',current:current?' · '+current:'',scope,elapsed:Math.max(0,Math.floor((Date.now()-Date.parse(job.startedAt||Date.now()))/1000)),skipped:Number(metrics.skipped)>0?tr(Number(metrics.skippedChanged)>0?'skippedChanged':'skipped',{count:metrics.skipped,changed:metrics.skippedChanged}):'',tokens:tokens>0?tr('tokens',{count:i18n.formatNumber(tokens)}):''});return;
  }
  button.textContent=tr(status.all?'describeAll':'describeSelected');button.title=tr(status.all?(status.mode==='code'?'describeAllCodeHelp':'describeAllFilesHelp'):status.scope?(status.mode==='code'?'describeSelectedCodeHelp':'describeSelectedFilesHelp'):'selectFileOrFolder',{path:status.scope?.path||tr('wholeProjectLower')});
  if(!status.generatedAt){node.textContent=tr(status.mode==='code'?'noCodeDescriptions':'noFileDescriptions');return;}
  const metrics=status.metrics||{},tokens=Number(metrics.usage?.totalTokens)||0,run=status.hasLatest?tr('summaryRun',{processed:Number(metrics.processed||0),skipped:Number(metrics.skipped||0),changed:Number(metrics.skippedChanged)>0?tr('runChanged',{count:metrics.skippedChanged}):'',failed:Number(metrics.failed)>0?tr('runFailed',{errors:unitCount('errors',Number(metrics.failed))}):'',tokens:tokens>0?tr('runTokens',{count:i18n.formatNumber(tokens)}):''}):'';
  node.textContent=tr(status.mode==='code'?'summaryCode':'summaryFiles',{files:status.files,folders:status.folders,symbols:status.symbols,run,date:new Date(status.generatedAt).toLocaleString(i18n.getState().applied.locale)});
 }
 const graphStaticLevels={
  'file:empty':['fileView','chooseFile'], 'calls:empty':['callChains','chooseFunction'],
  'dependencies:empty':['dependencies','chooseObject'], 'impact:empty':['impact','chooseObject'],
  'cycles:none':['cycles','noProblems']
 };
 const graphEmptyCards={
  'file-empty':['noFile','noFileHint'],'file-content-empty':['noFileElements','noFileElementsHint'],
  'calls-empty':['selectFunction','selectFunctionHint'],'calls-incoming-empty':['noCallers','noStaticLinks'],
  'calls-outgoing-empty':['noCallees','noStaticLinks'],'dependency-empty':['selectObject','selectObjectHint'],
  'impact-empty':['noObject','noImpactHint'],'impact-none':['isolatedObject','isolatedHint'],
  'cycles-empty':['noCycles','noCyclesHint']
 };
 const graphKind=new Set(['dependency','impact','cycle']);
 const graphKey=key=>'codeMap.graph.'+key;
 const graphArgs=args=>()=>{
  const locale=i18n.getState().applied.locale;
  return Object.fromEntries(Object.entries(args||{}).map(([key,value])=>[key,
   locale!=='ru'&&typeof value==='number'?i18n.formatNumber(value):value
  ]));
 };
 const graphObject=id=>id==='dep-folder:project'||id==='module:project'?{key:'projectRoot'}:
  typeof id==='string'&&id.startsWith('external:')?{key:'library',args:{name:id.slice(9)}}:null;
 function graphObjectLabel(id,fallback){
  const owned=graphObject(id);
  return owned?i18n.t(graphKey(owned.key),owned.args):fallback;
 }
 function semanticLevel(band,level){
  const heading=band.querySelector('.code-map-code-level-title>span');
  const subtitle=band.querySelector('.code-map-code-level-title>small');
  if(level.kind!=='structure'){
   const fixed=graphStaticLevels[level.key];
   const caption=level.localeGraph||(fixed?{title:fixed[0],subtitle:fixed[1]}:null);
   if(!caption)return;
   i18n.bind(heading,graphKey(caption.title),{args:graphArgs(caption.args)});
   if(caption.subtitle)i18n.bind(subtitle,graphKey(caption.subtitle),{args:graphArgs(caption.args)});
   else{
    const owned=graphObject(level.selectedId);
    if(owned)i18n.bind(subtitle,graphKey(owned.key),{args:owned.args});
   }
   return;
  }
  if(level.key==='structure:0'){
   i18n.bind(heading,'codeMap.canvas.structureProject');
   i18n.bind(subtitle,'codeMap.canvas.root');
   return;
  }
  if(!level.structureCaption)return;
  const {level:depth,name,count,projectRoot}=level.structureCaption;
  i18n.bind(heading,'codeMap.canvas.level',{args:()=>({level:depth,name:projectRoot?i18n.t('codeMap.canvas.project'):name})});
  i18n.bind(subtitle,'codeMap.canvas.objects',{args:{count}});
 }
 function semanticCard(element,item,{projection,insightName,purposeRole}={}){
  const bind=(selector,key,args,attribute)=>i18n.bind(element.querySelector(selector),graphKey(key),{args,attribute});
  if(item.emptyState){
   const fixed=graphEmptyCards[item.id]||(item.id.startsWith('calls-empty:')?['noRelated','noRelatedHint']:null);
   if(fixed){bind('.node-title',fixed[0]);bind('.node-category',fixed[1]);}
   return;
  }
  if(item.syntheticMore&&item.localeMore){
   const {hidden,total,file}=item.localeMore;
   bind('.node-title',file?'moreElements':'moreItems',graphArgs({count:hidden}));
   bind('.node-category',file?'otherElements':'totalItems',graphArgs({count:total}));
   return;
  }
  if((item.logicalId||item.id)==='project'&&item.kind==='project'&&!insightName){
   const key=projection==='calls'?'callChains':'project';
   i18n.bind(element.querySelector('.node-title'),'codeMap.canvas.'+key);
  }
  if(item.kind==='file'&&Number.isSafeInteger(item.symbolCount)){
   i18n.bind(element.querySelector('.code-map-file-summary'),'codeMap.canvas.fileSymbols',{args:()=>({
    language:item.language,
    symbols:countArgs('codeMap.metrics',{symbols:item.symbolCount}).symbols
   })});
  }
  if(kinds.has(item.kind)){
   const kind=()=>i18n.getState().applied.locale==='ru'?item.kind:i18n.t('codeMap.tree.kind.'+item.kind);
   bind('.node-meta>.badge:first-child','value',()=>({value:kind()}));
   bind('.node-category','category',()=>({
    kind:insightName&&insightName!==(item.name||item.id)?(item.name||item.id):kind(),
    path:insightName&&insightName!==(item.name||item.id)?kind():item.filePath||item.path||item.meta||''
   }));
  }
  if(!purposeRole&&item.classification?.significance){
   const value=item.classification.significance;
   if(['primary','supporting','technical'].includes(value))bind('.node-meta>.badge:nth-child(2)','significance.'+value);
  }
  if(graphKind.has(item.kind)){
   const id=item.logicalId||item.id,owned=graphObject(id);
   if(owned&&(owned.key!=='library'||!id.slice(9).includes('/')))bind('.node-title',owned.key,owned.args);
   const kind=()=>i18n.getState().applied.locale==='ru'?item.kind:i18n.t(graphKey('kind.'+item.kind));
   bind('.node-meta>.badge:first-child','value',()=>({value:kind()}));
   bind('.node-category','category',()=>({kind:kind(),path:graphObjectLabel(id,item.filePath||item.path||item.meta||'')}));
  }
  const toggle=element.querySelector('[data-code-action="toggle"]');
  if(toggle&&item.localeExpanded!==undefined)i18n.bind(toggle,graphKey(item.localeExpanded?'collapse':'expand'),{attribute:'title'});
  bind('[data-code-action="open-editor"]','openEditor',{},'title');
  bind('[data-code-call-direction="incoming"]','showCallers',{},'title');
  bind('[data-code-call-direction="outgoing"]','showCallees',{},'title');
  if(item.callEntry?.indirect){
   const count=item.callEntry.skippedIds.length;
   bind('.code-map-indirect-note',count===1?'viaFunction':'viaFunctions',graphArgs({count}));
  }
 }
 function semanticBreadcrumbs(container,projection){
  const root=container.querySelector('[data-code-focus-id="project"]');
  const key='codeMap.canvas.'+(projection==='calls'?'callChains':'project');
  i18n.bind(root,key);
  i18n.bind(root,key,{attribute:'title'});
  for(const [selector,label,title]of [
   ['[data-code-return-structure]','returnStructure','returnStructureHint'],
   ['[data-code-return-file-structure]','returnStructure','returnFileHint'],
   ['[data-code-file-back]','back','backFileHint'],
   ['.code-map-file-mode-label','fileMode']
  ]){
   const node=container.querySelector(selector);
   i18n.bind(node,graphKey(label));
   if(title)i18n.bind(node,graphKey(title),{attribute:'title'});
  }
  i18n.bind(container.querySelector('.code-map-folder-ellipsis'),graphKey('fullPath'),{attribute:'title'});
  for(const node of container.querySelectorAll('[data-code-focus-id]')){
   const owned=graphObject(node.dataset.codeFocusId);
   if(owned){i18n.bind(node,graphKey(owned.key),{args:owned.args});i18n.bind(node,graphKey(owned.key),{args:owned.args,attribute:'title'});}
  }
 }
 text('.code-map-tree-search>.sr-only','codeMap.canvas.findFile');
 attr('#codeMapFileSearch','codeMap.canvas.searchProject','placeholder');
 for(const [selector,key,attribute] of [
  ['#codeMapRightPanel','tree.navigation','aria-label'],
  ['#codeMapFileTree','tree.accessible','aria-label'],
  ['#codeMapCreateFile','tree.createFile','aria-label'],
  ['#codeMapCreateFile','tree.newFileInFolder','title'],
  ['#codeMapCreateFolder','tree.createFolder','aria-label'],
  ['#codeMapCreateFolder','tree.newFolderInFolder','title'],
  ['#codeMapRefreshTree','tree.refresh','title'],
  ['#codeMapCollapseFolders','tree.collapseAll','title']
 ])attr(selector,'codeMap.'+key,attribute);
 for(const [kind,key] of [['file','newFile'],['folder','newFolder']]){
  const button=document.querySelector('#codeMapCreateMenu [data-project-create-kind="'+kind+'"]');
  const label=button&&[...button.childNodes].find(node=>node.nodeType===3&&node.nodeValue.trim());
  if(label)i18n.bind(button,'codeMap.create.'+key,{textNode:label});
 }
 text('#codeMapCreateCancel','action.cancel');
 text('#codeMapCreatePopover button[type="submit"]','action.create');
 attr('#codeMapCreateName','codeMap.create.itemName','aria-label');
 const dynamicCaptions=new WeakMap();
 function replaceCaption(element,key,args){
  if(!element)return;
  dynamicCaptions.get(element)?.();
  dynamicCaptions.delete(element);
  if(key)dynamicCaptions.set(element,i18n.bind(element,key,{args}));
 }
 function editorCaption(element,key,args){
  replaceCaption(element,key?'codeMap.editor.'+key:null,args);
 }
 const treeTitle=key=>replaceCaption(document.getElementById('codeMapProjectTreeTitle'),key?'codeMap.tree.'+key:null);
 const kinds=new Set(['project','folder','file','function','method','class','interface','variable','namespace','module','constructor']);
 function treeKind(element,kind){
  if(kinds.has(kind))i18n.bind(element,'codeMap.tree.kind.'+kind);
 }
 function legacyCard(element,item,{projection,childCount,expanded,sourceOpen,sourceLoading}){
  semanticCard(element,item,{projection});
  const bind=(selector,key,args,attribute)=>i18n.bind(element.querySelector(selector),'codeMap.canvas.'+key,{args,attribute});
  if(kinds.has(item.kind)){
   treeKind(element.querySelector('.node-meta > .badge:first-child'),item.kind);
   bind('.node-category','legacyCategory',()=>({
    kind:i18n.t('codeMap.tree.kind.'+item.kind),path:item.filePath||item.meta||''
   }));
  }
  if(childCount)bind('.code-map-child-count','legacyInside',{count:childCount});
  if(item.kind==='project'&&item.id==='project'&&projection==='structure')bind('.code-map-node-preview','legacyProject');
  else if(sourceLoading)bind('.code-map-node-preview','legacyLoading');
  bind('[data-code-action="toggle"]',expanded?'legacyCollapse':'legacyExpand',{},'title');
  bind('[data-code-action="source"]',sourceOpen?'legacyHideSource':'legacyShowSource',{},'title');
  bind('[data-code-action="run"]','legacyRun',{},'title');
 }
 function relations(container){
  i18n.bindMarked(container);
  for(const element of container.querySelectorAll('[data-code-map-relation-count]')){
   const count=Number(element.dataset.codeMapRelationCount);
   i18n.bind(element,'codeMap.relation.count.'+(count===1?'one':'other'),{
    args:()=>({count:i18n.getState().applied.locale==='ru'?count:i18n.formatNumber(count)})
   });
  }
  for(const element of container.querySelectorAll('[data-code-map-mutual-count]')){
   const count=Number(element.dataset.codeMapMutualCount);
   i18n.bind(element,'codeMap.relation.mutual',{args:{count}});
  }
 }
 text('#codeRunTitle','capsule.runFunction');
 text('#cancelCodeRun','action.cancel');
 text('#confirmCodeRun','codeMap.run.confirm');
 function runForm(fields,symbol,parameters){
  i18n.bind(document.getElementById('codeRunTitle'),'codeMap.run.title',{args:{name:symbol.name}});
  text('#codeRunDescription','codeMap.run.parametersHelp');
  i18n.bindMarked(fields);
  for(const [index,parameter] of parameters.entries()){
   const input=fields.querySelector('[data-run-parameter="'+index+'"]');
   i18n.bind(input,'codeMap.run.'+(parameter.optional?'optional':'required'),{attribute:'placeholder'});
  }
 }
 const folderStatuses=new Set(['ready','modified','missing','unanalysed','analysing','pausing','stopping','paused','stopped','failed']);
 const folderTypes=new Set(['root','folder','code','document','image','media','other','group','search']);
 const folderActions={
  open:'action.open','open-file':'action.open',decode:'codeMap.folder.decode',
  code:'codeMap.code',symbols:'codeMap.folder.inside',relations:'codeMap.folder.links',
  'close-search':'codeMap.folder.closeSearch'
 };
 function pluralCount(prefix,count){
  const {locale}=i18n.getState().applied;
  const one=new Intl.PluralRules(locale).select(count)==='one';
  return i18n.t(prefix+'.'+(one?'one':'other'),{count:i18n.formatNumber(count)});
 }
 function folderMetrics(item){
  if(i18n.getState().applied.locale==='ru')return item.meta||'';
  const format=value=>i18n.formatNumber(value);
  if(item.localeFolderCounts){
   const {total,folders,files,functions}=item.localeFolderCounts;
   return [
    i18n.t('codeMap.folder.'+(total?'total':'inside')),
    pluralCount('codeMap.unit.folders',folders),pluralCount('codeMap.unit.files',files),
    functions?pluralCount('codeMap.folder.functions',functions):''
   ].filter(Boolean).join(' · ');
  }
  if(item.localeFileMetrics){
   const {extension,language,sizeKiB}=item.localeFileMetrics;
   const fallback=i18n.t('codeMap.folder.file');
   return [
    item.folderKind==='code'?(language||i18n.t('codeMap.folder.code')):(extension?.replace(/^\./,'')||fallback),
    sizeKiB?i18n.t('codeMap.folder.size',{count:format(sizeKiB)}):(extension||fallback),
    item.functions?pluralCount('codeMap.folder.functions',item.functions):''
   ].filter(Boolean).join(' · ');
  }
  return item.meta||'';
 }
 function folderCard(element,item){
  const find=selector=>element.querySelector(selector);
  const status=folderStatuses.has(item.status)?item.status:'unanalysed';
  i18n.bind(find('.code-map-description-status'),'codeMap.folder.status.'+status);
  i18n.bind(find('.code-map-description-status'),'codeMap.folder.statusTitle',{attribute:'title'});
  const description=find('.code-map-folder-description'),metrics=find('.code-map-folder-meta>span:first-child');
  const type=item.searchRoot?'search':item.kind==='root'?'root':item.folderKind;
  if(folderTypes.has(type))i18n.bind(find('.code-map-folder-meta>.badge'),'codeMap.folder.badge.'+type);
  if(item.searchCaption){
   const {query,total,count,domain}=item.searchCaption;
   i18n.bind(find('.node-title'),'codeMap.folder.areaSearch');
   i18n.bind(find('.node-title'),'codeMap.folder.areaSearch',{attribute:'title'});
   replaceCaption(description,'codeMap.folder.searchSummary',()=>({
    query,total,domain:i18n.t(domain==='code'?'codeMap.code':'codeMap.projectDomain')
   }));
   i18n.bind(metrics,'codeMap.folder.'+(total>count?'foundLimited':'found'),{args:{total,count}});
  }else{
   replaceCaption(description,item.description?null:'codeMap.detail.noDescription');
   if(item.kind==='group'){
    const args=()=>({kind:i18n.t('codeMap.option.display.'+item.groupType),count:item.files.length});
    i18n.bind(find('.node-title'),'codeMap.folder.groupTitle',{args});
    i18n.bind(find('.node-title'),'codeMap.folder.groupTitle',{attribute:'title',args});
    i18n.bind(metrics,'codeMap.folder.fileGroup');
   }else if(item.localeFileMetrics||item.localeFolderCounts){
    i18n.bind(metrics,'codeMap.folder.metrics',{args:()=>({text:folderMetrics(item)})});
   }
  }
  for(const button of element.querySelectorAll('.code-map-folder-actions button')){
   const action=button.dataset.folderAction;
   if(action==='delete'){
    i18n.bind(button,'codeMap.folder.trash',{attribute:'title'});
    i18n.bind(button,'codeMap.folder.trash',{attribute:'aria-label'});
   }else{
    const key=action==='group'?'codeMap.folder.'+(item.expanded?'collapse':'expand'):folderActions[action];
    if(key)i18n.bind(button,key);
   }
  }
 }
 function folderArea(area,{search,path,count,hasTitle,handles}){
  const head=area.querySelector('.code-map-folder-area-head');
  i18n.bind(head,search?'codeMap.folder.areaSearch':'codeMap.folder.areaMove',{attribute:'title'});
  if(search||!hasTitle)i18n.bind(area.querySelector('.code-map-folder-area-title'),search?'codeMap.folder.areaSearch':'codeMap.folder.areaFallback');
  i18n.bind(area.querySelector('.code-map-folder-area-meta'),'codeMap.canvas.objects',{args:{count}});
  const close=area.querySelector('.code-map-folder-area-close');
  i18n.bind(close,search?'codeMap.closeSearch':'codeMap.folder.removeTitle',{attribute:'title'});
  i18n.bind(close,search?'codeMap.closeSearchAccessible':'codeMap.folder.removeAria',{attribute:'aria-label'});
  for(const button of area.querySelectorAll('[data-folder-area-create]')){
   const folder=button.dataset.folderAreaCreate==='folder';
   const args=()=>({path:path||i18n.t('codeMap.folder.rootPath'),kind:i18n.t('codeMap.create.'+(folder?'newFolder':'newFile'))});
   for(const attribute of ['title','aria-label'])i18n.bind(button,'codeMap.folder.addIn',{args,attribute});
  }
  for(const [element,key] of handles){
   for(const attribute of ['title','aria-label'])i18n.bind(element,'codeMap.folder.'+key,{attribute});
  }
 }
 function details(container){
  i18n.bindMarked(container);
  for(const node of container.querySelectorAll('[data-code-map-detail-status]')){
   const status=node.dataset.codeMapDetailStatus;
   i18n.bind(node,'codeMap.detail.state.'+(folderStatuses.has(status)?status:'unanalysed'));
  }
  for(const node of container.querySelectorAll('[data-code-map-detail-bytes]')){
   const original=node.textContent,bytes=Math.max(0,Number(node.dataset.codeMapDetailBytes)||0);
   i18n.bind(node,'codeMap.detail.raw',{args:()=>{
    const {locale}=i18n.getState().applied;
    if(locale==='ru')return {value:original};
    const units=['B','KiB','MiB','GiB'];
    const unit=bytes<1024?0:Math.min(3,Math.floor(Math.log(bytes)/Math.log(1024)));
    const size=bytes/(1024**unit);
    return {value:new Intl.NumberFormat(locale,{maximumFractionDigits:size>=10?1:2}).format(size)+' '+units[unit]};
   }});
  }
  for(const node of container.querySelectorAll('[data-code-map-detail-date]')){
   const original=node.textContent,time=Number(node.dataset.codeMapDetailDate);
   if(!time)continue;
   i18n.bind(node,'codeMap.detail.raw',{args:()=>{
    const {locale}=i18n.getState().applied;
    const options={day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'};
    return {value:locale==='ru'?original:new Date(time).toLocaleString(locale,options)};
   }});
  }
  for(const node of container.querySelectorAll('[data-code-map-detail-folders]')){
   const folders=Number(node.dataset.codeMapDetailFolders),files=Number(node.dataset.codeMapDetailFiles);
   i18n.bind(node,'codeMap.detail.directCounts',{args:()=>({folders:unitCount('folders',folders),files:unitCount('files',files)})});
  }
 }
 for(const [selector,key] of [
  ['#codeMapEditorBack','back'],['#codeMapEditorRevert','revert'],
  ['#codeMapEditorConflict>span','conflict'],['#codeMapConflictCompare','compare'],
  ['#codeMapConflictReload','reload'],['#codeMapConflictDraft','copy'],
  ['#codeMapConflictOverwrite','overwrite'],['#codeMapConflictComparison>summary','versions'],
  ['#codeMapEditorPlaceholder strong','chooseInTree'],['#codeMapEditorPlaceholder span','chooseHint']
 ])text(selector,'codeMap.editor.'+key);
 text('#codeMapEditorSave','action.save');
 attr('#codeMapEditorWorkspace','codeMap.editor.title','aria-label');
 attr('#codeMapEditorFullscreen','codeMap.editor.fullHelp');
 editorCaption(document.getElementById('codeMapEditorFullscreen'),'full');
 editorCaption(document.getElementById('codeMapEditorFile'),'choose');
 editorCaption(document.getElementById('codeMapEditorStatus'),'unopened');
 treeTitle('notOpen');
 window.CodeMapLocale=Object.freeze({
  editorCaption,semanticLevel,semanticCard,semanticBreadcrumbs,legacyCard,treeTitle,treeKind,relations,runForm,folderCard,folderArea,details,searchBanner,
  projection:value=>{projection={...value};projectionText();},
  search:value=>{search={...value};searchText();},
  description:value=>{description={...value};descriptionText();},
  status:value=>{status=value;statusText();},
  reasoning:()=>{
   const select=document.getElementById('codeMapDescriptionReasoningSelect');
   for(const option of select?.options||[]){
    if(!option.value)i18n.bind(option,'codeMap.defaultReasoning');
    else if(['low','medium','high','xhigh','max','ultra'].includes(option.value))i18n.bind(option,'models.rawEffort.'+option.value);
   }
  },
  text:(element,key,args,attribute)=>i18n.bind(element,key,{args:()=>countArgs(key,args),attribute}),
  notice:(element,key,args)=>replaceCaption(element,key,()=>countArgs(key,args)),
  counts:countArgs,
  hint:(key,args)=>{projection=null;i18n.bind(document.getElementById('codeMapProjectionHint'),key,{args});}
 });
 i18n.subscribe(()=>{projectionText();searchText();descriptionText();statusText();});
})();
