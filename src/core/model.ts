// Annotation data types and constants. Also compiled into the sidebar webview, so keep it free of imports.

export const colors = ['amber', 'mint', 'blue', 'rose'] as const;
export type Color = (typeof colors)[number];

export const categories = ['Important', 'Understood', 'Confusing', 'Revisit'] as const;
export type Category = (typeof categories)[number];

/** Built-in swatch values. They must match the `markMyCode.colors` default in package.json (checked by tests). */
export const defaultSwatches: Readonly<Record<Color, { light: string; dark: string }>> = {
  amber: { light: '#C78A00', dark: '#FFCB55' },
  mint: { light: '#008B65', dark: '#59DBA6' },
  blue: { light: '#1571C6', dark: '#70BBFF' },
  rose: { light: '#BE427D', dark: '#F386B6' },
};

/** Size limits shared by the sidebar form and the extension host. */
export const maxNoteLength = 10_000;
export const maxTagsLength = 600;
export const maxExcerptLength = 500;

/**
 * The repository, folder, or file an annotation belongs to. Only annotations in an active scope are shown.
 * - `git`: a checkout or linked worktree. `ref` is `refs/heads/<branch>`, or `commit:<sha>` for a detached HEAD.
 * - `folder`: a workspace folder outside Git. `ref` is empty.
 * - `file`: a standalone file outside any folder. `ref` is empty.
 */
export interface Scope {
  kind: 'git' | 'folder' | 'file';
  root: string;
  ref: string;
}

/** A zero-based line and UTF-16 column, like `vscode.Position`. */
export interface Point {
  line: number;
  column: number;
}

/** What is needed to find a selection again after its file changes. See `anchor.ts`. */
export interface Anchor {
  /** The selected text. */
  text: string;
  /** Text just before the selection. */
  before: string;
  /** Text just after the selection. */
  after: string;
  start: Point;
  end: Point;
  /** SHA-256 of the whole file when the anchor was captured. */
  digest: string;
  /** Whether the selection covered complete lines and was unique in its file. Absent in older records. */
  uniqueLineSelection?: boolean;
}

/** The part of an annotation the user edits in the form. */
export interface Details {
  note: string;
  color: Color;
  category: Category | '';
  tags: string[];
}

export interface NewAnnotation extends Details {
  scope: Scope;
  /** Path relative to `scope.root`, with `/` separators. Empty for a `file` scope. */
  file: string;
  anchor: Anchor;
}

export interface Annotation extends NewAnnotation {
  id: string;
  /** Increases on every write. An update or delete based on an older revision is rejected. */
  revision: number;
  updatedAt: number;
}

export function colorLabel(color: Color): string {
  return color[0].toUpperCase() + color.slice(1);
}

/** The category and `#tag` labels shown with a note, in display order. */
export function annotationLabels({ category, tags }: Pick<Details, 'category' | 'tags'>): string[] {
  return [category, ...tags.map((tag) => `#${tag}`)].filter(Boolean);
}
