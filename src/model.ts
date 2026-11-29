export const colors = ['amber', 'mint', 'blue', 'rose'] as const;
export type Color = typeof colors[number];
export const categories = ['Important', 'Understood', 'Confusing', 'Revisit'] as const;
export type Category = typeof categories[number];

export interface Scope {
  kind: 'git' | 'folder' | 'file';
  root: string;
  ref: string;
}

export function scopeKey(scope: Scope): string {
  return JSON.stringify([scope.kind, scope.root, scope.ref]);
}

export interface Point {
  line: number;
  column: number;
}

export interface Anchor {
  text: string;
  before: string;
  after: string;
  start: Point;
  end: Point;
  digest: string;
  uniqueLineSelection?: boolean;
}

export interface Details {
  note: string;
  color: Color;
  category: Category | '';
  tags: string[];
}

export interface NewAnnotation extends Details {
  scope: Scope;
  file: string;
  anchor: Anchor;
}

export interface Annotation extends NewAnnotation {
  id: string;
  revision: number;
  updatedAt: number;
}
