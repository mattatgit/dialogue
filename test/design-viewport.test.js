const test = require('node:test');
const assert = require('node:assert/strict');
const { canvasGeometry, canvasViewport, validViewport } = require('../js/design-viewport.mjs');
const { parseRecipe } = require('../server/recipe.js');

test('artboards are optional revision data, validated independently of zoom', () => {
  const parse = viewport => parseRecipe(JSON.stringify({version:1, kind:'static', viewport}));
  assert.equal(parse().recipe.viewport, undefined);
  for (const size of [{width:320, height:568}, {width:1440, height:900}]) {
    assert.deepEqual(parse(size).recipe.viewport, size);
  }
  for (const size of [null, {}, {width:-1,height:800}, {width:'408',height:352}, {width:99999,height:1}]) {
    assert.ok(!validViewport(size));
    assert.equal(parse(size).ok, false);
  }
});

test('canvas zoom centres a component and exposes the far edge of oversized artboards', () => {
  const canvas = canvasViewport(864, 648);
  const modal = {x:20, y:5, width:408, height:352};
  for (const scale of [.5, 1, 1.5]) {
    const g = canvasGeometry(864,648,canvas,modal,scale);
    assert.equal(g.gridX + modal.width*scale/2,432);
    assert.equal(g.gridY + modal.height*scale/2,324);
    assert.equal((g.gridX - g.x)/g.scale,modal.x);
    assert.equal((g.gridY - g.y)/g.scale,modal.y);
    const wide = canvasGeometry(864,648,{width:1440,height:900},{},scale);
    assert.ok(wide.x >= 0 && wide.y >= 0);
    assert.ok(wide.x + 1440*scale <= wide.planeWidth);
  }
});
