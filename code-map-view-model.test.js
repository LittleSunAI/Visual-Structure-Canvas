"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const CodeMapViewModel=require("./ui/code-map-view-model");
const {expandSingle,collapseSingle,expandedIds}=CodeMapViewModel;

test("single-branch expansion replaces the open node at the same depth and removes deeper descendants",()=>{
  let state=new Map([[0,"project"],[1,"folder:src"],[2,"file:src/a.js"],[3,"javascript:src/a.js#run()"]]);
  state=expandSingle(state,"file:src/b.js",2);
  assert.deepEqual([...state.entries()],[[0,"project"],[1,"folder:src"],[2,"file:src/b.js"]]);
  assert.deepEqual([...expandedIds(state)],["project","folder:src","file:src/b.js"]);
});

test("single-branch collapse keeps ancestors and clears the closed level and descendants",()=>{
  const state=collapseSingle({0:"project",1:"folder:src",2:"file:src/a.js",3:"javascript:src/a.js#run()"},2);
  assert.deepEqual([...state.entries()],[[0,"project"],[1,"folder:src"]]);
});

test("builds one continuous structural path through folders, file, class, and method",()=>{
  const files=[{id:"file:src/services/payment.js",path:"src/services/payment.js"}];
  const symbols=[
    {id:"class:PaymentService",fileId:files[0].id,filePath:files[0].path},
    {id:"method:createInvoice",fileId:files[0].id,filePath:files[0].path,parentId:"class:PaymentService"}
  ];
  assert.deepEqual(
    CodeMapViewModel.structuralPath({targetId:"method:createInvoice",files,symbols}),
    ["project","folder:src","folder:src/services","file:src/services/payment.js","class:PaymentService","method:createInvoice"]
  );
});

test("replaces only the path suffix after the common ancestor",()=>{
  assert.equal(
    CodeMapViewModel.commonPathLength(
      ["project","folder:src","file:src/a.js","function:a"],
      ["project","folder:src","file:src/b.js","function:b"]
    ),
    2
  );
});

test("keeps meaningful call targets reachable through hidden helpers",()=>{
  const symbols=[
    {id:"function:start",classification:{significance:"primary"}},
    {id:"function:tiny",classification:{significance:"trivial"}},
    {id:"function:save",classification:{significance:"supporting"}}
  ];
  const symbolsById=new Map(symbols.map(item=>[item.id,item]));
  const {callsFrom,callsTo}=CodeMapViewModel.callIndexes([
    {type:"calls",from:"function:start",to:"function:tiny"},
    {type:"calls",from:"function:tiny",to:"function:save"}
  ]);
  const visible=CodeMapViewModel.visibleCallNeighbors({
    sourceId:"function:start",
    callsFrom,
    callsTo,
    symbolsById,
    isVisible:symbol=>symbol.classification?.significance!=="trivial"
  });
  assert.deepEqual(visible.map(item=>({id:item.id,skippedIds:item.skippedIds,indirect:item.indirect})),[
    {id:"function:save",skippedIds:["function:tiny"],indirect:true}
  ]);
});
