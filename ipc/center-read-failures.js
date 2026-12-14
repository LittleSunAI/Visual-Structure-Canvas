'use strict';

const {MultiProjectError}=require('../multi-project/errors');
const captions=require('../localization/center-read-failure-texts.json');

function preserveCenterReadCode(handler){
  return async function(...args){
    try{
      return await handler(...args);
    }catch(error){
      if(!(error instanceof MultiProjectError)||!Object.hasOwn(captions,'cc.readFailure.'+error.code))throw error;
      // Electron sends only the message of errors thrown by an IPC handler.
      throw Error(`[Canvas Center:${error.code}] ${error.message}`);
    }
  };
}

module.exports={preserveCenterReadCode};
