"use strict";
const {invariant}=require('../multi-project/errors');
const MAX_PIXELS=16*1024*1024,MAX_BYTES=32*1024*1024;
const valid=(ok,message)=>invariant(ok,'CONTENT_IMPORT_IMAGE_INVALID',message);
function dimensions(container,width,height){valid(Number.isSafeInteger(width)&&width>0&&Number.isSafeInteger(height)&&height>0&&width<=MAX_PIXELS&&height<=MAX_PIXELS&&width*height<=MAX_PIXELS,'Image dimensions exceed the bounded native pixel budget.');return {container,width,height};}
// Header preflight only, never a successful decoder/semantic verdict.
// PNG: https://www.w3.org/TR/png-3/#11IHDR
// JPEG: https://www.w3.org/Graphics/JPEG/itu-t81.pdf (B.2.2)
// WebP: https://www.rfc-editor.org/rfc/rfc9649.html (2.4-2.7, 3)
function imagePreflight(bytes){
 valid(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=MAX_BYTES,'Image bytes exceed the bounded native decoder input.');
 if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))){
  let offset=8,size=null,idat=false,ended=false,chunks=0;
  while(offset<bytes.length){valid(offset+12<=bytes.length&&++chunks<=4096,'PNG chunk header is truncated or excessive.');const length=bytes.readUInt32BE(offset),kind=bytes.toString('ascii',offset+4,offset+8),end=offset+12+length;valid(length<=MAX_BYTES&&end<=bytes.length,'PNG chunk exceeds input bytes.');
   invariant(!['acTL','fcTL','fdAT'].includes(kind),'CONTENT_IMPORT_IMAGE_UNSUPPORTED','Animated PNG is not a bounded still-image input.');
   if(!size){valid(kind==='IHDR'&&length===13,'PNG requires its first exact IHDR.');size=dimensions('png',bytes.readUInt32BE(offset+8),bytes.readUInt32BE(offset+12));valid(bytes[offset+18]===0&&bytes[offset+19]===0&&bytes[offset+20]<=1,'PNG compression/filter/interlace is unsupported.');}
   else valid(kind!=='IHDR','PNG repeats its dimension header.');
   if(kind==='IDAT')idat=true;if(kind==='IEND'){valid(length===0&&end===bytes.length,'PNG ending or trailing data is invalid.');ended=true;}offset=end;
  }
  valid(size&&idat&&ended,'PNG is missing image data or ending.');return size;
 }
 if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255){
  let offset=2,size=null,segments=0;
  while(offset<bytes.length){valid(bytes[offset]===255&&++segments<=4096,'JPEG marker stream is invalid.');while(bytes[offset]===255)offset++;valid(offset<bytes.length,'JPEG marker truncated.');const marker=bytes[offset++];if(marker===217)break;if(marker===1||marker>=208&&marker<=215)continue;valid(offset+2<=bytes.length,'JPEG segment length missing.');const length=bytes.readUInt16BE(offset),end=offset+length;valid(length>=2&&end<=bytes.length,'JPEG segment truncated.');
   if(marker>=192&&marker<=207&&![196,200,204].includes(marker)){invariant([192,193,194].includes(marker),'CONTENT_IMPORT_IMAGE_UNSUPPORTED','JPEG frame mode is not a supported still-image input.');valid(!size&&length>=8&&bytes[offset+2]===8&&[1,3,4].includes(bytes[offset+7])&&length===8+3*bytes[offset+7],'JPEG frame header is invalid or repeated.');size=dimensions('jpeg',bytes.readUInt16BE(offset+5),bytes.readUInt16BE(offset+3));}
   if(marker===218){valid(size,'JPEG scan has no bounded frame.');valid(bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217,'JPEG is missing its final marker.');return size;}offset=end;
  }
  valid(false,'JPEG has no supported encoded scan.');
 }
 if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'){
  valid(bytes.readUInt32LE(4)+8===bytes.length,'WebP RIFF size differs from actual bytes.');let offset=12,canvas=null,frame=null,chunks=0;
  while(offset<bytes.length){valid(offset+8<=bytes.length&&++chunks<=4096,'WebP chunk header invalid.');const kind=bytes.toString('ascii',offset,offset+4),length=bytes.readUInt32LE(offset+4),start=offset+8,end=start+length+(length&1);valid(length<=MAX_BYTES&&end<=bytes.length,'WebP chunk exceeds actual bytes.');if(length&1)valid(bytes[end-1]===0,'WebP padding is invalid.');invariant(!['ANIM','ANMF'].includes(kind),'CONTENT_IMPORT_IMAGE_UNSUPPORTED','Animated WebP is not a bounded still-image input.');
   if(kind==='VP8X'){valid(offset===12&&!canvas&&length===10,'WebP extended header invalid.');invariant(!(bytes[start]&2),'CONTENT_IMPORT_IMAGE_UNSUPPORTED','Animated WebP input is not provided.');canvas=dimensions('webp',bytes.readUIntLE(start+4,3)+1,bytes.readUIntLE(start+7,3)+1);}
   if(kind==='VP8L'){valid(!frame&&length>=5&&bytes[start]===47,'WebP lossless header invalid.');const packed=bytes.readUInt32LE(start+1);valid(packed>>>29===0,'WebP lossless version unsupported.');frame=dimensions('webp',(packed&16383)+1,((packed>>>14)&16383)+1);}
   if(kind==='VP8 '){valid(!frame&&length>=10&&!(bytes[start]&1)&&bytes[start+3]===157&&bytes[start+4]===1&&bytes[start+5]===42,'WebP lossy frame header invalid.');frame=dimensions('webp',bytes.readUInt16LE(start+6)&16383,bytes.readUInt16LE(start+8)&16383);}offset=end;
  }
  valid(frame&&(!canvas||frame.width===canvas.width&&frame.height===canvas.height),'WebP encoded frame/canvas dimensions differ.');return canvas||frame;
 }
 invariant(false,'CONTENT_IMPORT_IMAGE_UNSUPPORTED','Bounded still-image preflight currently supports PNG/JPEG/WebP; other containers remain owned without a format pass.');
}
module.exports={imagePreflight,MAX_PIXELS,MAX_BYTES};
