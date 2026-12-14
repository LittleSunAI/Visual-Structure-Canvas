'use strict';
const crypto=require('node:crypto');
// Native snapshots only; a digest is a CAS basis, never model permissions.
const basis=(settings,attachedScopes)=>'sha256:'+crypto.createHash('sha256').update(JSON.stringify({settings,attachedScopes})).digest('hex');
basis.readonly=async runtime=>{if(!runtime.scopes?.store?.readReadonly)throw Object.assign(Error('Native scope owner is unavailable.'),{code:'ADVISOR_TRANSFER_UNAVAILABLE'});const settings=await runtime.settingsStore.readReadonly({maxBytes:128*1024}),attachedScopes=await runtime.scopes.store.readReadonly({maxBytes:1024*1024});if(!Array.isArray(attachedScopes.grants)||attachedScopes.grants.length>1000)throw Object.assign(Error('Attached scope snapshot exceeds its native bound.'),{code:'READ_LIMIT'});return {settings,attachedScopes,basis:basis(settings,attachedScopes)};};
module.exports=basis;
