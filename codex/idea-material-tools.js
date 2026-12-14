"use strict";

const IDEA_MATERIAL_TOOLS = Object.freeze([
  {
    type: "function",
    name: "read_idea_material",
    description: "Прочитать явно прикреплённый документ текущего Idea Workspace по стабильному ID. Абсолютный путь не принимает.",
    inputSchema: {
      type: "object",
      properties: {
        materialId: {type:"string", minLength:1},
        offset: {type:"integer", minimum:0},
        maxBytes: {type:"integer", minimum:1, maximum:65536}
      },
      required: ["materialId"],
      additionalProperties: false
    }
  },
  {
    type: "function",
    name: "open_idea_archive",
    description: "Безопасно проверить и раскрыть явно прикреплённый ZIP-архив текущего Idea Workspace в одноразовую папку текущей транзакции. Принимает только стабильный materialId; место распаковки выбирает Canvas.",
    inputSchema: {
      type: "object",
      properties: {materialId:{type:"string",minLength:1}},
      required:["materialId"],
      additionalProperties:false
    }
  }
]);

module.exports = {IDEA_MATERIAL_TOOLS};
