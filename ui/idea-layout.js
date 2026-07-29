(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.IdeaLayout=api;
})(typeof window!=="undefined"?window:globalThis,function(){
  const DEFAULTS={
    gridSize:24,
    gridOffset:.5,
    horizontalGap:24,
    verticalGap:24,
    collapsedHeight:52,
    separation:8,
    maxSearchRings:160
  };
  const number=(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback;
  const snap=(value,options)=>Math.round((value-options.gridOffset)/options.gridSize)*options.gridSize+options.gridOffset;
  const compareVisual=(left,right)=>left.y-right.y||left.x-right.x||left.index-right.index||String(left.id).localeCompare(String(right.id));
  const boxFor=(item,position,cellHeight)=>({
    left:position.x,
    top:position.y,
    right:position.x+item.width,
    bottom:position.y+cellHeight
  });
  const intersects=(left,right,padding=0)=>(
    left.left<right.right+padding
    &&left.right+padding>right.left
    &&left.top<right.bottom+padding
    &&left.bottom+padding>right.top
  );
  const boundsFor=(items,positions,cellHeight)=>{
    if(!items.length)return {left:0,top:0,right:0,bottom:0,width:0,height:0};
    const boxes=items.map(item=>{
      const position=positions.get(item.id);
      return {left:position.x,top:position.y,right:position.x+item.width,bottom:position.y+cellHeight};
    });
    const left=Math.min(...boxes.map(box=>box.left)),top=Math.min(...boxes.map(box=>box.top)),right=Math.max(...boxes.map(box=>box.right)),bottom=Math.max(...boxes.map(box=>box.bottom));
    return {left,top,right,bottom,width:right-left,height:bottom-top};
  };
  function arrangeIdeaCapsules(input={},settings={}){
    const options={...DEFAULTS,...settings};
    const nodes=(input.nodes||[])
      .map((node,index)=>({
        id:String(node.id||""),
        x:number(node.x),
        y:number(node.y),
        width:Math.max(40,number(node.width,node.compact?116:336)),
        index
      }))
      .filter(node=>node.id)
      .sort(compareVisual);
    if(!nodes.length)return {positions:[],moved:0,components:0,skippedLocked:0,columns:0,rows:0,bounds:{left:0,top:0,right:0,bottom:0,width:0,height:0}};

    const cellHeight=Math.max(32,number(options.collapsedHeight,52));
    const positions=new Map(nodes.map(node=>[node.id,{x:node.x,y:node.y}]));
    const anchored=[];
    const displaced=[];
    for(const node of nodes){
      const position=positions.get(node.id);
      const box=boxFor(node,position,cellHeight);
      if(anchored.some(other=>intersects(
        box,
        boxFor(other,positions.get(other.id),cellHeight)
      )))displaced.push(node);
      else anchored.push(node);
    }

    const gridSize=Math.max(1,number(options.gridSize,24));
    const separation=Math.max(0,number(options.separation,8));
    const maxSearchRings=Math.max(8,Math.floor(number(options.maxSearchRings,160)));
    const isFree=(node,candidate)=>nodes.every(other=>(
      other.id===node.id
      ||!intersects(
        boxFor(node,candidate,cellHeight),
        boxFor(other,positions.get(other.id),cellHeight),
        separation
      )
    ));
    const nearestFreePosition=node=>{
      const candidatesForRing=ring=>{
        const candidates=[];
        for(let dx=-ring;dx<=ring;dx++){
          for(let dy=-ring;dy<=ring;dy++){
            if(Math.max(Math.abs(dx),Math.abs(dy))!==ring)continue;
            const candidate={
              x:snap(node.x+dx*gridSize,options),
              y:snap(node.y+dy*gridSize,options)
            };
            candidates.push({
              ...candidate,
              distance:(candidate.x-node.x)**2+(candidate.y-node.y)**2,
              upward:candidate.y<node.y?1:0,
              leftward:candidate.x<node.x?1:0
            });
          }
        }
        return candidates.sort((left,right)=>
          left.distance-right.distance
          ||left.upward-right.upward
          ||left.leftward-right.leftward
          ||left.y-right.y
          ||left.x-right.x
        );
      };
      for(let ring=0;ring<=maxSearchRings;ring++){
        const candidate=candidatesForRing(ring).find(item=>isFree(node,item));
        if(candidate)return {x:candidate.x,y:candidate.y};
      }
      const right=Math.max(...nodes.map(other=>{
        const position=positions.get(other.id);
        return position.x+other.width;
      }));
      return {
        x:snap(right+Math.max(gridSize,separation),options),
        y:snap(node.y,options)
      };
    };

    for(const node of displaced)positions.set(node.id,nearestFreePosition(node));
    const movedIds=displaced.filter(node=>{
      const position=positions.get(node.id);
      return Math.abs(position.x-node.x)>.1||Math.abs(position.y-node.y)>.1;
    }).map(node=>node.id);
    const columns=new Set(nodes.map(node=>positions.get(node.id).x)).size;
    const rows=new Set(nodes.map(node=>positions.get(node.id).y)).size;
    return {
      positions:[...nodes]
        .sort((left,right)=>left.index-right.index)
        .map(node=>({id:node.id,...positions.get(node.id)})),
      moved:movedIds.length,
      movedIds,
      components:1,
      skippedLocked:0,
      columns,
      rows,
      bounds:boundsFor(nodes,positions,cellHeight)
    };
  }
  return {arrangeIdeaCapsules};
});
