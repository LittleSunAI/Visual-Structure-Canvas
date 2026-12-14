'use strict';

const {createInstructionSet}=require('../localization/frozen-instruction-set');
const {materialReviewStageMessage}=require('./preparation-message');
const {bodies:reviewBodies}=require('./material-review-language');
const {bodies:sourceBodies}=require('./preparation-source-language');
const {bodies:editorBodies}=require('./preparation-editor-language');

const definitions={
  owner:'content-preparation',
  version:'content-preparation.v1',
  errorCode:'CONTENT_PREPARATION_INSTRUCTIONS_CHANGED'
};
const stage=materialReviewStageMessage();
const stageSet=createInstructionSet({...definitions,schemaVersion:'ContentPreparationInstructionSet.v1',bodies:{stage}});
const review=Object.fromEntries(Object.entries(reviewBodies).map(([key,text])=>['review-'+key,text]));
const reviewV2=createInstructionSet({...definitions,schemaVersion:'ContentPreparationInstructionSet.v2',bodies:{stage,...review}});
const {['source-image-review']:reviewImage,['source-image-editor']:editorImage,
  ['owned-file-review']:reviewFile,['owned-file-editor']:editorFile,...sharedSources}=sourceBodies;
const reviewSet=createInstructionSet({...definitions,schemaVersion:'ContentPreparationInstructionSet.v3',bodies:{stage,...review,...sharedSources,'source-image-review':reviewImage,'owned-file-review':reviewFile}});
const editorSet=createInstructionSet({...definitions,schemaVersion:'ContentPreparationInstructionSet.v4',bodies:{stage,...editorBodies,...sharedSources,'source-image-editor':editorImage,'owned-file-editor':editorFile}});

function resolvePreparationLanguage(selection,roleLocale,role){
  const version=selection?.schemaVersion;
  const editor=version==='ContentPreparationInstructionSet.v4',reviewCurrent=version==='ContentPreparationInstructionSet.v3';
  const review=reviewCurrent||version==='ContentPreparationInstructionSet.v2';
  const set=editor?editorSet:reviewCurrent?reviewSet:review?reviewV2:stageSet;
  const instruction=set.resolve(selection);
  if(selection&&instruction.locale!==roleLocale){
    throw Object.assign(Error('Preparation and role instructions must use the same pinned locale.'),{code:'CONTENT_PREPARATION_INSTRUCTIONS_CHANGED'});
  }
  if(review&&role!=='material-reviewer'||editor&&role!=='editor')throw Object.assign(Error('Preparation instructions belong to another role.'),{code:'CONTENT_PREPARATION_INSTRUCTIONS_CHANGED'});
  return {stage:instruction('stage'),...(review?{reviewInstructions:instruction}:{}),...(editor?{editorInstructions:instruction}:{}),...(editor||reviewCurrent?{sourceInstructions:instruction}:{})};
}

function capture(locale,catalog,role){return (role==='material-reviewer'?reviewSet:role==='editor'?editorSet:stageSet).capture(locale,catalog);}
function sources(){return [...new Map([...reviewSet.sources(),...editorSet.sources()].map(part=>[part.promptId,part])).values()];}

module.exports={sources,capture,resolvePreparationLanguage};
