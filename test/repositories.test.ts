import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scopeKey } from '../src/model';
import { RepositoryScan } from '../src/repositories';

test('Git metadata identifies nested roots, linked worktrees, unborn branches, and detached HEAD', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'code-margins-git-'));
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
    assert.deepEqual(await new RepositoryScan().find(join(root, 'src')), { scope: { kind: 'git', root, ref: 'refs/heads/main' }, head });
    assert.deepEqual((await new RepositoryScan().find(worktree))?.scope, { kind: 'git', root: worktree, ref: 'refs/heads/feature/topic' });
    await writeFile(head, `${'a'.repeat(40)}\n`);
    assert.equal((await new RepositoryScan().find(root))?.scope.ref, `commit:${'a'.repeat(40)}`);
    assert.equal(await new RepositoryScan().find(fixture), undefined);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('Git branch scopes preserve trailing and internal Unicode whitespace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'code-margins-git-'));
  const git = join(root, '.git');
  const head = join(git, 'HEAD');
  try {
    await mkdir(git);
    const branches = ['topic', 'topic\u00a0', 'topic\u00a0branch'];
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
