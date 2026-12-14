"use strict";

(()=>{
  const clone=value=>JSON.parse(JSON.stringify(value));
  const same=value=>JSON.stringify(value);
  function mergeExternalProjectState({base,local,external}){
    const merged=clone(external),baseNodes=new Map((base?.nodes||[]).map(node=>[String(node.id),node])),localNodes=new Map((local?.nodes||[]).map(node=>[String(node.id),node]));
    let preservedPositions=0;
    for(const node of merged.nodes||[]){
      const baseline=baseNodes.get(String(node.id)),current=localNodes.get(String(node.id));
      if(!baseline||!current)continue;
      if(Number(current.x)!==Number(baseline.x)||Number(current.y)!==Number(baseline.y)){
        node.x=current.x;node.y=current.y;preservedPositions++;
      }
    }
    const preserveCanvas=base?.canvas&&local?.canvas&&same(base.canvas)!==same(local.canvas);
    if(preserveCanvas)merged.canvas=clone(local.canvas);
    return {state:merged,preservedPositions,preservedCanvas:preserveCanvas,changed:preservedPositions>0||preserveCanvas};
  }
  const api={mergeExternalProjectState};
  if(typeof module!=="undefined")module.exports=api;
  if(typeof window!=="undefined")window.ProjectStateMerge=api;
})();
