// Messages between the extension host and the sidebar webview (`webview/sidebar.ts`).
// Also compiled into the webview, so import only from modules without Node.js or `vscode` dependencies.
import {
  categories,
  colors,
  maxNoteLength,
  maxTagsLength,
  type Category,
  type Color,
  type Details,
} from './core/model';

export interface Swatch {
  name: Color;
  light: string;
  dark: string;
}

export interface ScopeOption {
  key: string;
  label: string;
  /** The scope root path. */
  description: string;
}

/** One annotation as listed in the sidebar. */
export interface Entry extends Details {
  id: string;
  /** The scope key. */
  scope: string;
  file: string;
  /** One-based line number. */
  line: number;
  excerpt: string;
  /** Why the annotation cannot be found in its file, if it cannot. */
  detached?: string;
}

/** Everything the sidebar shows. Sent in full after every refresh. */
export interface Snapshot {
  scopes: ScopeOption[];
  entries: Entry[];
  colors: Swatch[];
  categories: readonly Category[];
  hidden: boolean;
  /** True until the first refresh finishes. */
  loading?: boolean;
  problem?: string;
}

/** The annotation form. `token` ties form messages to the draft that opened it. */
export interface Form extends Details {
  token: string;
  title: string;
  location: string;
  excerpt: string;
  editing: boolean;
}

/** Messages from the extension host to the webview. */
export type ToView =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'form'; form: Form }
  | { type: 'closeForm'; token: string }
  /** An empty message clears the error and only re-enables the form buttons. */
  | { type: 'formError'; token: string; message: string };

/** Actions on a listed annotation. */
export type EntryAction = 'jump' | 'edit' | 'reattach' | 'delete';

/** Messages from the webview to the extension host. The host validates them before use. */
export type FromView =
  | { type: 'ready' }
  | { type: EntryAction; id: string }
  | { type: 'save'; token: string; note: string; color: string; category: string; tags: string }
  | { type: 'cancel' | 'delete'; token: string };

/** Validates the form fields of a `save` message. Trims the note and deduplicates tags, ignoring case and leading `#`. */
export function parseDetails(message: unknown): Details | undefined {
  if (typeof message !== 'object' || message === null) return undefined;
  const { note, color, category, tags } = message as Record<string, unknown>;
  if (typeof note !== 'string' || note.length > maxNoteLength) return undefined;
  if (typeof tags !== 'string' || tags.length > maxTagsLength) return undefined;
  const validColor = colors.find((value) => value === color);
  const validCategory = category === '' ? '' : categories.find((value) => value === category);
  if (!validColor || validCategory === undefined) return undefined;
  const unique = new Map<string, string>();
  for (const raw of tags.split(',')) {
    const tag = raw.trim().replace(/^#+/, '').trim();
    if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
  }
  return { note: note.trim(), color: validColor, category: validCategory, tags: [...unique.values()] };
}
