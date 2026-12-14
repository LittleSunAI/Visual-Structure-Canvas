'use strict';

const native=require('./document-templates.json');
const {resolve}=require('./stage-instruction-parts');
const {LOCALES,assertLocale}=require('../localization/locale-contract');
const ideaLabels=require('../localization/idea-architect-texts.json');

function templates(instructionSet){
  const value=JSON.parse(resolve(instructionSet)('documentTemplates'));
  if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).sort().join('\0')!==Object.keys(native).sort().join('\0')||
    typeof value.fallback!=='string')throw Error('Saved Idea document templates are invalid.');
  for(const key of ['idea','technical']){
    const group=value[key];
    if(!group||typeof group!=='object'||Array.isArray(group)||
      Object.keys(group).sort().join('\0')!==Object.keys(native[key]).sort().join('\0')||
      Object.values(group).some(text=>typeof text!=='string'||!text.trim())){
      throw Error('Saved Idea document template paths are invalid.');
    }
  }
  return value;
}

function render(template,args){
  return template.replace(/\{\{([A-Za-z]+)\}\}/gu,(_token,key)=>{
    if(!Object.hasOwn(args,key))throw Error('Missing Idea document template argument.');
    return args[key];
  });
}

function idea(subjectTitle,instructionSet=null){
  const group=templates(instructionSet).idea;
  return Object.fromEntries(Object.entries(group).map(([file,text])=>[file,render(text,{subjectTitle:String(subjectTitle)})]));
}

function notebook(instructionSet=null){
  return templates(instructionSet).idea['NOTES.md'];
}

function technical(subjectTitle,sourceIdea,instructionSet=null){
  const value=templates(instructionSet);
  const args={subjectTitle:String(subjectTitle)};
  args.sourceIdea=String(sourceIdea||render(value.fallback,args)).trim();
  return Object.fromEntries(Object.entries(value.technical).map(([file,text])=>[file,render(text,args)]));
}

function workspaceTitle(subjectTitle,locale='ru',{foundation=false}={}){
  const language=LOCALES.indexOf(assertLocale(locale));
  if(foundation)return ideaLabels['idea.workspace.newTitle'][language];
  const subject=subjectTitle||ideaLabels['idea.workspace.defaultSubject'][language];
  return ideaLabels['idea.workspace.defaultTitle'][language].replace('{title}',()=>subject);
}

module.exports={idea,notebook,technical,workspaceTitle};
