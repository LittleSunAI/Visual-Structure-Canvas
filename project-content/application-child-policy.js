'use strict';
const {invariant}=require('../multi-project/errors');
const {fingerprint,hash,clone}=require('./contracts');
const {validateApplicationInput}=require('./application-input');
const {promptIdFor}=require('./instructions');
const {runSettingsSnapshot}=require('../project-workflow/unified-project-settings');
const {validateRunPolicySnapshot}=require('../project-workflow/authoritative-records');

// Pure compilation after the host resolved the captured native executor pin.
// Native Workflow keeps its own role instruction and adds only this one role's
// accepted Content addon. Neither COMMON nor five other role texts are sent.
function applicationChildPolicy({project,input,executorPin}){
 validateApplicationInput(input.application,{projectId:input.projectId,taskId:input.taskSnapshot.id});
 invariant(project.projectId===input.projectId,'TARGET_MISMATCH','Child policy must belong to the captured content project.');
 const assignment=input.roleAssignments?.executor,ref=assignment?.promptRef;
 invariant(assignment&&ref?.kind==='prompt-pins'&&ref.role==='executor','CONTENT_ROLE_ASSIGNMENT_MISSING','Native child requires the captured executor assignment.');
 invariant(executorPin?.projectId===input.projectId&&executorPin.id===ref.id&&executorPin.role==='executor'&&executorPin.promptId===promptIdFor('executor')&&fingerprint(executorPin)===ref.hash&&hash(executorPin.body)===ref.bodyHash&&executorPin.bodyHash===ref.bodyHash,'CONTENT_PROMPT_PIN_CHANGED','Native addon must be the exact captured executor pin, never current defaults.');
 const policy=runSettingsSnapshot(project,'DIRECT');policy.projectRoleProfiles.executor={modelId:assignment.modelId,reasoningEffort:assignment.reasoningEffort};
 policy.executionInstructions=[policy.executionInstructions,executorPin.body].filter(Boolean).join('\n\n');
 return clone(validateRunPolicySnapshot(policy));
}
module.exports={applicationChildPolicy};
