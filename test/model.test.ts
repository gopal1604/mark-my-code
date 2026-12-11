import assert from 'node:assert/strict';
import test from 'node:test';
import { annotationLabels, colorLabel, colors } from '../src/core/model';

test('labels list the category, then tags', () => {
  assert.deepEqual(annotationLabels({ category: 'Revisit', tags: ['api', 'perf'] }), ['Revisit', '#api', '#perf']);
  assert.deepEqual(annotationLabels({ category: '', tags: ['api'] }), ['#api']);
  assert.deepEqual(annotationLabels({ category: '', tags: [] }), []);
});

test('color labels are capitalized', () => {
  assert.deepEqual(colors.map(colorLabel), ['Amber', 'Mint', 'Blue', 'Rose']);
});
