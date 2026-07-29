const test=require("node:test");
const assert=require("node:assert/strict");
const {arrangeIdeaCapsules}=require("./ui/idea-layout");

const size=(id,x,y,extra={})=>({id,x,y,width:120,height:extra.expanded?260:52,...extra});
const map=result=>new Map(result.positions.map(item=>[item.id,item]));
const overlaps=(left,right,height=52)=>(
  left.x<right.x+right.width
  &&left.x+left.width>right.x
  &&left.y<right.y+height
  &&left.y+height>right.y
);

test("keeps every non-overlapping capsule at its exact position",()=>{
  const nodes=[
    size("first",103,107),
    size("second",480,119,{expanded:true}),
    size("third",221,440),
    size("fourth",910,370)
  ];
  const result=arrangeIdeaCapsules({nodes,connections:[
    {from:"first",to:"third"},
    {from:"second",to:"fourth"}
  ]});
  assert.equal(result.moved,0);
  assert.deepEqual(result.movedIds,[]);
  assert.deepEqual(
    result.positions,
    nodes.map(node=>({id:node.id,x:node.x,y:node.y}))
  );
});

test("moves only the later overlapping capsule to the nearest free grid position",()=>{
  const nodes=[
    size("anchor",100,100),
    size("overlap",110,110),
    size("nearby-normal",380,100),
    size("remote-normal",640,420)
  ];
  const result=arrangeIdeaCapsules({nodes},{gridSize:20,gridOffset:0,separation:8});
  const positions=map(result);
  assert.equal(result.moved,1);
  assert.deepEqual(result.movedIds,["overlap"]);
  assert.deepEqual(positions.get("anchor"),{id:"anchor",x:100,y:100});
  assert.deepEqual(positions.get("nearby-normal"),{id:"nearby-normal",x:380,y:100});
  assert.deepEqual(positions.get("remote-normal"),{id:"remote-normal",x:640,y:420});
  assert.notDeepEqual(positions.get("overlap"),{id:"overlap",x:110,y:110});
  const resolved=nodes.map(node=>({...node,...positions.get(node.id)}));
  for(let left=0;left<resolved.length;left++){
    for(let right=left+1;right<resolved.length;right++){
      assert.equal(overlaps(resolved[left],resolved[right]),false);
    }
  }
  const moved=positions.get("overlap");
  assert.ok(Math.hypot(moved.x-110,moved.y-110)<300);
});

test("resolves a pile without rebuilding unrelated visual groups",()=>{
  const nodes=[
    size("pile-a",200,200),
    size("pile-b",200,200,{expanded:true}),
    size("pile-c",205,205),
    size("left-group",20,500),
    size("right-group",980,80)
  ];
  const result=arrangeIdeaCapsules({
    nodes,
    fixedIds:["pile-b"],
    connections:[{from:"pile-c",to:"right-group"}]
  },{gridSize:24,gridOffset:.5});
  const positions=map(result);
  assert.deepEqual(positions.get("pile-a"),{id:"pile-a",x:200,y:200});
  assert.deepEqual(positions.get("left-group"),{id:"left-group",x:20,y:500});
  assert.deepEqual(positions.get("right-group"),{id:"right-group",x:980,y:80});
  assert.equal(result.moved,2);
  assert.deepEqual(new Set(result.movedIds),new Set(["pile-b","pile-c"]));
});

test("uses actual card width and ignores expanded height for collision detection",()=>{
  const nodes=[
    size("wide",10,10,{width:336}),
    size("expanded-below",10,100,{width:116,expanded:true}),
    size("over-wide",300,20,{width:116})
  ];
  const result=arrangeIdeaCapsules({nodes},{gridSize:1,gridOffset:0,collapsedHeight:52});
  assert.deepEqual(result.movedIds,["over-wide"]);
  assert.deepEqual(map(result).get("expanded-below"),{id:"expanded-below",x:10,y:100});
});

test("is deterministic and idempotent after overlaps are removed",()=>{
  const input={nodes:[
    size("a",340,410),
    size("b",340,410),
    size("c",345,415),
    size("d",900,500)
  ]};
  const settings={gridSize:24,gridOffset:.5,separation:8};
  const first=arrangeIdeaCapsules(input,settings);
  const repeated=arrangeIdeaCapsules(input,settings);
  assert.deepEqual(repeated,first);
  const firstMap=map(first);
  const second=arrangeIdeaCapsules({
    nodes:input.nodes.map(node=>({...node,...firstMap.get(node.id)}))
  },settings);
  assert.deepEqual(second.positions,first.positions);
  assert.equal(second.moved,0);
  assert.deepEqual(second.movedIds,[]);
});
