'use strict';

const rendererCodes=new Set([
  'TOOL_PREFERENCES_REVISION_INVALID',
  'TOOL_PREFERENCES_REVISION_MISMATCH',
  'PROJECT_CONTEXT_CHANGED',
  'PROJECT_CHANGED',
  'PROJECT_NOT_SELECTED'
]);

async function withToolPreferencesPresentation(save){
  try{return await save();}
  catch(error){
    if(!rendererCodes.has(error?.code))throw error;
    throw Object.assign(new Error(`[Canvas Tool Preferences:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
  }
}

module.exports={withToolPreferencesPresentation};
