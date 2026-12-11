import assert from 'node:assert/strict';
import test from 'node:test';
import { maxNoteLength, maxTagsLength } from '../src/core/model';
import { parseDetails } from '../src/protocol';

test('form details are trimmed, and tags are deduplicated ignoring case and leading #', () => {
  const details = parseDetails({
    note: '  Check this\n',
    color: 'mint',
    category: 'Revisit',
    tags: ' #api, perf,, API ,##perf ',
  });
  assert.deepEqual(details, { note: 'Check this', color: 'mint', category: 'Revisit', tags: ['api', 'perf'] });
});

test('an empty category is allowed', () => {
  assert.equal(parseDetails({ note: '', color: 'amber', category: '', tags: '' })?.category, '');
});

test('invalid form details are rejected', () => {
  const valid = { note: 'Note', color: 'mint', category: '', tags: '' };
  const invalid: unknown[] = [
    null,
    'save',
    { ...valid, color: 'purple' },
    { ...valid, category: 'Other' },
    { ...valid, category: undefined },
    { ...valid, note: 42 },
    { ...valid, tags: ['api'] },
    { ...valid, note: 'x'.repeat(maxNoteLength + 1) },
    { ...valid, tags: 'x'.repeat(maxTagsLength + 1) },
  ];
  for (const message of invalid) assert.equal(parseDetails(message), undefined, JSON.stringify(message));
});
