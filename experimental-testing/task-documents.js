'use strict';

const TASK_DOCUMENT_NAMES=Object.freeze(['NOTEBOOK.md','PROBE_QUEUE.md']);
const titles=Object.freeze({
  ru:Object.freeze({'NOTEBOOK.md':'Блокнот','PROBE_QUEUE.md':'Список проб'}),
  en:Object.freeze({'NOTEBOOK.md':'Notebook','PROBE_QUEUE.md':'Trial list'})
});

function initialTaskDocument(file,locale){
  return '# '+titles[locale][file]+'\n\n';
}

function probeInstructions(text){
  const source=String(text??'');
  return source
    .replace(/^#(?:[ \t]+Trial list[ \t]*(?:\r?\n|$)|\s+Список проб\s*)/iu,'')
    .trim();
}

module.exports={TASK_DOCUMENT_NAMES,initialTaskDocument,probeInstructions};
