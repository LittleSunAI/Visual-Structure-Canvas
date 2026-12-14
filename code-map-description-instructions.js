'use strict';

const {createInstructionSet}=require('./localization/frozen-instruction-set');

const bodies={
 file:[
  'Analyze exactly one project file for a code-map. This is read-only. Do not use tools, read other files, enumerate directories, or modify anything.',
  'Project root: {{root}}',
  'File: {{path}}',
  'Language: {{language}}; size: {{size}} bytes.',
  'Return only valid JSON without Markdown in this exact shape:',
  '{"folders":[],"files":[{"path":"exact/project/relative/path","officialName":"exact file name","englishName":"short English name","russianName":"short Russian name","description":"3-4 concise Russian sentences about purpose and behavior","responsibilities":["up to five responsibilities"],"role":"short role"}]}',
  'Return exactly this file and no other objects. Do not list every function; summarize the module as a whole.',
  'STRUCTURAL OUTLINE:\n{{outline}}',
  'RELATED FILE SUMMARIES:\n{{related}}',
  'FILE CONTENT{{truncation}}:\n{{content}}'
 ].join('\n\n'),
 folder:[
  'Describe exactly one project folder for a code-map. This is read-only. Do not use tools, read files, enumerate directories, or modify anything.',
  'Project root: {{root}}',
  'Folder path: {{path}}',
  'Exact folder name: {{name}}',
  'The direct children below were already analyzed. Build the folder description only from these compact summaries.',
  'Return only valid JSON without Markdown in this exact shape:',
  '{"folders":[{"path":"exact/project/relative/folder/path or empty string for project root","officialName":"exact folder name","englishName":"short English name","russianName":"short Russian name","description":"3-4 concise Russian sentences about purpose and contents","responsibilities":["up to five responsibilities"],"role":"short role"}],"files":[]}',
  'Return exactly the folder {{exactPath}} and no other objects.',
  'DIRECT CHILDREN ({{count}}{{truncation}}):\n{{children}}'
 ].join('\n\n'),
 code:[
  'Analyze one source file for a visual code map. This is read-only. Do not use tools, read other files, enumerate directories, or modify anything.',
  'Project root: {{root}}',
  'File: {{path}}',
  'Language: {{language}}; size: {{size}} bytes.',
  'Explain the file and every listed symbol in concise, plain Russian. Classify purpose, not syntax.',
  'Allowed roleType values: ui, business, data, network, model, configuration, test, infrastructure, utility, unknown.',
  'Use unknown with low confidence when the purpose is ambiguous. Never invent missing behavior.',
  'Return only valid JSON without Markdown in this exact shape:',
  '{"file":{"path":"exact path","officialName":"exact file name","russianName":"short understandable Russian title","description":"1-3 concise sentences","roleType":"allowed value","confidence":"high|medium|low"},"symbols":[{"id":"exact listed id","officialName":"exact symbol name","russianName":"short understandable Russian title","description":"one concise sentence","roleType":"allowed value","confidence":"high|medium|low"}]}',
  'Return each listed symbol exactly once and keep its id unchanged.',
  'SYMBOLS TO CLASSIFY ({{count}}):\n{{symbols}}',
  'FILE CONTENT{{truncation}}:\n{{content}}'
 ].join('\n\n')
};
const registry=createInstructionSet({owner:'code-map-description',version:'code-map-description.v1',schemaVersion:'CodeMapDescriptionInstructionSet.v1',bodies,errorCode:'CODE_MAP_INSTRUCTIONS_CHANGED'});

function render(selection,key,values){
 const body=registry.resolve(selection)(key);
 return body.replace(/\{\{([a-zA-Z]+)\}\}/gu,(_,name)=>{
  if(!Object.hasOwn(values,name))throw Object.assign(Error('Missing Code Map instruction parameter.'),{code:'CODE_MAP_INSTRUCTIONS_CHANGED'});
  return String(values[name]);
 });
}

module.exports={...registry,render};
