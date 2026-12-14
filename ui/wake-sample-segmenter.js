(function(global){
 "use strict";
 // Fixed 10 ms frames make boundaries independent of browser audio chunk sizes.
 class WakeSampleSegmenter{
  constructor({onSample=()=>{},onReject=()=>{},limit=5}={}){Object.assign(this,{onSample,onReject,limit});this.pending=[];this.ring=[];this.frames=[];this.active=false;this.quiet=0;this.voiced=0;this.count=0;this.noise=.001;}
  push(input){
   this.pending.push(...input);
   while(this.pending.length>=160&&this.count<this.limit){const frame=Float32Array.from(this.pending.splice(0,160));let energy=0;for(const value of frame)energy+=value*value;const rms=Math.sqrt(energy/160),speech=rms>Math.max(.008,this.noise*3);
    if(!this.active&&!speech)this.noise=.98*this.noise+.02*Math.min(rms,.004);
    if(!this.active){this.ring.push(frame);if(this.ring.length>20)this.ring.shift();if(!speech)continue;this.active=true;this.frames=this.ring.slice();this.ring=[];this.quiet=0;this.voiced=0;}
    else this.frames.push(frame);
    if(speech){this.quiet=0;this.voiced++;}else this.quiet++;
    if(this.quiet>=75)this.finish();
    else if(this.frames.length>330){this.onReject("Фраза слишком длинная или без паузы. Повторите короткое обращение отдельно.");this.active=false;this.frames=[];this.ring=[];this.voiced=this.quiet=0;}
   }
   if(this.count>=this.limit)this.pending=[];
  }
  finish(){
   if(!this.active)return;
   const frames=this.frames.slice(0,Math.max(0,this.frames.length-this.quiet+20));
   this.active=false;this.frames=[];this.ring=[];
   if(this.voiced<15){this.voiced=this.quiet=0;return;}
   const result=new Float32Array(frames.length*160);frames.forEach((frame,i)=>result.set(frame,i*160));
   this.count++;this.voiced=this.quiet=0;this.onSample(result);
  }
  stop(){if(this.active){if(this.quiet<20){this.onReject("Последняя фраза не закончилась. Повторите её с паузой.");this.active=false;}else this.finish();}this.pending=[];}
 }
 if(typeof module!=="undefined")module.exports={WakeSampleSegmenter};else global.WakeSampleSegmenter=WakeSampleSegmenter;
})(typeof window!=="undefined"?window:globalThis);
