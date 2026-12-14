class ThreadObservationCoordinator {
  constructor(){this.inFlight=new Map();this.rpcIds=new WeakMap();this.nextRpcId=1;}
  rpcId(rpc){if(!this.rpcIds.has(rpc))this.rpcIds.set(rpc,this.nextRpcId++);return this.rpcIds.get(rpc);}
  key(rpc,method,params){return `${this.rpcId(rpc)}:${method}:${JSON.stringify(params)}`;}
  request(rpc,method,params){
    if(!rpc||typeof rpc.request!=="function")return Promise.reject(new Error("Codex RPC is unavailable."));
    const key=this.key(rpc,method,params),existing=this.inFlight.get(key);
    if(existing)return existing;
    const request=Promise.resolve().then(()=>rpc.request(method,params)).finally(()=>{if(this.inFlight.get(key)===request)this.inFlight.delete(key);});
    this.inFlight.set(key,request);
    return request;
  }
  readThread(rpc,threadId,{includeTurns=true}={}){return this.request(rpc,"thread/read",{threadId,includeTurns});}
}

module.exports={ThreadObservationCoordinator};
