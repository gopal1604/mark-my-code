import type { Category, Color, Details } from './model';

export interface Swatch {
  name: Color;
  light: string;
  dark: string;
}

export interface ScopeOption {
  key: string;
  label: string;
  description: string;
}

export interface Entry extends Details {
  id: string;
  scope: string;
  file: string;
  line: number;
  excerpt: string;
  detached?: string;
}

export interface Snapshot {
  scopes: ScopeOption[];
  entries: Entry[];
  colors: Swatch[];
  categories: readonly Category[];
  hidden: boolean;
  problem?: string;
}

export interface Form extends Details {
  token: string;
  title: string;
  location: string;
  excerpt: string;
  editing: boolean;
}

export type ToView =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'form'; form: Form }
  | { type: 'closeForm'; token: string }
  | { type: 'formError'; token: string; message: string };
