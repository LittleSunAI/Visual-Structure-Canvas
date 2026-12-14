"use strict";

const IMPLEMENTATION_CONTEXT_TOOLS = Object.freeze([
  {
    type: "function",
    name: "read_implementation_document",
    description: "Прочитать дополнительный документ проверенного технического пакета текущего чата по его относительному имени. Не принимает абсолютный путь.",
    inputSchema: {
      type: "object",
      properties: {
        relativePath: {type:"string", minLength:1},
        offset: {type:"integer", minimum:0},
        maxBytes: {type:"integer", minimum:1, maximum:65536}
      },
      required: ["relativePath"],
      additionalProperties: false
    }
  }
]);

module.exports = {IMPLEMENTATION_CONTEXT_TOOLS};
