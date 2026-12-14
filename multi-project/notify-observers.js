"use strict";

// Persistence is the acknowledgement boundary. Projection failures are
// observable diagnostics, not a reason to reject an already committed change.
function notifyObservers(emitter, event, payload) {
  const failed = error => {
    emitter.observerErrors ||= [];
    emitter.observerErrors.push({event, message:String(error?.message || error)});
    if (emitter.observerErrors.length > 20) emitter.observerErrors.shift();
  };
  for (const listener of emitter.rawListeners(event)) {
    try { const result=listener.call(emitter,payload); result?.catch?.(failed); }
    catch (error) { failed(error); }
  }
}

module.exports={notifyObservers};
