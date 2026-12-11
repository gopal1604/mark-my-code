import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Scope } from '../src/core/model';
import { displayPath, RepositoryScan, scopeFromKey, scopeKey, scopeLabel } from '../src/core/scopes';

test('Git metadata identifies nested roots, linked worktrees, unborn branches, and detached HEAD', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'mark-my-code-git-'));
  const root = join(fixture, 'repo');
  const head = join(root, '.git', 'HEAD');
  const worktree = join(fixture, 'worktree');
  const worktreeGit = join(root, '.git', 'worktrees', 'worktree');
  try {
    await mkdir(worktreeGit, { recursive: true });
    await mkdir(join(root, 'src'));
    await mkdir(worktree);
    await writeFile(head, 'ref: refs/heads/main\n');
    await writeFile(join(worktree, '.git'), 'gitdir: ../repo/.git/worktrees/worktree\n');
    await writeFile(join(worktreeGit, 'HEAD'), 'ref: refs/heads/feature/topic\n');
    assert.deepEqual(await new RepositoryScan().find(join(root, 'src')), {
      scope: { kind: 'git', root, ref: 'refs/heads/main' },
      head,
    });
    assert.deepEqual((await new RepositoryScan().find(worktree))?.scope, {
      kind: 'git',
      root: worktree,
      ref: 'refs/heads/feature/topic',
    });
    await writeFile(head, `${'a'.repeat(40)}\n`);
    assert.equal((await new RepositoryScan().find(root))?.scope.ref, `commit:${'a'.repeat(40)}`);
    assert.equal(await new RepositoryScan().find(fixture), undefined);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('Git branch scopes preserve trailing and internal Unicode whitespace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mark-my-code-git-'));
  const git = join(root, '.git');
  const head = join(git, 'HEAD');
  try {
    await mkdir(git);
    const branches = ['topic', 'topic ', 'topic branch'];
    const keys = new Set<string>();
    for (const [index, branch] of branches.entries()) {
      const ref = `refs/heads/${branch}`;
      await writeFile(head, `ref: ${ref}${index === 0 ? '\n' : '\r\n'}`);
      const repository = await new RepositoryScan().find(root);
      assert.ok(repository);
      assert.equal(repository.scope.ref, ref);
      keys.add(scopeKey(repository.scope));
    }
    assert.equal(keys.size, branches.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('scope keys round-trip', () => {
  const scope: Scope = { kind: 'git', root: join(tmpdir(), 'app'), ref: 'refs/heads/main' };
  assert.deepEqual(scopeFromKey(scopeKey(scope)), scope);
});

test('scope labels name the folder and the branch or detached commit', () => {
  const root = join(tmpdir(), 'app');
  assert.equal(scopeLabel({ kind: 'git', root, ref: 'refs/heads/feature/login' }), 'app · feature/login');
  assert.equal(
    scopeLabel({ kind: 'git', root, ref: `commit:0123456789${'a'.repeat(30)}` }),
    'app · Detached HEAD (01234567)',
  );
  assert.equal(scopeLabel({ kind: 'folder', root: join(tmpdir(), 'notes'), ref: '' }), 'notes');
  assert.equal(scopeLabel({ kind: 'file', root: join(tmpdir(), 'scratch.ts'), ref: '' }), 'scratch.ts');
});

test('display paths are scope-relative, or the file name for a standalone file', () => {
  const folder: Scope = { kind: 'folder', root: join(tmpdir(), 'app'), ref: '' };
  assert.equal(displayPath({ scope: folder, file: 'src/main.ts' }), 'src/main.ts');
  assert.equal(
    displayPath({ scope: { kind: 'file', root: join(tmpdir(), 'scratch.ts'), ref: '' }, file: '' }),
    'scratch.ts',
  );
});
