'use strict';
const LOCALES=Object.freeze(['ru','en']);
function localeError(code,message){return Object.assign(new Error(message),{code});}
function assertLocale(value){if(!LOCALES.includes(value))throw localeError('LOCALE_INVALID','Unsupported interface locale.');return value;}
function validatePreference(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||value.schemaVersion!==1||!Number.isSafeInteger(value.revision)||value.revision<0||!LOCALES.includes(value.interfaceLocale)||typeof value.updatedAt!=='string'||!Number.isFinite(Date.parse(value.updatedAt)))throw localeError('LOCALE_PREFERENCE_INVALID','Invalid interface locale preference.');
 if(Object.keys(value).some(k=>!['schemaVersion','revision','interfaceLocale','updatedAt'].includes(k)))throw localeError('LOCALE_PREFERENCE_INVALID','Unknown preference field.');
 return {...value};
}
function validateSave(request){
 if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).some(k=>!['locale','expectedEpoch','expectedRevision'].includes(k))||typeof request.expectedEpoch!=='string'||!Number.isSafeInteger(request.expectedRevision)||request.expectedRevision<0)throw localeError('LOCALE_REQUEST_INVALID','Invalid locale change request.');
 assertLocale(request.locale);return {...request};
}
module.exports={LOCALES,assertLocale,validatePreference,validateSave,localeError};
