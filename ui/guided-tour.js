(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.GuidedTour=api;
})(typeof window!=="undefined"?window:null,function(){
  "use strict";

  const clamp=(value,min,max)=>Math.min(Math.max(value,min),Math.max(min,max));

  function computePlacement(target,card,viewport,options={}){
    const margin=Number(options.margin)||14,gap=Number(options.gap)||22;
    const spaces={
      right:viewport.width-target.right-margin,
      left:target.left-margin,
      bottom:viewport.height-target.bottom-margin,
      top:target.top-margin
    };
    const required={right:card.width+gap,left:card.width+gap,bottom:card.height+gap,top:card.height+gap};
    const preferred=["right","left","bottom","top"];
    const fitting=preferred.filter(side=>spaces[side]>=required[side]);
    const side=(fitting.length?fitting:preferred).sort((a,b)=>(spaces[b]-required[b])-(spaces[a]-required[a]))[0];
    let left=margin,top=margin;
    if(side==="right"){left=target.right+gap;top=target.top+(target.height-card.height)/2;}
    if(side==="left"){left=target.left-card.width-gap;top=target.top+(target.height-card.height)/2;}
    if(side==="bottom"){left=target.left+(target.width-card.width)/2;top=target.bottom+gap;}
    if(side==="top"){left=target.left+(target.width-card.width)/2;top=target.top-card.height-gap;}
    left=clamp(left,margin,viewport.width-card.width-margin);
    top=clamp(top,margin,viewport.height-card.height-margin);
    return {side,left,top};
  }

  function flattenGroups(groups=[]){
    const result=[];
    groups.forEach((group,groupIndex)=>{
      (group.steps||[]).forEach((step,stepIndex)=>result.push({...step,groupId:group.id||`group-${groupIndex+1}`,groupTitle:group.title||"Раздел",groupIndex,stepIndex}));
    });
    return result;
  }

  function normalizeProgress(value){
    const source=value&&typeof value==="object"?value:{};
    return {version:1,contexts:source.contexts&&typeof source.contexts==="object"&&!Array.isArray(source.contexts)?source.contexts:{}};
  }

  function nextGroupIndex(steps,currentIndex,direction=1,isAvailable=()=>true){
    const current=steps[currentIndex];
    if(!current)return-1;
    if(direction>=0){
      for(let index=currentIndex+1;index<steps.length;index++)if(steps[index].groupIndex>current.groupIndex&&isAvailable(steps[index]))return index;
    }else{
      for(let index=currentIndex-1;index>=0;index--)if(steps[index].groupIndex<current.groupIndex&&isAvailable(steps[index]))return index;
    }
    return-1;
  }

  function create(options={}){
    if(typeof document==="undefined")throw new Error("Guided tour requires a document.");
    const tours=options.tours||{};
    const storageKey=options.storageKey||"vsc-guided-tour-progress";
    const resolveContext=typeof options.resolveContext==="function"?options.resolveContext:()=>Object.keys(tours)[0];
    let root=null,focus=null,card=null,arrow=null,title=null,description=null,groupLabel=null,counter=null,progressBar=null,backButton=null,nextButton=null,nextGroupButton=null;
    let context="",steps=[],index=-1,target=null,resizeObserver=null,positionFrame=0,active=false;

    function readProgress(){
      try{return normalizeProgress(JSON.parse(localStorage.getItem(storageKey)||"{}"));}catch(_){return normalizeProgress({});}
    }
    function writeProgress(patch){
      const progress=readProgress(),previous=progress.contexts[context]||{};
      progress.contexts[context]={...previous,...patch,updatedAt:new Date().toISOString()};
      try{localStorage.setItem(storageKey,JSON.stringify(progress));}catch(_){}
      return progress.contexts[context];
    }
    function visible(element){
      if(!element||!element.isConnected)return false;
      const style=getComputedStyle(element),rect=element.getBoundingClientRect();
      return style.display!=="none"&&style.visibility!=="hidden"&&Number(style.opacity)!==0&&rect.width>0&&rect.height>0;
    }
    function resolveTarget(step){
      try{
        const candidate=typeof step.target==="function"?step.target():document.querySelector(step.selector);
        return visible(candidate)?candidate:null;
      }catch(_){return null;}
    }
    function available(step){return(!step.when||step.when())&&Boolean(resolveTarget(step));}
    function findAvailable(from,direction){
      for(let cursor=from;cursor>=0&&cursor<steps.length;cursor+=direction)if(available(steps[cursor]))return cursor;
      return-1;
    }
    function groupStepCount(step){
      const members=steps.filter(item=>item.groupIndex===step.groupIndex&&available(item));
      return {position:Math.max(1,members.findIndex(item=>item.id===step.id)+1),total:Math.max(1,members.length)};
    }
    function ensureDom(){
      if(root)return;
      root=document.createElement("div");
      root.className="guided-tour";
      root.hidden=true;
      root.setAttribute("popover","manual");
      root.setAttribute("role","dialog");
      root.setAttribute("aria-modal","true");
      root.setAttribute("aria-label","Самоучитель");
      root.innerHTML=`<div class="guided-tour-focus" aria-hidden="true"></div>
        <svg class="guided-tour-arrow" aria-hidden="true"><defs><marker id="guidedTourArrowHead" markerWidth="10" markerHeight="10" refX="8" refY="4" orient="auto"><path d="M0,0 L9,4 L0,8 Z"></path></marker></defs><path class="guided-tour-arrow-path" marker-end="url(#guidedTourArrowHead)"></path><circle class="guided-tour-arrow-dot" r="4"></circle></svg>
        <article class="guided-tour-card" tabindex="-1">
          <button class="guided-tour-close" type="button" aria-label="Закрыть самоучитель" title="Закрыть">×</button>
          <div class="guided-tour-group"></div>
          <h2 class="guided-tour-title"></h2>
          <p class="guided-tour-description"></p>
          <div class="guided-tour-progress"><i></i></div>
          <div class="guided-tour-meta"><span class="guided-tour-counter"></span><span>Esc — закрыть</span></div>
          <footer><button class="guided-tour-back" type="button">Назад</button><button class="guided-tour-next-group" type="button">Следующая тема</button><button class="guided-tour-next primary" type="button">Далее</button></footer>
        </article>`;
      document.body.append(root);
      focus=root.querySelector(".guided-tour-focus");
      card=root.querySelector(".guided-tour-card");
      arrow=root.querySelector(".guided-tour-arrow");
      title=root.querySelector(".guided-tour-title");
      description=root.querySelector(".guided-tour-description");
      groupLabel=root.querySelector(".guided-tour-group");
      counter=root.querySelector(".guided-tour-counter");
      progressBar=root.querySelector(".guided-tour-progress i");
      backButton=root.querySelector(".guided-tour-back");
      nextButton=root.querySelector(".guided-tour-next");
      nextGroupButton=root.querySelector(".guided-tour-next-group");
      root.querySelector(".guided-tour-close").addEventListener("click",()=>close());
      backButton.addEventListener("click",()=>move(-1));
      nextButton.addEventListener("click",()=>move(1));
      nextGroupButton.addEventListener("click",()=>moveGroup());
      root.addEventListener("pointerdown",event=>{if(!event.target.closest(".guided-tour-card")){event.preventDefault();event.stopPropagation();}},true);
      root.addEventListener("click",event=>{if(!event.target.closest(".guided-tour-card")){event.preventDefault();event.stopPropagation();}},true);
      root.addEventListener("wheel",event=>{if(!event.target.closest(".guided-tour-card"))event.preventDefault();},{passive:false,capture:true});
    }
    function rectObject(rect){return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height};}
    function updatePosition(){
      cancelAnimationFrame(positionFrame);
      positionFrame=requestAnimationFrame(()=>{
        if(!active||!target||!visible(target))return;
        const targetRect=target.getBoundingClientRect(),padding=7;
        const ring={left:clamp(targetRect.left-padding,4,innerWidth-8),top:clamp(targetRect.top-padding,4,innerHeight-8),right:clamp(targetRect.right+padding,8,innerWidth-4),bottom:clamp(targetRect.bottom+padding,8,innerHeight-4)};
        focus.style.left=`${ring.left}px`;focus.style.top=`${ring.top}px`;focus.style.width=`${Math.max(8,ring.right-ring.left)}px`;focus.style.height=`${Math.max(8,ring.bottom-ring.top)}px`;
        card.style.left="0px";card.style.top="0px";
        const cardRect=card.getBoundingClientRect();
        const placement=computePlacement(rectObject(targetRect),{width:cardRect.width,height:cardRect.height},{width:innerWidth,height:innerHeight});
        card.style.left=`${placement.left}px`;card.style.top=`${placement.top}px`;card.dataset.side=placement.side;
        const finalCard=card.getBoundingClientRect(),targetX=clamp(targetRect.left+targetRect.width/2,8,innerWidth-8),targetY=clamp(targetRect.top+targetRect.height/2,8,innerHeight-8);
        let startX,startY;
        if(placement.side==="right"){startX=finalCard.left;startY=clamp(targetY,finalCard.top+18,finalCard.bottom-18);}
        else if(placement.side==="left"){startX=finalCard.right;startY=clamp(targetY,finalCard.top+18,finalCard.bottom-18);}
        else if(placement.side==="bottom"){startX=clamp(targetX,finalCard.left+18,finalCard.right-18);startY=finalCard.top;}
        else{startX=clamp(targetX,finalCard.left+18,finalCard.right-18);startY=finalCard.bottom;}
        const bendX=(startX+targetX)/2,bendY=(startY+targetY)/2+(placement.side==="left"||placement.side==="right"?Math.sign(targetY-startY||1)*18:0);
        arrow.querySelector(".guided-tour-arrow-path").setAttribute("d",`M ${startX} ${startY} Q ${bendX} ${bendY} ${targetX} ${targetY}`);
        arrow.querySelector(".guided-tour-arrow-dot").setAttribute("cx",String(startX));
        arrow.querySelector(".guided-tour-arrow-dot").setAttribute("cy",String(startY));
      });
    }
    async function show(requestedIndex){
      if(!active)return false;
      const next=findAvailable(requestedIndex,requestedIndex<index?-1:1);
      if(next<0)return false;
      index=next;
      const step=steps[index];
      if(step.before)await step.before();
      target=resolveTarget(step);
      if(!target){
        const fallback=findAvailable(index+1,1);
        if(fallback<0)return false;
        return show(fallback);
      }
      target.scrollIntoView?.({block:"nearest",inline:"nearest",behavior:"instant"});
      target.classList.add("guided-tour-target");
      const groups=[...new Set(steps.map(item=>item.groupId))],within=groupStepCount(step);
      groupLabel.textContent=`Тема ${step.groupIndex+1} из ${groups.length} · ${step.groupTitle}`;
      title.textContent=step.title;
      description.textContent=step.description;
      counter.textContent=`Шаг ${within.position} из ${within.total}`;
      progressBar.style.width=`${Math.round(((index+1)/steps.length)*100)}%`;
      backButton.disabled=findAvailable(index-1,-1)<0;
      const following=findAvailable(index+1,1);
      nextButton.textContent=following<0?"Готово":"Далее";
      nextButton.dataset.finish=String(following<0);
      nextGroupButton.hidden=nextGroupIndex(steps,index,1,available)<0;
      writeProgress({lastStepId:step.id,completed:false});
      resizeObserver?.disconnect();
      resizeObserver=new ResizeObserver(updatePosition);
      resizeObserver.observe(target);resizeObserver.observe(card);
      updatePosition();
      card.focus({preventScroll:true});
      return true;
    }
    async function move(direction){
      if(!active)return;
      target?.classList.remove("guided-tour-target");
      const next=findAvailable(index+direction,direction);
      if(next<0&&direction>0){writeProgress({lastStepId:steps[index]?.id||null,completed:true});close({keepProgress:true});return;}
      if(next>=0)await show(next);
    }
    async function moveGroup(){
      if(!active)return;
      const next=nextGroupIndex(steps,index,1,available);
      if(next<0)return;
      target?.classList.remove("guided-tour-target");
      await show(next);
    }
    async function start(requestedContext){
      ensureDom();
      if(active)close({keepProgress:true});
      context=requestedContext||resolveContext();
      steps=flattenGroups(tours[context]||[]);
      if(!steps.length)return false;
      const saved=readProgress().contexts[context]||{};
      const savedIndex=saved.completed?-1:steps.findIndex(step=>step.id===saved.lastStepId);
      const activeDialog=document.querySelector("dialog[open]");
      (activeDialog||document.body).append(root);
      index=-1;active=true;root.hidden=false;
      if(typeof root.showPopover==="function"){try{root.showPopover()}catch{}}
      root.dataset.context=context;document.documentElement.dataset.guidedTour="active";
      addEventListener("resize",updatePosition);document.addEventListener("scroll",updatePosition,true);
      const opened=await show(savedIndex>=0?savedIndex:0);
      if(!opened)close({keepProgress:true});
      return opened;
    }
    function close({keepProgress=false}={}){
      if(!active)return;
      if(!keepProgress&&steps[index])writeProgress({lastStepId:steps[index].id,completed:false});
      active=false;target?.classList.remove("guided-tour-target");target=null;
      resizeObserver?.disconnect();resizeObserver=null;cancelAnimationFrame(positionFrame);
      removeEventListener("resize",updatePosition);document.removeEventListener("scroll",updatePosition,true);
      if(typeof root?.hidePopover==="function"){try{root.hidePopover()}catch{}}
      if(root)root.hidden=true;
      delete document.documentElement.dataset.guidedTour;
    }
    function reset(requestedContext){
      const key=requestedContext||resolveContext(),progress=readProgress();
      delete progress.contexts[key];
      try{localStorage.setItem(storageKey,JSON.stringify(progress));}catch(_){}
    }
    function onKeydown(event){
      if(!active)return;
      if(event.key==="Escape"){event.preventDefault();close();}
      else if(event.key==="ArrowRight"){event.preventDefault();move(1);}
      else if(event.key==="ArrowLeft"){event.preventDefault();move(-1);}
    }
    document.addEventListener("keydown",onKeydown,true);
    return {start,close,reset,isActive:()=>active,current:()=>({context,index,step:steps[index]||null}),readProgress};
  }

  return {create,computePlacement,flattenGroups,normalizeProgress,nextGroupIndex};
});
