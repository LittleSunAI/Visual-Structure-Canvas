"use strict";
const {invariant}=require('../multi-project/errors'),{imagePreflight}=require('./image-preflight');
async function inspectNativeImage(bytes,{preview=false}={}){
 const before=imagePreflight(bytes),native=require('electron').nativeImage;invariant(native?.createFromBuffer,'CONTENT_IMPORT_IMAGE_DECODER_UNAVAILABLE','Native image decoder is not available in this runtime.');
 if(before.container==='webp')return require('./chromium-image-inspection').inspectChromiumWebP(bytes,before,{preview});
 const image=native.createFromBuffer(bytes),size=image.getSize();invariant(!image.isEmpty()&&size.width>0&&size.height>0&&size.width*size.height===before.width*before.height,'CONTENT_IMPORT_IMAGE_INVALID','Image did not decode to its preflight bounded pixels.');
 return {container:before.container,width:size.width,height:size.height,...(preview?{mime:'image/png',dataUrl:image.toDataURL()}:{})};
}
module.exports={inspectNativeImage};
