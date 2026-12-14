"use strict";
const DEFAULT_LIMITS=Object.freeze({queueRecords:4096,recordBytes:16384,segmentBytes:4194304,totalBytes:268435456,retentionDays:14,messageChars:2048,fields:32,depth:4});
const MINIMUM={queueRecords:1,recordBytes:512,segmentBytes:1024,totalBytes:2048,retentionDays:1,messageChars:32,fields:1,depth:1};
function normalizeLimits(input={}){const result={};for(const [key,maximum] of Object.entries(DEFAULT_LIMITS)){const value=Number(input?.[key]);result[key]=Number.isFinite(value)&&value>0?Math.min(maximum,Math.max(MINIMUM[key],Math.trunc(value))):maximum;}result.segmentBytes=Math.min(result.segmentBytes,result.totalBytes);result.recordBytes=Math.min(result.recordBytes,result.segmentBytes);return result;}
module.exports={DEFAULT_LIMITS,normalizeLimits};
