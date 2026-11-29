import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scopeKey, type Annotation, type NewAnnotation, type Scope } from './model';

interface RecordRow {
  id: string;
  revision: number;
  updated_at: number;
  data: string;
}

function deserialize(row: RecordRow): Annotation {
  return { ...JSON.parse(row.data) as NewAnnotation, id: row.id, revision: row.revision, updatedAt: row.updated_at };
}

export class AnnotationStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA busy_timeout = 500; PRAGMA journal_mode = WAL;');
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 0) {
        this.db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS annotations (
            id TEXT PRIMARY KEY,
            scope_key TEXT NOT NULL,
            revision INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            data TEXT NOT NULL
          ) STRICT;
          CREATE INDEX IF NOT EXISTS annotations_by_scope ON annotations(scope_key);
          PRAGMA user_version = 1;
          COMMIT;
        `);
      } else if (version !== 1) {
        throw new Error('This annotation database requires a newer version of Mark My Code.');
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  list(scope: Scope): Annotation[] {
    const rows = this.db.prepare('SELECT id, revision, updated_at, data FROM annotations WHERE scope_key = ? ORDER BY updated_at DESC, id').all(scopeKey(scope));
    return (rows as unknown as RecordRow[]).map(deserialize);
  }

  repositoryRoots(): string[] {
    const roots = new Set<string>();
    for (const row of this.db.prepare('SELECT DISTINCT scope_key FROM annotations').iterate()) {
      const [kind, root] = JSON.parse(String(row.scope_key)) as [Scope['kind'], string, string];
      if (kind === 'git') roots.add(root);
    }
    return [...roots];
  }

  get(id: string): Annotation | undefined {
    const row = this.db.prepare('SELECT id, revision, updated_at, data FROM annotations WHERE id = ?').get(id);
    return row ? deserialize(row as unknown as RecordRow) : undefined;
  }

  create(data: NewAnnotation): Annotation {
    const id = randomUUID();
    const updatedAt = Date.now();
    this.db.prepare('INSERT INTO annotations (id, scope_key, revision, updated_at, data) VALUES (?, ?, 1, ?, ?)')
      .run(id, scopeKey(data.scope), updatedAt, JSON.stringify(data));
    return { ...data, id, revision: 1, updatedAt };
  }

  update(previous: Annotation, changes: Partial<Pick<NewAnnotation, 'note' | 'color' | 'category' | 'tags' | 'anchor' | 'file'>>): boolean {
    const { id, revision, updatedAt: _updatedAt, ...previousData } = previous;
    const data = { ...previousData, ...changes };
    const result = this.db.prepare('UPDATE annotations SET revision = revision + 1, updated_at = ?, data = ? WHERE id = ? AND revision = ?')
      .run(Date.now(), JSON.stringify(data), id, revision);
    return result.changes === 1;
  }

  remove(previous: Annotation): boolean {
    return this.db.prepare('DELETE FROM annotations WHERE id = ? AND revision = ?').run(previous.id, previous.revision).changes === 1;
  }

  close(): void {
    this.db.close();
  }
}
