'use strict';
// Platform composition parts are deliberately not editable role-registry entries.
function listInstructionSources(){
 return [
  ...require('../project-workflow/project-prompt-registry').listAllProjectPrompts(),
  ...require('../project-workflow/project-instruction-parts').listWorkflowInstructionParts(),
  ...require('../project-workflow/channel-instructions').sources(),
  ...require('../idea-architect/exchange/instruction-parts').sources(),
  ...require('../project-autotests/instruction-parts').listAutotestInstructionSources(),
  ...require('../project-logging/instruction-parts').listLoggingInstructionSources(),
  ...require('../project-cleanup/instruction-parts').sources(),
  ...require('../experimental-testing/instruction-parts').sources(),
  ...require('../project-checks/instruction-parts').sources(),
  ...require('../idea-architect/plan-instruction-parts').sources(),
  ...require('../implementation-map/authoring-instructions').sources(),
  ...require('../ui-design/instruction-parts').sources(),
  ...require('../idea-architect/stage-instruction-parts').sources(),
  ...require('../advisor/instructions').conversationInstructions.sources(),
  ...require('../continuous-workflow/lightweight-prompts').localizedInstructions.sources(),
  ...require('../continuous-workflow/phase-instruction-parts').sources(),
  require('../context-delivery/user-rules/instruction-parts').source,
  ...require('../codex/ordinary-instruction-parts').sources(),
  ...require('../code-map-description-instructions').sources(),
  ...require('../project-content/preparation-language').sources(),
  ...require('../project-content/discovery-message').discoveryInstructions.sources(),
  ...require('../project-content/evaluation-request').evaluationInstructions.sources(),
  ...require('../project-content/search-context').searchInstructions.sources(),
  ...require('../project-content/application-review-message').applicationReviewInstructions.sources(),
  ...require('../project-content/discussion-message').discussionInstructions.sources()
 ];
}
module.exports={listInstructionSources};
