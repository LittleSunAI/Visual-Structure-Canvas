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