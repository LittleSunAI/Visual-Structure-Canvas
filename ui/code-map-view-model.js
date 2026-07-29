(function exposeCodeMapViewModel(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.CodeMapViewModel=api;
})(typeof globalThis!=="undefined"?globalThis:this,function createCodeMapViewModel(){
  "use strict";

  function normaliseExpandedByDepth(value){
    const result=new Map([[0,"project"]]);
    const entries=value instanceof Map?[...value.entries()]:Object.entries(value||{});
    for(const [rawDepth,id] of entries){
      const depth=Number(rawDepth);
      if(Number.isInteger(depth)&&depth>=0&&typeof id==="string"&&id)result.set(depth,id);
    }
    result.set(0,"project");
    return result;
  }

  function expandSingle(value,nodeId,depth){
    const result=normaliseExpandedByDepth(value);
    for(const key of [...result.keys()])if(key>=depth)result.delete(key);
    result.set(0,"project");
    result.set(depth,nodeId);
    return result;
  }

  function collapseSingle(value,depth){
    const result=normaliseExpandedByDepth(value);
    for(const key of [...result.keys()])if(key>=depth)result.delete(key);
    result.set(0,"project");
    return result;
  }

  function expandedIds(value){return new Set(normaliseExpandedByDepth(value).values());}

  function normalisePath(value){
    const result=[];
    for(const id of Array.isArray(value)?value:[]){
      if(typeof id!=="string"||!id||result.at(-1)===id)continue;
      result.push(id);
    }
    if(result[0]!=="project")result.unshift("project");
    return result;
  }

  function commonPathLength(left,right){
    const a=normalisePath(left),b=normalisePath(right);
    let index=0;
    while(index<a.length&&index<b.length&&a[index]===b[index])index++;
    return index;
  }

  function folderPathIds(pathValue){
    const parts=String(pathValue||"").replace(/\\/g,"/").split("/").filter(Boolean);
    if(parts.length)parts.pop();
    const result=[];let current="";
    for(const part of parts){current=current?`${current}/${part}`:part;result.push(`folder:${current}`);}
    return result;
  }

  function folderTargetPathIds(pathValue){
    const parts=String(pathValue||"").replace(/\\/g,"/").split("/").filter(Boolean);
    const result=[];let current="";
    for(const part of parts){current=current?`${current}/${part}`:part;result.push(`folder:${current}`);}
    return result;
  }

  function structuralPath({targetId="",targetPath="",files=[],symbols=[]}={}){
    const fileById=new Map(),fileByPath=new Map(),symbolById=new Map();
    for(const file of files||[]){if(file?.id)fileById.set(file.id,file);if(file?.path)fileByPath.set(file.path,file);}
    for(const symbol of symbols||[])if(symbol?.id)symbolById.set(symbol.id,symbol);
    const rawId=String(targetId||""),rawPath=String(targetPath||"").replace(/\\/g,"/");
    if(!rawId&&rawPath){
      const file=fileByPath.get(rawPath);
      return file?["project",...folderPathIds(file.path),file.id]:["project",...folderTargetPathIds(rawPath)];
    }
    if(!rawId||rawId==="project")return ["project"];
    if(rawId.startsWith("folder:"))return ["project",...folderTargetPathIds(rawId.slice("folder:".length))];
    const file=fileById.get(rawId)||fileByPath.get(rawId)||fileByPath.get(rawId.replace(/^file:/,""));
    if(file)return ["project",...folderPathIds(file.path),file.id];
    const target=symbolById.get(rawId);
    if(!target)return ["project"];
    const owner=fileById.get(target.fileId)||fileByPath.get(target.filePath);
    const parents=[],seen=new Set([target.id]);let current=target;
    while(current?.parentId&&symbolById.has(current.parentId)&&!seen.has(current.parentId)){
      current=symbolById.get(current.parentId);seen.add(current.id);parents.push(current.id);
    }
    const result=["project"];
    if(owner){result.push(...folderPathIds(owner.path),owner.id);}
    result.push(...parents.reverse(),target.id);
    return normalisePath(result);
  }

  function callIndexes(edges=[]){
    const callsFrom=new Map(),callsTo=new Map();
    const add=(map,key,value)=>{if(!map.has(key))map.set(key,[]);if(!map.get(key).includes(value))map.get(key).push(value);};
    for(const edge of edges||[]){
      if(edge?.type!=="calls"||!edge.from||!edge.to)continue;
      add(callsFrom,edge.from,edge.to);add(callsTo,edge.to,edge.from);
    }
    return {callsFrom,callsTo};
  }

  function visibleCallNeighbors({sourceId,direction="outgoing",callsFrom=new Map(),callsTo=new Map(),symbolsById=new Map(),isVisible=()=>true,maxTraversal=2000}={}){
    const graph=direction==="incoming"?callsTo:callsFrom;
    const queue=(graph.get(sourceId)||[]).map(id=>({id,skipped:[]})),visitedDepth=new Map(),found=new Map();
    while(queue.length&&visitedDepth.size<maxTraversal){
      const current=queue.shift(),depth=current.skipped.length,previousDepth=visitedDepth.get(current.id);
      if(previousDepth!==undefined&&previousDepth<=depth)continue;visitedDepth.set(current.id,depth);
      const symbol=symbolsById.get(current.id);
      if(symbol&&isVisible(symbol)){
        const previous=found.get(symbol.id);
        if(!previous||current.skipped.length<previous.skippedIds.length)found.set(symbol.id,{id:symbol.id,symbol,skippedIds:current.skipped.slice(),indirect:current.skipped.length>0});
        continue;
      }
      const skipped=symbol?[...current.skipped,current.id]:current.skipped;
      for(const next of graph.get(current.id)||[])queue.push({id:next,skipped});
    }
    return [...found.values()];
  }

  return {
    normaliseExpandedByDepth,
    expandSingle,
    collapseSingle,
    expandedIds,
    normalisePath,
    commonPathLength,
    folderPathIds,
    folderTargetPathIds,
    structuralPath,
    callIndexes,
    visibleCallNeighbors
  };
});
