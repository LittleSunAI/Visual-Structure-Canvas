'use strict';

// Recovery can start the SDK before main installs native tool routing. Bind
// that current RPC as well as replacements, once per actual RPC instance.
function bindServerRequests(connection,handle){
 const bound=new WeakSet(),bind=rpc=>{if(bound.has(rpc))return;bound.add(rpc);rpc.on('server-request',handle);};
 connection.on('rpc-ready',bind);
 if(connection.rpc)bind(connection.rpc);
}
module.exports={bindServerRequests};
