'use strict';
const {createHash}=require('node:crypto');
// Resolve only this acknowledged mailbox marker, never arbitrary user/model
// text. Native history stays the delivered-text canon.
function mailboxPayload(text,messageId,textHash){
 if(typeof text!=='string')return null;
 const suffix=`\n\nCanvas mailbox ${messageId} ${textHash}`;
 if(!text.endsWith(suffix))return null;
 const payload=text.slice(0,-suffix.length);
 if(!payload||payload.length>32768||createHash('sha256').update(payload).digest('hex')!==textHash)return null;
 return {text:payload};
}
module.exports={mailboxPayload};
