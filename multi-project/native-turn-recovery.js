"use strict";

// A saved intent is not permission to send again. Recover only the exact
// acknowledged native turn and persist its result before applying it locally.
async function reconcileNativeTurn({saved,readCheckpoint,write,findDispatch=null,unknown}){
 if(!saved)return {saved:null,turn:null,continuing:false};
 if(saved.state==="completed"&&saved.turn){if(!saved.threadId||!saved.turnId||saved.turn.threadId!==saved.threadId||saved.turn.turnId!==saved.turnId)throw unknown(saved,"NATIVE_RESULT_NOT_CONFIRMED");return {saved,turn:saved.turn,continuing:false};}
 if(!["starting","running","unconfirmed"].includes(saved.state))return {saved,turn:null,continuing:["interrupted","failed"].includes(saved.state)};
 if(saved.threadId&&!saved.turnId&&saved.dispatchCommandId&&findDispatch){
  const dispatch=await findDispatch(saved.dispatchCommandId);
  if(dispatch?.threadId===saved.threadId&&dispatch.turnId){saved={...saved,turnId:dispatch.turnId,ackRecoveredAt:new Date().toISOString()};await write(saved);}
 }
 if(!saved.threadId||!saved.turnId)throw unknown(saved,"MISSING_START_ACK");
 let receipt;
 try{receipt=await readCheckpoint(saved.threadId,saved.turnId);}catch(error){throw Object.assign(unknown(saved,"NATIVE_READ_FAILED"),{cause:error});}
 if(!receipt?.terminal||receipt.threadId!==saved.threadId||receipt.turnId!==saved.turnId||!["completed","interrupted","failed"].includes(receipt.status))throw unknown(saved,"NATIVE_TERMINAL_NOT_CONFIRMED");
 if(receipt.status==="completed"&&(!receipt.result||receipt.result.threadId!==saved.threadId||receipt.result.turnId!==saved.turnId))throw unknown(saved,"NATIVE_RESULT_NOT_CONFIRMED");
 const updated={...saved,state:receipt.status,nativeTerminalConfirmed:true,reconciledAt:new Date().toISOString(),...(receipt.status==="completed"?{turn:receipt.result,completedAt:receipt.completedAt||new Date().toISOString()}:{})};await write(updated);
 return {saved:updated,turn:receipt.status==="completed"?receipt.result:null,continuing:receipt.status!=="completed"};
}
module.exports={reconcileNativeTurn};
