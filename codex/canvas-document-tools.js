"use strict";

const CANVAS_READ_TOOLS=Object.freeze([
  {
    type:"function",
    name:"list_canvas_entities",
    description:"Найти капсулы или группы в текущем открытом проекте Canvas. Выделение на полотне является подсказкой, а не ограничением доступа.",
    inputSchema:{
      type:"object",
      properties:{kind:{type:"string",enum:["capsule","group","all"]},query:{type:"string"},limit:{type:"integer",minimum:1,maximum:500},cursor:{type:["string","null"]}},
      additionalProperties:false
    }
  },
  {
    type:"function",
    name:"read_canvas_entity",
    description:"Прочитать капсулу или группу текущего открытого проекта Canvas по её стабильному ID. Не принимает путь к файлу.",
    inputSchema:{
      type:"object",
      properties:{kind:{type:"string",enum:["capsule","group"]},id:{type:"string",minLength:1}},
      required:["kind","id"],
      additionalProperties:false
    }
  },
  {
    type:"function",
    name:"read_canvas_document",
    description:"Прочитать документ из файл-капсулы текущего открытого проекта Canvas по ID капсулы и документа. Путь к файлу модель не задаёт.",
    inputSchema:{
      type:"object",
      properties:{
        capsuleId:{type:"string",minLength:1},
        documentId:{type:"string",minLength:1},
        offset:{type:"integer",minimum:0},
        maxBytes:{type:"integer",minimum:1,maximum:65536}
      },
      required:["capsuleId","documentId"],
      additionalProperties:false
    }
  }
]);

const CANVAS_SELECTED_ENTITY_TOOLS=Object.freeze(CANVAS_READ_TOOLS.filter(tool=>tool.name==="read_canvas_entity"));
const CANVAS_SELECTED_DOCUMENT_TOOLS=Object.freeze(CANVAS_READ_TOOLS.filter(tool=>tool.name==="read_canvas_entity"||tool.name==="read_canvas_document"));

const ENTITY_PATCH_PROPERTIES=Object.freeze({
  title:{type:"string"},
  description:{type:"string"},
  category:{type:"string"},
  type:{type:"string"},
  details:{type:"array",items:{type:"string"}},
  color:{type:"string"},
  backgroundOpacity:{type:"number",minimum:5,maximum:50},
  textScale:{type:"number",minimum:160,maximum:480},
  x:{type:"number"},
  y:{type:"number"},
  width:{type:"number",minimum:24},
  height:{type:"number",minimum:24},
  expanded:{type:"boolean"},
  compact:{type:"boolean"},
  url:{type:"string"},
  lockElements:{type:"boolean"},
  memberIds:{type:"array",items:{type:"string"}},
  parentGroupId:{type:["string","null"]},
  parentGroupIds:{type:"array",items:{type:"string"}},
  groupIds:{type:"array",items:{type:"string"}},
  visualParentGroupId:{type:["string","null"]}
});

const REVISION_COMMAND_PROPERTIES=Object.freeze({
  baseRevision:{type:"integer",minimum:0},
  commandId:{type:"string",minLength:1,maxLength:256}
});

const CANVAS_WRITE_TOOLS=Object.freeze([
  {
    type:"function",
    name:"create_canvas_entity",
    description:"Создать капсулу или группу в текущем открытом проекте Canvas и сразу обновить полотно.",
    inputSchema:{
      type:"object",
      properties:{kind:{type:"string",enum:["capsule","group"]},entity:{type:"object",properties:ENTITY_PATCH_PROPERTIES,required:["title"],additionalProperties:false},...REVISION_COMMAND_PROPERTIES},
      required:["kind","entity","baseRevision","commandId"],
      additionalProperties:false
    }
  },
  {
    type:"function",
    name:"update_canvas_entity",
    description:"Изменить капсулу или группу текущего открытого проекта Canvas по ID и сразу обновить полотно. Можно менять один или несколько переданных полей.",
    inputSchema:{
      type:"object",
      properties:{kind:{type:"string",enum:["capsule","group"]},id:{type:"string",minLength:1},patch:{type:"object",properties:ENTITY_PATCH_PROPERTIES,minProperties:1,additionalProperties:false},...REVISION_COMMAND_PROPERTIES},
      required:["kind","id","patch","baseRevision","commandId"],
      additionalProperties:false
    }
  },
  {
    type:"function",
    name:"write_canvas_document",
    description:"Заменить текущий Markdown-документ капсулы после его чтения. Ревизию и хеш сервис берёт из последнего read_canvas_document; пользователь их не вводит.",
    inputSchema:{
      type:"object",
      properties:{capsuleId:{type:"string",minLength:1},documentId:{type:"string",minLength:1},content:{type:"string"},commandId:{type:"string",minLength:1,maxLength:256}},
      required:["capsuleId","documentId","content"],
      additionalProperties:false
    }
  },
  {
    type:"function",
    name:"delete_canvas_entity",
    description:"Переместить капсулу в логическую корзину или удалить только рамку группы. Содержимое группы и внешние документы не удаляются.",
    inputSchema:{
      type:"object",
      properties:{kind:{type:"string",enum:["capsule","group"]},id:{type:"string",minLength:1},...REVISION_COMMAND_PROPERTIES},
      required:["kind","id","baseRevision","commandId"],
      additionalProperties:false
    }
  }
]);

const CANVAS_DOCUMENT_TOOLS=Object.freeze([...CANVAS_READ_TOOLS,...CANVAS_WRITE_TOOLS]);
const PROJECT_MAP_ENTITY_PROPERTIES=Object.freeze({
  sourceKey:{type:"string",pattern:"^[a-z0-9][a-z0-9._-]{0,119}$"},title:{type:"string",minLength:1},description:{type:"string"},category:{type:"string"},type:{type:"string"},details:{type:"array",items:{type:"string"}},order:{type:"number"},parentGroupIds:{type:"array",items:{type:"string"},uniqueItems:true},visualParentGroupId:{type:["string","null"]}
});
const CANVAS_PROJECT_MAP_TOOLS=Object.freeze([
  ...CANVAS_READ_TOOLS.filter(tool=>tool.name!=="read_canvas_document"),
  {type:"function",name:"create_canvas_entity",description:"Создать machine-managed капсулу или группу карты проекта. ID, координаты, revision и command ID назначает façade.",inputSchema:{type:"object",properties:{kind:{type:"string",enum:["capsule","group"]},entity:{type:"object",properties:PROJECT_MAP_ENTITY_PROPERTIES,required:["sourceKey","title"],additionalProperties:false}},required:["kind","entity"],additionalProperties:false}},
  {type:"function",name:"update_canvas_entity",description:"Обновить только machine-managed капсулу или группу карты проекта по sourceKey; ручной конфликт отклоняется.",inputSchema:{type:"object",properties:{kind:{type:"string",enum:["capsule","group"]},id:{type:"string",minLength:1},patch:{type:"object",properties:PROJECT_MAP_ENTITY_PROPERTIES,minProperties:1,additionalProperties:false}},required:["kind","id","patch"],additionalProperties:false}},
  {
    type:"function",
    name:"set_canvas_membership",
    description:"Revision-safe назначить капсуле группы и визуальную родительскую группу при построении карты проекта.",
    inputSchema:{
      type:"object",
      properties:{capsuleId:{type:"string",minLength:1},groupIds:{type:"array",items:{type:"string",minLength:1},uniqueItems:true},visualParentGroupId:{type:["string","null"]}},
      required:["capsuleId","groupIds"],
      additionalProperties:false
    }
  },
  {
    type:"function",
    name:"put_canvas_connection",
    description:"Revision-safe создать смысловую связь между двумя капсулами или двумя группами карты проекта.",
    inputSchema:{
      type:"object",
      properties:{kind:{type:"string",enum:["capsule","group"]},connection:{type:"object",properties:{from:{type:"string",minLength:1},to:{type:"string",minLength:1},fromPort:{type:"string",enum:["top","right","bottom","left"]},toPort:{type:"string",enum:["top","right","bottom","left"]},label:{type:"string"}},required:["from","to","fromPort","toPort"],additionalProperties:false}},
      required:["kind","connection"],
      additionalProperties:false
    }
  }
]);

module.exports={CANVAS_READ_TOOLS,CANVAS_SELECTED_ENTITY_TOOLS,CANVAS_SELECTED_DOCUMENT_TOOLS,CANVAS_WRITE_TOOLS,CANVAS_DOCUMENT_TOOLS,CANVAS_PROJECT_MAP_TOOLS};
