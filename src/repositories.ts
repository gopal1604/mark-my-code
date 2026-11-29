import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Scope } from './model';

export function contains(root: string, path: string): boolean {
  const remainder = relative(root, path);
  return remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder);
}

export function fileInScope(scope: Scope, path: string): string {
  return relative(scope.root, path).split(sep).join('/');
}

interface Repository {
  scope: Scope;
  head: string;
}

// Cache discovery within one refresh only, so external checkouts and newly created repos are observed.
export class RepositoryScan {
  private readonly directories = new Map<string, Promise<Repository | undefined>>();

  find(directory: string): Promise<Repository | undefined> {
    let result = this.directories.get(directory);
    if (!result) {
      result = this.inspect(directory);
      this.directories.set(directory, result);
    }
    return result;
  }

  private async inspect(directory: string): Promise<Repository | undefined> {
    const marker = join(directory, '.git');
    const entry = await stat(marker).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (!entry) {
      const parent = dirname(directory);
      return parent === directory ? undefined : this.find(parent);
    }

    let gitDirectory = marker;
    if (entry.isFile()) {
      const pointer = /^gitdir: (.+)$/m.exec((await readFile(marker, 'utf8')).trim());
      if (!pointer) throw new Error(`Invalid Git directory pointer at ${marker}`);
      gitDirectory = resolve(directory, pointer[1]);
    }
    const head = join(gitDirectory, 'HEAD');
    const contents = (await readFile(head, 'utf8')).replace(/\r?\n$/, '');
    // Git allows Unicode whitespace in ref names, including at the end of a component.
    const symbolicRef = /^ref: (refs\/[^\u0000-\u0020\u007f]+)$/.exec(contents);
    if (symbolicRef) return { scope: { kind: 'git', root: directory, ref: symbolicRef[1] }, head };
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(contents)) {
      return { scope: { kind: 'git', root: directory, ref: `commit:${contents.toLowerCase()}` }, head };
    }
    throw new Error(`Invalid Git HEAD at ${head}`);
  }
}
