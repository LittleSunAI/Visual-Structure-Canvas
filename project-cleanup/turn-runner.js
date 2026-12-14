"use strict";
const {NativeToolTurnRunner}=require("../multi-project/native-tool-turn-runner");
class CleanupTurnRunner extends NativeToolTurnRunner{
 result(turn){return {...super.result(turn),...(turn.issuedInput?{issuedInput:structuredClone(turn.issuedInput)}:{})};}
 constructor(options){super({...options,ownerType:"project-cleanup-turn",dispatchPrefix:"cleanup-turn",unknownCode:"CLEANUP_TURN_UNCONFIRMED"});}
}
module.exports={CleanupTurnRunner};
