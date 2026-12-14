"use strict";

// The receiver validates the same schemas it advertises. No coercion, defaults,
// removal of unknown fields, or runtime-only dependency on a development package.
const MAX_BYTES=1024*1024,MAX_NODES=20000,MAX_DEPTH=32;
const KEYWORDS=new Set(["type","properties","required","additionalProperties","enum","oneOf","items","minimum","maximum","minItems","maxItems","minLength","maxLength","uniqueItems","pattern"]);
const TYPES=new Set(["object","array","string","integer","number","boolean","null"]);
function invalid(location,reason){return Object.assign(new Error(`Аргументы команды: ${String(location).slice(0,240)} — ${reason}.`),{code:"ADVISOR_TOOL_ARGUMENTS_INVALID"});}
function compile(schema){
  if(!schema||typeof schema!=="object"||Array.isArray(schema))throw new TypeError("A tool input schema is required.");
  for(const key of Object.keys(schema))if(!KEYWORDS.has(key))throw new TypeError(`Unsupported advisor schema keyword: ${key}`);
  if(schema.oneOf!==undefined&&(!Array.isArray(schema.oneOf)||!schema.oneOf.length))throw new TypeError("oneOf requires a nonempty array of schemas.");
  const alternatives=schema.oneOf?.map(compile),types=schema.type===undefined&&alternatives?null:Array.isArray(schema.type)?schema.type:[schema.type];
  if(types&&(!types.length||types.some(type=>!TYPES.has(type))))throw new TypeError("Unsupported advisor schema type.");
  const properties=Object.fromEntries(Object.entries(schema.properties||{}).map(([key,value])=>[key,compile(value)]));
  const required=schema.required||[],item=schema.items?compile(schema.items):null,pattern=schema.pattern?new RegExp(schema.pattern,"u"):null;
  for(const key of required)if(!Object.hasOwn(properties,key))throw new TypeError("A required tool property has no schema.");
  return (value,location="$",depth=0)=>{
    if(depth>MAX_DEPTH)throw invalid(location,"слишком глубокая структура");
    const actual=value===null?"null":Array.isArray(value)?"array":typeof value;
    if(types&&!types.includes(actual)&&!(types.includes("integer")&&actual==="number"&&Number.isSafeInteger(value)))throw invalid(location,"неверный тип");
    if(alternatives){
      let matches=0;const reasons=new Set();
      for(const alternative of alternatives){try{alternative(value,location,depth);matches++;}catch(error){if(error.code!=="ADVISOR_TOOL_ARGUMENTS_INVALID")throw error;if(reasons.size<3)reasons.add(error.message.slice(0,300));}}
      if(matches===0)throw invalid(location,"нет допустимого варианта команды: "+[...reasons].join("; ").slice(0,600));
      if(matches!==1)throw invalid(location,"нужен ровно один допустимый вариант команды");
    }
    if(schema.enum&&!schema.enum.includes(value))throw invalid(location,"недопустимое значение");
    if(actual==="number"){
      if(!Number.isFinite(value)||types?.includes("integer")&&!Number.isSafeInteger(value))throw invalid(location,"нужно допустимое число");
      if(schema.minimum!==undefined&&value<schema.minimum||schema.maximum!==undefined&&value>schema.maximum)throw invalid(location,"число вне допустимого диапазона");
    }else if(actual==="string"){
      const length=Array.from(value).length;
      if(schema.minLength!==undefined&&length<schema.minLength||schema.maxLength!==undefined&&length>schema.maxLength||pattern&&!pattern.test(value))throw invalid(location,"недопустимая длина или формат текста");
    }else if(actual==="array"){
      if(schema.minItems!==undefined&&value.length<schema.minItems||schema.maxItems!==undefined&&value.length>schema.maxItems)throw invalid(location,"недопустимое число элементов");
      if(schema.uniqueItems&&new Set(value.map(v=>JSON.stringify(v))).size!==value.length)throw invalid(location,"повторяющиеся элементы");
      if(item)value.forEach((entry,index)=>item(entry,`${location}[${index}]`,depth+1));
    }else if(actual==="object"){
      for(const key of required)if(!Object.hasOwn(value,key))throw invalid(`${location}.${key}`,"обязательное поле отсутствует");
      for(const key of Object.keys(value)){
        if(Object.hasOwn(properties,key))properties[key](value[key],`${location}.${key}`,depth+1);
        else if(schema.additionalProperties===false)throw invalid(`${location}.${key}`,"лишнее поле");
      }
    }
  };
}
function snapshot(raw){
  let value=raw===undefined?{}:raw;
  if(typeof value==="string"){
    if(Buffer.byteLength(value,"utf8")>MAX_BYTES)throw invalid("$","превышен размер запроса");
    try{value=JSON.parse(value);}catch{throw invalid("$","некорректный JSON");}
  }
  let nodes=0;
  const copy=(entry,depth)=>{
    if(++nodes>MAX_NODES||depth>MAX_DEPTH)throw invalid("$","слишком большая или глубокая структура");
    if(entry===null||typeof entry==="string"||typeof entry==="boolean")return entry;
    if(typeof entry==="number"&&Number.isFinite(entry))return entry;
    if(!entry||typeof entry!=="object")throw invalid("$","ожидаются только JSON данные");
    if(Array.isArray(entry)){
      if(Reflect.ownKeys(entry).length!==entry.length+1)throw invalid("$","неверный массив");
      const result=[];
      for(let index=0;index<entry.length;index++){
        const property=Object.getOwnPropertyDescriptor(entry,String(index));
        if(!property?.enumerable||!Object.hasOwn(property,"value"))throw invalid("$","ожидаются обычные JSON элементы");
        result.push(copy(property.value,depth+1));
      }
      return result;
    }
    if(![Object.prototype,null].includes(Object.getPrototypeOf(entry)))throw invalid("$","ожидается обычный JSON объект");
    const result={};
    for(const key of Reflect.ownKeys(entry)){
      const property=Object.getOwnPropertyDescriptor(entry,key);
      if(typeof key!=="string"||!property.enumerable||!Object.hasOwn(property,"value"))throw invalid("$","ожидаются обычные JSON поля");
      Object.defineProperty(result,key,{value:copy(property.value,depth+1),enumerable:true,writable:true,configurable:true});
    }
    return result;
  };
  const result=copy(value,0);
  if(Buffer.byteLength(JSON.stringify(result),"utf8")>MAX_BYTES)throw invalid("$","превышен размер запроса");
  return result;
}
function createToolArgumentValidator(tools,{unknownCode="UNKNOWN_ADVISOR_TOOL"}={}){
  const validators=new Map();
  for(const tool of tools){if(validators.has(tool.name))throw new TypeError("Duplicate advisor tool name.");validators.set(tool.name,compile(tool.inputSchema||tool.parameters));}
  return (name,raw)=>{
    const validate=validators.get(name);
    if(!validate)throw Object.assign(new Error("Неизвестная команда Ассистента."),{code:unknownCode});
    const args=snapshot(raw);validate(args);return args;
  };
}

module.exports={createToolArgumentValidator};
