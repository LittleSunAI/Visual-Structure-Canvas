"use strict";
((root,factory)=>{if(typeof module==="object"&&module.exports)module.exports=factory();else root.ProjectCheckMethodFields=factory();})(typeof window!=="undefined"?window:globalThis,()=>{
  const esc=value=>String(value??"").replace(/[&<>"']/gu,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const lines=value=>String(value||"").split(/\r?\n/u).map(item=>item.trim()).filter(Boolean);
  function argumentsFrom(executable,value){return executable? [String(executable),...(String(value||"")===""?[]:String(value).split(/\r?\n/u))]:[];}
  function formatPairs(value={}){return Object.entries(value).map(([key,item])=>`${key}: ${typeof item==="string"?item:JSON.stringify(item)}`).join("\n");}
  const fieldError=(methodCaption,message,methodCaptionArgs={})=>Object.assign(new Error(message),{methodCaption,methodCaptionArgs});
  function pairsFrom(value,original={}){
    const result={};for(const line of lines(value)){const index=line.indexOf(":");if(index<1)throw fieldError("nameValueRequired","Укажите имя и значение через двоеточие.");const key=line.slice(0,index).trim(),body=line.slice(index+1).trim();if(Object.hasOwn(result,key))throw fieldError("duplicateParameter",`Повторное имя: ${key}`,{name:key});if(["__proto__","constructor","prototype"].includes(key))throw fieldError("invalidParameter","Недопустимое имя параметра.");const old=original[key],display=typeof old==="string"?old:JSON.stringify(old);result[key]=body===display?structuredClone(old):body;}return result;
  }
  function formatViewports(value=[]){return value.map(item=>`${item.width} × ${item.height}`).join("\n");}
  function viewportsFrom(value){return lines(value).map(line=>{const match=/^(\d+)\s*[xх×]\s*(\d+)$/iu.exec(line);if(!match||Number(match[1])<1||Number(match[2])<1)throw fieldError("viewportSize","Размер окна: ширина × высота, например 1440 × 900.");return {width:Number(match[1]),height:Number(match[2])};});}
  const caption=(key,text)=>`<span data-check-method-copy="${key}">${esc(text)}</span>`;
  function markup(spec={}){
    const field=(id,title,value,type="text")=>`<label>${caption(spec.method+"."+id,title)}<input type="${type}" data-method-field="${id}" value="${esc(value)}"></label>`,area=(id,title,value)=>`<label>${caption(spec.method+"."+id,title)}<textarea data-method-field="${id}" rows="3">${esc(value)}</textarea></label>`;
    let controls="";
    if(spec.method==="command")controls=field("executable","Исполняемый файл",spec.argv?.[0])+area("arguments","Аргументы · по одному на строку, без кавычек",(spec.argv||[]).slice(1).join("\n"))+field("cwd","Рабочая папка",spec.cwd||".")+field("timeoutMs","Ожидание, мс",spec.timeoutMs||120000,"number");
    if(spec.method==="http")controls=field("url","Адрес",spec.url)+field("httpMethod","Метод",spec.httpMethod||"GET")+area("headers","Заголовки · Имя: значение",formatPairs(spec.headers))+area("body","Тело запроса",spec.body||"")+field("timeoutMs","Ожидание, мс",spec.timeoutMs||30000,"number");
    if(spec.method==="visual")controls=field("htmlPath","Локальная HTML-страница",spec.htmlPath)+field("url","Адрес страницы",spec.url)+area("viewports","Размеры окон · ширина × высота",formatViewports(spec.viewports))+area("states","Состояния · по одному на строку",(spec.states||[]).join("\n"))+area("stateSelectors","Селекторы · состояние: селектор",formatPairs(spec.stateSelectors));
    return `<div class="check-simple-method-fields">${controls}<details><summary>${caption("technicalMethod","Технический шаблон метода")}</summary><label><input type="checkbox" data-method-use-json>${caption("editJson","Править JSON вручную")}</label><textarea data-method-json data-check-method-aria="technicalMethod" aria-label="Технический шаблон метода" rows="8">${esc(JSON.stringify(spec,null,2))}</textarea></details></div>`;
  }
  function read(root,original){
    if(root.querySelector("[data-method-use-json]")?.checked){
      try{return JSON.parse(root.querySelector("[data-method-json]").value);}
      catch(error){throw fieldError("copy.invalidJson",error.message);}
    }
    const value=id=>root.querySelector(`[data-method-field="${id}"]`)?.value||"",next=structuredClone(original);
    if(original.method==="command")Object.assign(next,{argv:argumentsFrom(value("executable"),value("arguments")),cwd:value("cwd")||".",timeoutMs:Number(value("timeoutMs"))||120000});
    if(original.method==="http")Object.assign(next,{url:value("url"),httpMethod:value("httpMethod")||"GET",headers:pairsFrom(value("headers"),original.headers),body:value("body"),timeoutMs:Number(value("timeoutMs"))||30000});
    if(original.method==="visual")Object.assign(next,{htmlPath:value("htmlPath"),url:value("url"),viewports:viewportsFrom(value("viewports")),states:lines(value("states")),stateSelectors:pairsFrom(value("stateSelectors"),original.stateSelectors)});
    return next;
  }
  function checkerRow(original={},index=-1){
    const criterion=typeof original==="string"?{criterionId:original,title:original,method:"static-read"}:original;
    return `<div data-simple-checker-row="${index}"><label>${caption("criterion","Критерий")}<input data-simple-checker-title value="${esc(criterion.title||criterion.criterionId||"")}"></label><label>${caption("checkMethod","Способ")}<select data-simple-checker-method>${[["static-read","Чтение кода"],["command","Команда"],["http","HTTP"],["visual","Визуальная проверка"]].map(([id,title])=>`<option data-check-method-copy="choice.${id}" value="${id}"${(criterion.method||"static-read")===id?" selected":""}>${title}</option>`).join("")}</select></label><label>${caption("successCondition","Что считать успешной проверкой")}<textarea data-simple-checker-condition rows="2">${esc(criterion.passCondition||"")}</textarea></label><button type="button" data-simple-checker-remove>${caption("removeCriterion","Убрать критерий")}</button></div>`;
  }
  function checkerMarkup(criteria=[]){return `<div data-simple-checker-list>${criteria.map(checkerRow).join("")}</div><button type="button" data-simple-checker-add>${caption("addCriterion","Добавить критерий")}</button><details><summary>${caption("technicalCriteria","Технический шаблон критериев")}</summary><label><input type="checkbox" data-simple-checker-use-json>${caption("editJson","Править JSON вручную")}</label><textarea name="checkerCriteria" data-check-method-aria="technicalCriteria" aria-label="Технический шаблон критериев" rows="10">${esc(JSON.stringify(criteria,null,2))}</textarea></details>`;}
  function readChecker(root,original=[]){
    if(root.querySelector("[data-simple-checker-use-json]")?.checked)return JSON.parse(root.querySelector('[name="checkerCriteria"]').value);
    return [...root.querySelectorAll("[data-simple-checker-row]")].map(row=>{
      const index=Number(row.dataset.simpleCheckerRow),source=index>=0?original[index]:null,base=typeof source==="string"?{criterionId:source}:source||{};
      const title=row.querySelector("[data-simple-checker-title]").value.trim(),method=row.querySelector("[data-simple-checker-method]").value,passCondition=row.querySelector("[data-simple-checker-condition]").value.trim();
      if(!title)throw fieldError("criterionRequired","Укажите название критерия.");if(!["static-read","command","http","visual"].includes(method))throw fieldError("methodRequired","Выберите способ проверки.");
      return {...structuredClone(base),criterionId:base.criterionId||`user-criterion-${globalThis.crypto.randomUUID()}`,title,method,...(passCondition?{passCondition}:{})};
    });
  }
  return {markup,read,argumentsFrom,formatPairs,pairsFrom,formatViewports,viewportsFrom,checkerMarkup,checkerRow,readChecker};
});
