import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Annotation, NewAnnotation, Scope } from './model';
import { scopeFromKey, scopeKey } from './scopes';

const schemaVersion = 1;
const columns = 'id, revision, updated_at, data';

interface AnnotationRow {
  id: string;
  revision: number;
  updated_at: number;
  /** JSON of the `NewAnnotation` fields. */
  data: string;
}

/** Fields that can change after creation. An annotation never moves to another scope. */
export type AnnotationChanges = Partial<Omit<NewAnnotation, 'scope'>>;

function deserialize(row: AnnotationRow): Annotation {
  return { ...(JSON.parse(row.data) as NewAnnotation), id: row.id, revision: row.revision, updatedAt: row.updated_at };
}

/**
 * Annotations in one SQLite file, shared by every VS Code window.
 * Updates and deletes name the revision they were based on and fail if another window changed it first.
 */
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
          PRAGMA user_version = ${schemaVersion};
          COMMIT;
        `);
      } else if (version !== schemaVersion) {
        throw new Error('This annotation database requires a newer version of Mark My Code.');
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** The annotations in a scope, most recently updated first. */
  list(scope: Scope): Annotation[] {
    const rows = this.db
      .prepare(`SELECT ${columns} FROM annotations WHERE scope_key = ? ORDER BY updated_at DESC, id`)
      .all(scopeKey(scope));
    return (rows as unknown as AnnotationRow[]).map(deserialize);
  }

  /** The roots of all Git scopes with annotations, used to find nested repositories. */
  repositoryRoots(): string[] {
    const roots = new Set<string>();
    for (const row of this.db.prepare('SELECT DISTINCT scope_key FROM annotations').iterate()) {
      const scope = scopeFromKey(String(row.scope_key));
      if (scope.kind === 'git') roots.add(scope.root);
    }
    return [...roots];
  }

  get(id: string): Annotation | undefined {
    const row = this.db.prepare(`SELECT ${columns} FROM annotations WHERE id = ?`).get(id);
    return row ? deserialize(row as unknown as AnnotationRow) : undefined;
  }

  create(data: NewAnnotation): Annotation {
    const id = randomUUID();
    const updatedAt = Date.now();
    this.db
      .prepare('INSERT INTO annotations (id, scope_key, revision, updated_at, data) VALUES (?, ?, 1, ?, ?)')
      .run(id, scopeKey(data.scope), updatedAt, JSON.stringify(data));
    return { ...data, id, revision: 1, updatedAt };
  }

  /** Applies `changes` to `previous`. Returns false if the annotation was changed or deleted since it was read. */
  update(previous: Annotation, changes: AnnotationChanges): boolean {
    const { id, revision, updatedAt: _updatedAt, ...previousData } = previous;
    const data: NewAnnotation = { ...previousData, ...changes };
    const result = this.db
      .prepare('UPDATE annotations SET revision = revision + 1, updated_at = ?, data = ? WHERE id = ? AND revision = ?')
      .run(Date.now(), JSON.stringify(data), id, revision);
    return result.changes === 1;
  }

  /** Deletes `previous`. Returns false if it was changed or deleted since it was read. */
  remove(previous: Annotation): boolean {
    const result = this.db
      .prepare('DELETE FROM annotations WHERE id = ? AND revision = ?')
      .run(previous.id, previous.revision);
    return result.changes === 1;
  }

  close(): void {
    this.db.close();
  }
}
