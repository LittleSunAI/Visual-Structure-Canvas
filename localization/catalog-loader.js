'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {assertLocale,localeError}=require('./locale-contract');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const limits=require('./catalog-limits');
const DOMAINS=Object.freeze(['core','help']),FORBIDDEN=new Set(['__proto__','constructor','prototype']);
function readResource(file,maxBytes){const fd=fs.openSync(file,'r');try{const size=fs.fstatSync(fd);if(!size.isFile()||size.size>maxBytes)throw localeError('LOCALE_CATALOG_INVALID','Locale resource exceeds its byte budget.');const bytes=Buffer.alloc(maxBytes+1);let length=0;while(length<bytes.length){const n=fs.readSync(fd,bytes,length,bytes.length-length,null);if(!n)break;length+=n;}if(length>maxBytes)throw localeError('LOCALE_CATALOG_INVALID','Locale resource exceeds its byte budget.');return bytes.subarray(0,length);}finally{fs.closeSync(fd);}}
class CatalogLoader{
 constructor({root=path.resolve(__dirname,'..')}={}){
  this.root=root;this.cache=new Map();
  try{this.manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readResource(path.join(root,'localization/catalog-manifest.json'),limits.manifestBytes)));
   if(![1,2].includes(this.manifest.schemaVersion)||typeof this.manifest.catalogVersion!=='string'||!Array.isArray(this.manifest.keys)||this.manifest.keys.length>limits.maxKeys||this.manifest.keys.some(k=>typeof k!=='string'||!/^[-\w.]+$/.test(k)||FORBIDDEN.has(k))||new Set(this.manifest.keys).size!==this.manifest.keys.length||!this.manifest.resources)throw localeError('LOCALE_CATALOG_INVALID','Invalid catalog manifest.');
   if(this.manifest.schemaVersion===2&&JSON.stringify(this.manifest.domains)!==JSON.stringify(DOMAINS))throw localeError('LOCALE_CATALOG_INVALID','Unsupported locale domains.');
  }catch(error){this.diagnostic='LOCALE_CATALOG_INVALID';this.manifest={schemaVersion:1,catalogVersion:'unavailable',keys:[],resources:{}};}
 }
 load(locale){
  assertLocale(locale);if(this.diagnostic)throw localeError(this.diagnostic,'Locale manifest is unavailable; original Russian interface retained.');if(this.cache.has(locale))return this.cache.get(locale);
  const resource=this.manifest.resources[locale],domains=this.manifest.schemaVersion===1?['core']:DOMAINS,data={};
  if(!resource||this.manifest.schemaVersion===2&&Object.keys(resource).sort().join('\0')!==[...DOMAINS].sort().join('\0'))throw localeError('LOCALE_CATALOG_INVALID','Invalid locale resources.');
  for(const domain of domains){
   const part=this.manifest.schemaVersion===1?resource:resource[domain];
   if(!part||part.path!==`locales/${locale}/${domain}.json`||!/^[a-f0-9]{64}$/.test(part.sha256))throw localeError('LOCALE_CATALOG_INVALID','Invalid locale resource.');
   const bytes=readResource(path.join(this.root,part.path),limits.domainBytes);if(sha(bytes)!==part.sha256)throw localeError('LOCALE_CATALOG_INVALID','Locale catalog checksum mismatch.');
   const values=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
   if(!values||Array.isArray(values)||typeof values!=='object'||Object.keys(values).some(k=>!/^[-\w.]+$/.test(k)||FORBIDDEN.has(k)||typeof values[k]!=='string'||Object.hasOwn(data,k)||this.manifest.schemaVersion===2&&(k.startsWith('help.')!==(domain==='help'))))throw localeError('LOCALE_CATALOG_INVALID','Invalid locale domain entries.');
   Object.assign(data,values);
  }
  if(Object.keys(data).sort().join('\0')!==this.manifest.keys.join('\0'))throw localeError('LOCALE_CATALOG_INVALID','Invalid locale catalog entries.');
  const result=Object.freeze(data);this.cache.set(locale,result);return result;
 }
}
module.exports={CatalogLoader};
