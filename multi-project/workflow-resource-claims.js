"use strict";
// Full-computer settings are saved on the native run. They must broaden the
// cycle itself, not silently broaden a child's sandbox after local admission.
function workflowResourceClaims({sourceRoot,canvasRoot,mutating=true,fullComputer=false}){
 return [
  {domain:"source",namespace:fullComputer&&mutating?"system-wide":"project-baseline",...(fullComputer&&mutating?{}:{resourceRoot:sourceRoot}),mode:mutating?"write":"read",confidence:"exact"},
  {resourceRoot:canvasRoot,domain:"canvas",namespace:"project-baseline",mode:mutating?"write":"read",confidence:"exact"}
 ];
}
module.exports={workflowResourceClaims};
