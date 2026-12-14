"use strict";
((scope,factory)=>{const value=factory();if(typeof module==="object"&&module.exports)module.exports=value;else scope.CanvasContextMenuPosition=value;})(typeof window==="object"?window:globalThis,()=>{
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(n,Math.max(lo,hi)));
  function viewport(value={}){
    const x=Number(value.x??value.offsetLeft)||0,y=Number(value.y??value.offsetTop)||0;
    return {x,y,width:Math.max(1,Number(value.width)||1),height:Math.max(1,Number(value.height)||1)};
  }
  function limits(v,padding=8){v=viewport(v);const gap=Math.min(padding,v.width/4,v.height/4);return {left:v.x+gap,top:v.y+gap,right:v.x+v.width-gap,bottom:v.y+v.height-gap,width:v.width-gap*2,height:v.height-gap*2};}
  function place({point,anchor,parent,size,view,preferred="right",padding=8,gap=2}){
    const b=limits(view,padding),width=Math.min(Math.max(1,size.width),b.width),height=Math.min(Math.max(1,size.height),b.height);
    let x,y,side="right",stacked=false;
    if(anchor&&parent){
      const right=parent.right+gap,left=parent.left-width-gap;
      const fitsRight=right+width<=b.right,fitsLeft=left>=b.left;
      side=preferred==="left"?(fitsLeft?"left":fitsRight?"right":"left"):(fitsRight?"right":fitsLeft?"left":"right");
      if(!fitsRight&&!fitsLeft){side=b.right-parent.right>=parent.left-b.left?"right":"left";stacked=true;}
      x=side==="right"?right:left;y=anchor.top-4;
      if(stacked)x=parent.left;
    }else{
      const px=Number(point?.x)||0,py=Number(point?.y)||0;
      side=px+gap+width<=b.right?"right":"left";x=side==="right"?px+gap:px-width-gap;
      y=py+gap+height<=b.bottom?py+gap:py-height-gap;
    }
    return {left:clamp(x,b.left,b.right-width),top:clamp(y,b.top,b.bottom-height),width,height,maxWidth:b.width,maxHeight:b.height,side,stacked};
  }
  return Object.freeze({place,limits,viewport});
});
