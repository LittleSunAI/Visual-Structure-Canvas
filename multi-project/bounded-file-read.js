"use strict";
const {AsyncLocalStorage}=require('node:async_hooks');
const readScope=new AsyncLocalStorage();

// Presentation-only accounting, shared across native owner reads in one request.
// No files, execution state, queues or permissions are owned by this context.
function createNativeReadBudget(maxBytes){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>256*1024*1024)throw new TypeError('Invalid native request byte budget.');
  const state={maxBytes,remaining:maxBytes,bytesRead:0,readCalls:0};
  return {run:operation=>readScope.run([...(readScope.getStore()||[]),state],operation),snapshot:()=>({maxBytes,bytesRead:state.bytesRead,readCalls:state.readCalls})};
}

async function readNativeBytes(handle,buffer,offset,length,position){
  const scopes=readScope.getStore();
  if(!scopes?.length)return handle.read(buffer,offset,length,position);
  const reserved=Math.min(length,...scopes.map(scope=>scope.remaining));
  if(reserved<1)throw Object.assign(new Error('Native presentation request reached its I/O budget.'),{code:'CENTER_READ_LIMIT'});
  for(const scope of scopes){scope.remaining-=reserved;scope.readCalls++;}
  // Reserve before await so concurrent native readers cannot overspend. A failed
  // syscall conservatively keeps its reservation; byte counts include successes.
  const result=await handle.read(buffer,offset,reserved,position);
  for(const scope of scopes){scope.remaining+=reserved-result.bytesRead;scope.bytesRead+=result.bytesRead;}
  // A caller expecting a fixed-position chunk must not mistake a budget-short
  // read for a changed/truncated source. The actual bytes stay charged.
  if(reserved<length&&result.bytesRead===reserved)throw Object.assign(new Error('Native presentation request reached its I/O budget.'),{code:'CENTER_READ_LIMIT'});
  return result;
}

// Byte primitive only: it cannot open paths or grant access. The native owner
// keeps its namespace, handle identity, checksum/schema and close checks.
async function readBoundedBuffer(handle,{maxBytes,signal}={}){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>256*1024*1024)throw new TypeError('Invalid native byte budget.');
  const chunks=[];let position=0;
  while(true){
    signal?.throwIfAborted();
    const buffer=Buffer.alloc(Math.min(256*1024,maxBytes-position+1)),{bytesRead}=await readNativeBytes(handle,buffer,0,buffer.length,position);
    if(!bytesRead)break;position+=bytesRead;
    if(position>maxBytes)throw Object.assign(new Error('Native file exceeds its read budget.'),{code:'READ_LIMIT'});
    chunks.push(buffer.subarray(0,bytesRead));
  }
  return Buffer.concat(chunks);
}

module.exports={readBoundedBuffer,createNativeReadBudget,readNativeBytes};
