"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {computePlacement,flattenGroups,normalizeProgress,nextGroupIndex}=require("./ui/guided-tour");

test("places the explanation beside the real target when space is available",()=>{
  const placement=computePlacement({left:100,right:200,top:160,bottom:210,width:100,height:50},{width:260,height:150},{width:1200,height:800});
  assert.equal(placement.side,"right");
  assert.ok(placement.left>200);
  assert.ok(placement.top>=14);
});

test("keeps the explanation inside a small viewport",()=>{
  const placement=computePlacement({left:260,right:310,top:180,bottom:220,width:50,height:40},{width:290,height:210},{width:320,height:240});
  assert.ok(placement.left>=14);
  assert.ok(placement.top>=14);
  assert.ok(placement.left+290<=306);
  assert.ok(placement.top+210<=226);
});

test("flattens topics without losing their visible order",()=>{
  const steps=flattenGroups([{id:"first",title:"Первая",steps:[{id:"a"},{id:"b"}]},{id:"second",title:"Вторая",steps:[{id:"c"}]}]);
  assert.deepEqual(steps.map(step=>[step.id,step.groupId,step.groupIndex,step.stepIndex]),[["a","first",0,0],["b","first",0,1],["c","second",1,0]]);
});

test("jumps to the next available topic rather than an arbitrary hidden step",()=>{
  const steps=flattenGroups([{id:"one",steps:[{id:"a"},{id:"b"}]},{id:"two",steps:[{id:"hidden"},{id:"c"}]}]);
  assert.equal(nextGroupIndex(steps,0,1,step=>step.id!=="hidden"),3);
});

test("normalizes saved progress without trusting invalid context data",()=>{
  assert.deepEqual(normalizeProgress(null),{version:1,contexts:{}});
  assert.deepEqual(normalizeProgress({contexts:{ideas:{lastStepId:"canvas"}}}),{version:1,contexts:{ideas:{lastStepId:"canvas"}}});
  assert.deepEqual(normalizeProgress({contexts:[]}),{version:1,contexts:{}});
});
