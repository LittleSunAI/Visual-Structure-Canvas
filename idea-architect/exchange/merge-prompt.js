"use strict";

const MERGE_DOCUMENT_KEYS=Object.freeze(["idea","decisions","notes"]);

function buildMergePrompt(input,instructionSet=null){
  const instructionText=require("./instruction-parts").render(instructionSet);
  return [
    instructionText("instruction056"),
    instructionText("instruction057"),
    [
      instructionText("instruction058"),
      instructionText("instruction059"),
      instructionText("instruction060"),
      instructionText("instruction061"),
      instructionText("instruction062")
    ].join("\n"),
    [
      instructionText("instruction063"),
      instructionText("instruction064")
    ].join("\n"),
    [
      instructionText("instruction065"),
      "documents {idea, decisions, notes};",
      "conflicts [{id, document, current, imported, proposed, required}];",
      "report {summary}."
    ].join("\n"),
    `INPUT:\n${JSON.stringify(input)}`
  ].join("\n\n");
}

module.exports={MERGE_DOCUMENT_KEYS,buildMergePrompt};
