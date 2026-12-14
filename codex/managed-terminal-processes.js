"use strict";
const {readJson,writeJsonAtomic,withLock}=require('../idea-architect/atomic-store');
const {setTimeout:delay}=require('node:timers/promises');
const windows=require('./windows-terminal-tree');

function requireProof(condition,message){if(!condition)throw Object.assign(new Error(message),{code:'NATIVE_STOP_UNCONFIRMED'});}
function isNativeTurnHistoryNotReady(error){
 return error.code==='rpc_error'&&error.message==='thread/read: list_turns is not supported yet';
}
async function readNativeTurnHistory(read,validate,{liveStop=false}={}){
 for(let attempt=0;;attempt++){
  await validate();
  try{return await read();}
  catch(error){if(!liveStop||attempt>=8||!isNativeTurnHistoryNotReady(error))throw error;await delay(75);}
 }
}

// Native terminal list + OS proof, not another executor or turn history.
// The tiny local receipt is written BEFORE interruption/termination, so an
// interrupted root cannot erase the identities of its Windows descendants.
class ManagedTerminalProcesses{
 constructor({registry,getRpc,platform=process.platform,capture=windows.captureWindowsTerminalTree,living=windows.livingWindowsTerminalProcesses,terminate=windows.stopWindowsTerminalProcesses}){Object.assign(this,{registry,getRpc,platform,capture,living,terminate});}
 async list(threadId){
  const terminals=[],seen=new Set();let cursor=null;
  do{
   const page=await this.getRpc().request('thread/backgroundTerminals/list',{threadId,cursor,limit:100});
   requireProof(Array.isArray(page?.data)&&page.data.length<=100,'Native terminal list is unavailable.');
   for(const item of page.data){requireProof(typeof item?.processId==='string'&&item.processId&&typeof item.itemId==='string'&&!terminals.some(t=>t.processId===item.processId),'Native terminal address is invalid.');terminals.push(item);}
   cursor=page.nextCursor??null;
   requireProof(cursor===null||typeof cursor==='string'&&cursor&&!seen.has(cursor)&&seen.size<100,'Native terminal cursor is invalid.');if(cursor)seen.add(cursor);
  }while(cursor);
  return terminals;
 }
 async inspect({projectRoot,threadId,owner,expectedTurnId=null,recordCheckpoint=true,validateReceipt=async()=>{},stop=false,interrupt=null}){
  requireProof(typeof threadId==='string'&&threadId&&owner?.kind,'Terminal observation needs an exact native owner.');
  await this.registry.assertThreadOwner(projectRoot,threadId,owner);
  const file=`${this.registry.snapshotFilePath(projectRoot,threadId)}.terminal-processes.json`;
  return withLock(`${file}.control`,async()=>{
   const check=async()=>{await validateReceipt();await this.registry.assertThreadOwner(projectRoot,threadId,owner);};
   await check();
   let saved=await readJson(file,null);
   if(saved)requireProof(saved.version===1&&saved.threadId===threadId&&saved.projectRoot===projectRoot&&require('./thread-registry').sameThreadOwner(saved.owner,owner)&&Array.isArray(saved.processes),'Terminal stop receipt identity differs.');
   let processes=saved?.processes||[],stops=saved?.stops||[],stopCheckpoint=saved?.stopCheckpoint||null,terminals;
   requireProof(Array.isArray(stops)&&stops.every(s=>typeof s.processId==='string'&&typeof s.itemId==='string'&&typeof s.pending==='boolean'),'Native process termination receipt is invalid.');
   requireProof(stopCheckpoint===null||typeof stopCheckpoint.turnId==='string'&&stopCheckpoint.turnId,'Native stopped-turn checkpoint is invalid.');
   const terminalTurn=async({waitForInterrupt=false}={})=>{
    for(let attempt=0;;attempt++){
     let thread;
     try{({thread}=await this.getRpc().request('thread/read',{threadId,includeTurns:true}));}
     catch(error){
      if(!waitForInterrupt||attempt>=8||!isNativeTurnHistoryNotReady(error))throw error;
      await check();
      await delay(75);
      continue;
     }
     await check();
     const turn=thread?.turns?.at(-1);
     requireProof(thread?.id===threadId&&turn?.id===expectedTurnId,'Stopped process proof belongs to a different latest native turn.');
     if(['completed','interrupted','failed'].includes(turn.status))return;
     requireProof(waitForInterrupt&&attempt<8&&['inProgress','in_progress'].includes(turn.status),'Stopped process proof belongs to an unfinished latest native turn.');
     await delay(75);
    }
   };
   try{terminals=await this.list(threadId);}catch(error){
    // A fresh App Server has not loaded this thread. Only a stop checkpoint
    // captured while the original live SDK confirmed an empty process list,
    // tied to its exact latest terminal turn, can survive that boundary.
    // Absence/missing-thread alone, an old checkpoint or pending stop is NOT
    // evidence. Never thread/resume here or manufacture a new model turn.
    if(stop||!expectedTurnId||stopCheckpoint?.turnId!==expectedTurnId||stops.some(s=>s.pending)||error.code!=='rpc_error'||error.message!==`thread/backgroundTerminals/list: thread not found: ${threadId}`)throw error;
    await terminalTurn();const live=processes.length?await this.living(processes):[];await check();requireProof(live.length===0,'Previously captured Windows processes are still alive.');
    return {effectStopped:true,effectActive:false,unknown:false,terminals:0,processes:0,stoppedTurnId:expectedTurnId,recoveredCheckpoint:true};
   }
   const persist=async()=>{await check();return writeJsonAtomic(file,{version:1,projectRoot,threadId,owner,processes,stops,...(stopCheckpoint?{stopCheckpoint}:{})});};
   const capture=async()=>{
    if(terminals.length)stopCheckpoint=null;
    for(const item of terminals){
     if(!stops.some(s=>s.processId===item.processId&&s.itemId===item.itemId&&s.pending))stops.push({processId:item.processId,itemId:item.itemId,pending:true});
     if(this.platform==='win32'&&item.osPid!==null){
      requireProof(Number.isSafeInteger(item.osPid)&&item.osPid>0,'Native terminal Windows PID is invalid.');
      const captured=await this.capture(item.osPid);
      for(const p of captured)if(!processes.some(old=>old.pid===p.pid&&old.startTicks===p.startTicks))processes.push(p);
      if(captured.some(p=>p.pid===item.osPid))for(const s of stops)if(s.processId===item.processId&&s.itemId===item.itemId&&s.pending)s.osCaptured=true;
     }
    }
    await check();
    if(processes.length||stops.length)await persist();
   };
   if(!stop){
    await check();const live=processes.length?await this.living(processes):[];
    const unresolved=stops.some(s=>s.pending);
    if(expectedTurnId&&terminals.length===0&&live.length===0&&!unresolved){await terminalTurn();if(recordCheckpoint){stopCheckpoint={turnId:expectedTurnId};await persist();await check();}}
    return {effectStopped:terminals.length===0&&live.length===0&&!unresolved,effectActive:terminals.length>0||live.length>0,unknown:unresolved,terminals:terminals.length,processes:live.length};
   }
   await capture();await check();
   if(interrupt)await interrupt();
   // A command may have started between the first list and interrupt ACK.
   // Re-list after interrupt, retain every captured identity, then drain.
   for(let attempt=0;attempt<4;attempt++){
    terminals=await this.list(threadId);await capture();await check();
    if(this.platform==='win32')await this.terminate(processes);
    for(const item of terminals){
     await check();
     // This native endpoint awaits terminate_confirmed for the process, not
     // turn/interrupt. Sandboxed Windows runners may hide osPid; address them
     // by the native process ID, never by a guessed host PID. An uncertain RPC
     // leaves the durable pending receipt and cannot be cleared by absence.
     const result=await this.getRpc().request('thread/backgroundTerminals/terminate',{threadId,processId:item.processId});
     if(result?.terminated!==true){
      const osProof=this.platform==='win32'&&stops.some(s=>s.processId===item.processId&&s.itemId===item.itemId&&s.osCaptured)&&!(await this.living(processes)).length&&!(await this.list(threadId)).some(t=>t.processId===item.processId&&t.itemId===item.itemId);
      requireProof(result?.terminated===false&&osProof,'Native process termination is not confirmed.');
     }
     await check();
     for(const s of stops)if(s.processId===item.processId&&s.itemId===item.itemId)s.pending=false;
     await persist();
    }
    const remaining=await this.list(threadId),live=processes.length?await this.living(processes):[];await check();
    if(!live.length){for(const s of stops)if(s.osCaptured&&!remaining.some(item=>item.processId===s.processId&&item.itemId===s.itemId))s.pending=false;if(stops.length)await persist();}
    if(!remaining.length&&!live.length&&!stops.some(s=>s.pending)){
     // Keep only unresolved identities. This is a stop/recovery receipt, not
     // an ever-growing copy of native process history.
     if(expectedTurnId)await terminalTurn({waitForInterrupt:Boolean(interrupt)});
     // Recheck the original process set after waiting for the terminal event.
     if((await this.list(threadId)).length||processes.length&&(await this.living(processes)).length)continue;
     processes=[];stops=[];stopCheckpoint=expectedTurnId?{turnId:expectedTurnId}:null;await persist();
     return {effectStopped:true,effectActive:false,unknown:false,terminals:0,processes:0};
    }
   }
   throw Object.assign(new Error('Native terminal processes have not stopped.'),{code:'NATIVE_STOP_UNCONFIRMED'});
  });
 }
}
module.exports={ManagedTerminalProcesses,readNativeTurnHistory};
