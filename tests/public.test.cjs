'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const {LocaleStore} = require('../localization/locale-store');
const {resolveCanvasStorage} = require('../canvas-data-root');
test('A new profile starts in English and restores the last saved language', async t=>{
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vsc-profile-'));
  t.after(()=>fs.rmSync(dataRoot,{recursive:true,force:true}));
  const store = new LocaleStore({dataRoot});
  assert.equal(store.load().interfaceLocale,'en');
  for(const [revision,interfaceLocale] of [[1,'ru'],[2,'en']]){
    await store.write({schemaVersion:1,revision,interfaceLocale,updatedAt:new Date().toISOString()});
    assert.equal(new LocaleStore({dataRoot}).load().interfaceLocale, interfaceLocale);
  }
});
test('Both interface catalogs provide every idea type', ()=>{
  for(const lang of ['en','ru']){
    const catalog = require('../locales/'+lang+'/core.json');
    for(const key of ['core','signal','system','subsystem','memory','micro']) assert.ok(catalog['ideas.type.'+key]);
  }
});
test('Portable storage stays in the extracted folder', ()=>{
  const dir=path.resolve('example');
  assert.equal(resolveCanvasStorage({env:{},isPackaged:true,execPath:path.join(dir,'Canvas.exe')}).dataRoot, path.join(dir,'data'));
});
test('No saved idea or code index is distributed with the application',()=>{
  assert.equal(fs.existsSync(path.resolve(__dirname,'../capsules/code-map/index.json')),false);
});
test('Advisor startup accepts Windows line endings without changing prompt lengths', t=>{
  const read = fs.readFileSync;
  const folder = path.join(require('../advisor/manual-root'), 'instructions');
  t.mock.method(fs, 'readFileSync', (file, ...args)=>{
    const value = read(file, ...args);
    if (typeof file === 'string' && path.dirname(file) === folder && file.endsWith('.md') && typeof value === 'string') {
      return value.replace(/\r?\n/g, '\r\n');
    }
    return value;
  });
  const {manifest, moduleText} = require('../advisor/instructions');
  for (const {id, maxCharacters} of manifest.modules) {
    const text = moduleText(id);
    assert.ok(text.length > 0 && Array.from(text).length <= maxCharacters, id);
    assert.ok(!text.includes('\r'), id);
  }
});
test('The application can verify and load both interfaces and English instructions', ()=>{
  const {CatalogLoader} = require('../localization/catalog-loader');
  const {InstructionCatalog} = require('../localization/instruction-catalog');
  const loader = new CatalogLoader();
  for (const locale of ['en', 'ru']) assert.ok(Object.keys(loader.load(locale)).length);
  assert.ok(Object.keys(new InstructionCatalog().load('en')).length);
});
test('English and Russian Assistant manuals match the packaged revision', ()=>{
  const manual = require('../advisor/manual-catalog');
  const {current, documents} = manual.verifyResources();
  assert.ok(current);
  assert.equal(documents, manual.CARD_IDS.length * manual.LOCALES.length);
  const {resources} = require('../locales/assistant-manual/' + current + '/manifest.json');
  for (const id of manual.CARD_IDS) {
    const bytes = fs.readFileSync(path.join(require('../advisor/manual-root'), manual.nativeRelative(id)));
    assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), resources[id].source, id);
  }
});
