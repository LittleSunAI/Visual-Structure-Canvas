"use strict";
const path=require('node:path'),{invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),{fingerprint}=require('./contracts'),{fingerprintMedia}=require('./media-fingerprint');

// A catalog address for a selected, actually hashed source. This is neither a
// copied asset nor decoded/semantic media review and grants no source write.
async function resolveDiscoveredMedia({sourceRoot,capture,descriptor,validate,signal=null}){
 invariant(path.isAbsolute(sourceRoot||'')&&typeof validate==='function'&&descriptor&&Object.keys(descriptor).every(key=>['path','type','title'].includes(key))&&typeof descriptor.path==='string'&&['image','audio','video'].includes(descriptor.type),'CONTENT_MEDIA_FINDING_INVALID','A media finding needs only its captured path, selected type and optional title.');
 invariant(capture?.index?.schemaVersion==='ContentMechanicalIndex.v1'&&capture.index.scopeKey===fingerprint(physicalPath(sourceRoot))&&capture.index.analysisTypes.includes(descriptor.type),'CONTENT_MEDIA_FINDING_INVALID','Media finding belongs to another source or an unselected type.');
 const candidates=capture.index.resources.filter(file=>file.path===descriptor.path&&file.contentType===descriptor.type);
 invariant(candidates.length===1,'CONTENT_MEDIA_FINDING_INVALID','Only one exact selected mechanical candidate can become a media address.');
 const fact=candidates[0];
 invariant(fact.hashAvailable===true&&/^[a-f0-9]{64}$/u.test(fact.sha256||'')&&Number.isSafeInteger(fact.byteLength)&&fact.byteLength>=0,'CONTENT_MEDIA_FINDING_UNAVAILABLE','A filename or unavailable hash cannot become a verified media source.');
 const actual=await fingerprintMedia({sourceRoot,relativePath:descriptor.path,contentType:descriptor.type,validate,signal});
 invariant(actual.hashAvailable===true&&actual.sha256===fact.sha256&&actual.byteLength===fact.byteLength,'CONTENT_SOURCE_CHANGED','Media source no longer matches the captured bytes.');
 const title=descriptor.title===undefined?path.posix.basename(descriptor.path):descriptor.title;
 invariant(typeof title==='string'&&title.trim()&&title.length<=300,'CONTENT_MEDIA_FINDING_INVALID','Media title must be bounded text.');
 const locator={kind:'file'},sourceVersion=`sha256:${fact.sha256}`,materialId=`cm-${fingerprint({scopeKey:capture.index.scopeKey,path:descriptor.path,locator,type:descriptor.type}).slice(7,47)}`;
 return {materialId,type:descriptor.type,title,sourceVersion,source:{relativePath:descriptor.path,hash:sourceVersion,locator},measurements:{bytes:fact.byteLength},scope:{kind:'material',materialId,sourceVersion},checks:{binaryHashesVerified:true,formatValidated:false,semanticReviewed:false,actualDisplayChecked:false}};
}
module.exports={resolveDiscoveredMedia};
