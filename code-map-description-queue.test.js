"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {
  addUsage,
  descriptionQueue,
  fileFingerprint,
  folderContentHash,
  folderFingerprint,
  scopeIncludes
}=require("./code-map-description-queue");

const tree={
  rootName:"demo",
  entries:[
    {path:"README.md",type:"file",size:10,mtimeMs:1},
    {path:"src",type:"directory"},
    {path:"src/app.js",type:"file",size:20,mtimeMs:2},
    {path:"src/nested",type:"directory"},
    {path:"src/nested/tool.js",type:"file",size:30,mtimeMs:3},
    {path:"tests",type:"directory"},
    {path:"tests/app.test.js",type:"file",size:40,mtimeMs:4}
  ]
};

test("builds a recursive bottom-up description queue",()=>{
  assert.deepEqual(
    descriptionQueue(tree,{kind:"folder",path:"src"}).map(item=>`${item.kind}:${item.path}`),
    ["file:src/app.js","file:src/nested/tool.js","folder:src/nested","folder:src"]
  );
  assert.deepEqual(
    descriptionQueue(tree,{kind:"file",path:"src/app.js"}).map(item=>`${item.kind}:${item.path}`),
    ["file:src/app.js"]
  );
  const projectQueue=descriptionQueue(tree,{kind:"project",path:""});
  assert.equal(projectQueue.at(-1).path,"");
  assert.equal(projectQueue.filter(item=>item.kind==="file").length,4);
});

test("scope matching does not leak outside the selected folder",()=>{
  assert.equal(scopeIncludes({kind:"folder",path:"src"},"src/app.js"),true);
  assert.equal(scopeIncludes({kind:"folder",path:"src"},"src-other/app.js"),false);
  assert.equal(scopeIncludes({kind:"file",path:"src/app.js"},"src/app.js/child"),false);
});

test("fingerprints and usage aggregation are stable",()=>{
  const file=tree.entries.find(item=>item.path==="src/app.js");
  assert.equal(fileFingerprint(file),"src/app.js|20|2");
  assert.match(folderFingerprint("src",tree.entries),/^src\|src\/app\.js\|20\|2\|src\/nested\/tool\.js\|30\|3$/);
  const first=folderContentHash("src",tree.entries,{files:{"src/app.js":{contentHash:"a"},"src/nested/tool.js":{contentHash:"b"}}});
  const second=folderContentHash("src",[...tree.entries].reverse(),{files:{"src/nested/tool.js":{contentHash:"b"},"src/app.js":{contentHash:"a"}}});
  assert.equal(first,second);
  assert.deepEqual(addUsage({inputTokens:10,outputTokens:3,totalTokens:13},{inputTokens:7,outputTokens:2,totalTokens:9}),{inputTokens:17,outputTokens:5,totalTokens:22});
});
