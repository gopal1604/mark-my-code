import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { NewAnnotation, Scope } from './model';

const detachedRefPrefix = 'commit:';

/** The part of an annotation that says which file it is in. */
type FileLocation = Pick<NewAnnotation, 'scope' | 'file'>;

/** A stable string that identifies a scope. Stored with every annotation. */
export function scopeKey(scope: Scope): string {
  return JSON.stringify([scope.kind, scope.root, scope.ref]);
}

export function scopeFromKey(key: string): Scope {
  const [kind, root, ref] = JSON.parse(key) as [Scope['kind'], string, string];
  return { kind, root, ref };
}

/** A short scope name, such as `app · main` or `app · Detached HEAD (1a2b3c4d)`. */
export function scopeLabel(scope: Scope): string {
  const name = basename(scope.root) || scope.root;
  if (scope.kind !== 'git') return name;
  const ref = scope.ref.startsWith(detachedRefPrefix)
    ? `Detached HEAD (${scope.ref.slice(detachedRefPrefix.length, detachedRefPrefix.length + 8)})`
    : scope.ref.replace(/^refs\/heads\//, '');
  return `${name} · ${ref}`;
}

/** Whether `path` is `root` or inside it. */
export function contains(root: string, path: string): boolean {
  const remainder = relative(root, path);
  return remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder);
}

/** `path` relative to the scope root with `/` separators, as stored in annotations. */
export function fileInScope(scope: Scope, path: string): string {
  return relative(scope.root, path).split(sep).join('/');
}

export function absolutePath({ scope, file }: FileLocation): string {
  return resolve(scope.root, file);
}

/** The path shown to the user: relative to the scope, or the file name for a standalone file. */
export function displayPath({ scope, file }: FileLocation): string {
  return file || basename(scope.root);
}

interface Repository {
  scope: Scope;
  /** Path of the HEAD file. Watching it reveals branch switches. */
  head: string;
}

/**
 * Finds the Git repository containing a directory by reading `.git` metadata directly, without running `git`.
 * Results are cached for one refresh only, so external checkouts and new repositories are noticed on the next.
 */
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

    // Linked worktrees and submodules have a `.git` file that points to the real Git directory.
    let gitDirectory = marker;
    if (entry.isFile()) {
      const pointer = /^gitdir: (.+)$/m.exec((await readFile(marker, 'utf8')).trim());
      if (!pointer) throw new Error(`Invalid Git directory pointer at ${marker}`);
      gitDirectory = resolve(directory, pointer[1]);
    }
    const head = join(gitDirectory, 'HEAD');
    const contents = (await readFile(head, 'utf8')).replace(/\r?\n$/, '');
    // Git allows Unicode whitespace in ref names, including at the end of a component, but no ASCII control characters.
    // eslint-disable-next-line no-control-regex
    const symbolicRef = /^ref: (refs\/[^\u0000- \u007f]+)$/.exec(contents);
    if (symbolicRef) return { scope: { kind: 'git', root: directory, ref: symbolicRef[1] }, head };
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(contents)) {
      return { scope: { kind: 'git', root: directory, ref: `${detachedRefPrefix}${contents.toLowerCase()}` }, head };
    }
    throw new Error(`Invalid Git HEAD at ${head}`);
  }
}
