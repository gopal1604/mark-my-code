import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { captureAnchor, SourceText } from '../src/core/anchor';
import type { NewAnnotation, Scope } from '../src/core/model';
import { AnnotationStore } from '../src/core/store';

function annotation(scope: Scope): NewAnnotation {
  return {
    scope,
    file: 'src/example.ts',
    anchor: captureAnchor(new SourceText('let quality = 10;'), { line: 0, column: 4 }, { line: 0, column: 11 }),
    note: 'Check this later\nKeep the second line.',
    color: 'mint',
    category: 'Revisit',
    tags: ['learning', 'example'],
  };
}

test('notes survive reopening and are isolated by checkout and full Git ref', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'mark-my-code-store-'));
  const path = join(fixture, 'storage', 'annotations.sqlite');
  const root = join(fixture, 'source');
  const main: Scope = { kind: 'git', root, ref: 'refs/heads/main' };
  try {
    await writeFile(join(fixture, 'code.ts'), 'let quality = 10;');
    const first = new AnnotationStore(path);
    const note = first.create(annotation(main));
    const branch = { ...main, ref: 'refs/heads/feature/new' };
    first.create({ ...annotation(branch), note: 'Branch-only note' });
    first.close();

    const reopened = new AnnotationStore(path);
    try {
      assert.deepEqual(reopened.list(main), [note]);
      assert.deepEqual(reopened.get(note.id), note);
      assert.deepEqual(
        reopened.list(branch).map(({ note }) => note),
        ['Branch-only note'],
      );
      assert.deepEqual(reopened.list({ ...main, root: '/another/checkout' }), []);
      assert.deepEqual(reopened.list({ ...main, ref: 'commit:012345' }), []);
      assert.deepEqual(reopened.repositoryRoots(), [root]);
      assert.deepEqual((await readdir(fixture)).sort(), ['code.ts', 'storage']);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('concurrent windows keep separate inserts and reject stale edits and deletes', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'mark-my-code-store-'));
  const path = join(fixture, 'annotations.sqlite');
  const first = new AnnotationStore(path);
  const second = new AnnotationStore(path);
  const folder: Scope = { kind: 'folder', root: '/notes', ref: '' };
  try {
    const original = first.create(annotation(folder));
    const extra = second.create({ ...annotation(folder), note: 'Independent note' });
    assert.equal(first.list(folder).length, 2);
    assert.equal(second.update(original, { note: 'New text', file: 'renamed.ts' }), true);
    assert.equal(first.update(original, { note: 'Stale text' }), false);
    assert.equal(first.remove(original), false);
    const updated = first.get(original.id);
    assert.ok(updated);
    assert.equal(updated.note, 'New text');
    assert.equal(updated.file, 'renamed.ts');
    assert.equal(updated.revision, 2);
    assert.deepEqual(updated.anchor, original.anchor);
    assert.equal(first.remove(updated), true);
    assert.equal(second.get(updated.id), undefined);
    assert.equal(second.update(updated, { note: 'Do not resurrect' }), false);
    assert.deepEqual(first.list(folder), [extra]);
  } finally {
    first.close();
    second.close();
    await rm(fixture, { recursive: true, force: true });
  }
});
