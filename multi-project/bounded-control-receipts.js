'use strict';
const {invariant}=require('./errors');
// Called only while an owner commits a NEW explicit control. Passive reads and
// accepted replays never prune or repair history. Native owners keep their
// own receipt schema, CAS, locks and latest-intent authority.
function retainNativeControlReceipts(history){
 invariant(Array.isArray(history)&&history.length>0&&history.length<=65,'EXECUTION_CONTROL_UNAVAILABLE','Invalid native control receipt history.');
 const retained=history.slice(-64);
 while(retained.length>1&&Buffer.byteLength(JSON.stringify(retained),'utf8')>65536)retained.shift();
 invariant(Buffer.byteLength(JSON.stringify(retained),'utf8')<=65536,'READ_LIMIT','The current native control receipt exceeds its retained byte bound.');
 return retained;
}
module.exports={retainNativeControlReceipts};
