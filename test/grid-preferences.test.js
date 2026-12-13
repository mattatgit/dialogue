const test = require('node:test');
const assert = require('node:assert/strict');

test('2.1.7 dots migrate without enabling the alignment layer', async () => {
  const { gridSettings } = await import('../js/review-model.mjs');
  const dot = gridSettings({enabled:true, style:'dots', color:'#BADA55', opacity:25, size:16});
  assert.deepEqual(dot.dots, {enabled:true, color:'#BADA55', opacity:25});
  assert.equal(dot.enabled, false);
  assert.equal(dot.size, 16);
  const both = gridSettings({...dot, enabled:true, color:'#123456'});
  assert.deepEqual(both.dots, dot.dots);
  assert.equal(both.enabled, true);
  assert.equal(both.color, '#123456');
  assert.deepEqual(gridSettings(both), both);
  assert.equal(gridSettings({style:'lines',enabled:true}).dots.enabled,false);
});
