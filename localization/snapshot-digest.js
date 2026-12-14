'use strict';
const crypto=require('node:crypto');
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const digest=value=>'sha256:'+crypto.createHash('sha256').update(JSON.stringify(canonical(value)),'utf8').digest('hex');
module.exports={canonical,digest};
