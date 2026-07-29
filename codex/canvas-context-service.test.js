const test = require("node:test");
const assert = require("node:assert/strict");
const {CanvasContextService} = require("./canvas-context-service");

test("builds a package only from explicitly selected capsules and their inner links", () => {
  const service = new CanvasContextService();
  const result = service.build({
    projectName: "Demo",
    selectedCapsuleIds: ["a", "b"],
    nodes: [
      {id: "a", title: "A", description: "first", x: 1, jsonRaw: "{\"kind\":\"one\"}"},
      {id: "b", title: "B", details: ["second"]},
      {id: "c", title: "C", description: "must not be sent"}
    ],
    connections: [{from: "a", to: "b", fromPort: "right", toPort: "left"}, {from: "b", to: "c"}]
  });
  assert.deepEqual(result.package.capsules.map(item => item.id), ["a", "b"]);
  assert.equal(result.package.capsules[0].structuredData.kind, "one");
  assert.deepEqual(result.package.connections, [{fromCapsuleId:"a", fromTitle:"A", toCapsuleId:"b", toTitle:"B"}]);
  assert.equal(JSON.stringify(result.package).includes("fromPort"), false);
  assert.equal(JSON.stringify(result.package).includes("must not be sent"), false);
});

test("includes only direct selected materials and keeps absolute source paths out of the package", () => {
  const service = new CanvasContextService();
  const result = service.build({
    includeAttachedMaterials: true,
    selectedCapsuleIds: ["a"],
    nodes: [{id:"a", title:"A", attachments:[{id:"asset", name:"diagram.png", relativePath:"documents/a/diagram.png", sourcePath:"C:\\private\\diagram.png", size:42}]}],
    connections: []
  });
  assert.equal(result.materialCandidates.length, 1);
  assert.equal(result.package.materials.length, 1);
  assert.equal(result.package.materials[0].kind, "image");
  assert.equal(JSON.stringify(result.package).includes("C:\\private"), false);
});
