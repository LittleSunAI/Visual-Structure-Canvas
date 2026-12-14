"use strict";
const path=require("node:path"),{AtomicJsonStore}=require("../multi-project/atomic-json-store"),{NativeToolTurnRunner}=require("../multi-project/native-tool-turn-runner");
class LoggingTurnRunner{
 constructor({service,admission,readCheckpoint}){
  const root=(projectId,operationId)=>path.dirname(service.operationPath(projectId,operationId));
  const store={sessionPaths:(projectId,operationId)=>({root:root(projectId,operationId)}),readState:async(projectId,operationId)=>{const state=await service.operation(projectId,operationId);return {projectRoot:state.projectRoot,targetRoot:state.projectRoot};},readJson:(projectId,operationId,file,fallback)=>new AtomicJsonStore({filePath:path.join(root(projectId,operationId),file)}).read(fallback),writeJson:(projectId,operationId,file,value)=>new AtomicJsonStore({filePath:path.join(root(projectId,operationId),file)}).write(value)};
  this.runner=new NativeToolTurnRunner({store,admission,readCheckpoint,ownerType:"project-logging-turn",dispatchPrefix:"logging-turn",unknownCode:"LOGGING_TURN_UNCONFIRMED"});
 }
 run(request,send){return this.runner.run({...request,sessionId:request.operationId,targetRoot:request.projectRoot,workingDirectory:request.projectRoot},send);}
 observeOperation(projectId,operationId){return this.runner.observeSession(projectId,operationId);}
}
module.exports={LoggingTurnRunner};
