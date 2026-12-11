import { extname } from 'node:path';
import { annotationLabels, type Details } from './model';

/** One annotation as written to an export. */
export interface ExportedAnnotation extends Omit<Details, 'color'> {
  /** The scope label, such as `app · main`. */
  scope: string;
  file: string;
  /** One-based line number. */
  line: number;
  detached: boolean;
  /** The annotated code. */
  code: string;
}

/** A code fence longer than any backtick run in `code`, so the code cannot end it early. */
function fence(code: string): string {
  const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longestRun + 1));
}

function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Renders annotations as a Markdown document, grouped by scope and file and sorted by line. */
export function annotationsToMarkdown(annotations: ExportedAnnotation[], exportedAt: Date): string {
  const sorted = [...annotations].sort(
    (a, b) => a.scope.localeCompare(b.scope) || a.file.localeCompare(b.file) || a.line - b.line,
  );
  const count = `${sorted.length} annotation${sorted.length === 1 ? '' : 's'}`;
  const lines = ['# Mark My Code annotations', '', `Exported on ${localDate(exportedAt)}. ${count}.`];
  let scope: string | undefined;
  let file: string | undefined;
  for (const annotation of sorted) {
    if (annotation.scope !== scope) {
      scope = annotation.scope;
      file = undefined;
      lines.push('', `## ${scope}`);
    }
    if (annotation.file !== file) {
      file = annotation.file;
      lines.push('', `### \`${file}\``);
    }
    const location = annotation.detached ? `Line ${annotation.line} (detached)` : `Line ${annotation.line}`;
    const kind = annotation.note ? [] : ['Highlight'];
    lines.push('', `#### ${[location, ...kind, ...annotationLabels(annotation)].join(' · ')}`);
    if (annotation.note) lines.push('', annotation.note);
    const code = annotation.code.replace(/\s+$/, '');
    const marker = fence(code);
    lines.push('', `${marker}${extname(annotation.file).slice(1)}`, code, marker);
  }
  return `${lines.join('\n')}\n`;
}
