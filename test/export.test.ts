import assert from 'node:assert/strict';
import test from 'node:test';
import { annotationsToMarkdown, type ExportedAnnotation } from '../src/core/export';

const base: ExportedAnnotation = {
  scope: 'shop · main',
  file: 'src/cart.ts',
  line: 1,
  detached: false,
  note: '',
  category: '',
  tags: [],
  code: '',
};

test('exports group annotations by scope and file, sorted by line', () => {
  const markdown = annotationsToMarkdown(
    [
      { ...base, line: 9, note: 'Second note.', category: 'Revisit', tags: ['tax'], code: 'applyTax(total)' },
      { ...base, line: 2, code: 'const total = 0;\n' },
      { ...base, file: 'src/legacy.py', line: 4, detached: true, note: 'Gone?', code: 'charge()' },
    ],
    new Date(2026, 11, 11),
  );
  assert.equal(
    markdown,
    [
      '# Mark My Code annotations',
      '',
      'Exported on 2026-12-11. 3 annotations.',
      '',
      '## shop · main',
      '',
      '### `src/cart.ts`',
      '',
      '#### Line 2 · Highlight',
      '',
      '```ts',
      'const total = 0;',
      '```',
      '',
      '#### Line 9 · Revisit · #tax',
      '',
      'Second note.',
      '',
      '```ts',
      'applyTax(total)',
      '```',
      '',
      '### `src/legacy.py`',
      '',
      '#### Line 4 (detached)',
      '',
      'Gone?',
      '',
      '```py',
      'charge()',
      '```',
      '',
    ].join('\n'),
  );
});

test('a code fence is longer than any backtick run in the code', () => {
  const markdown = annotationsToMarkdown(
    [{ ...base, file: 'README.md', code: 'Use ```js blocks``` here' }],
    new Date(),
  );
  assert.match(markdown, /\n````md\nUse ```js blocks``` here\n````\n$/);
});
