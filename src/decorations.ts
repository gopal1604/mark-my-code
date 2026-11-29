import * as vscode from 'vscode';
import { colors, type Annotation, type Color } from './model';
import type { Swatch } from './protocol';

export interface LocatedAnnotation {
  annotation: Annotation;
  range: vscode.Range;
}

export function lastAnnotatedLine(range: vscode.Range): number {
  return range.end.character === 0 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line;
}

const defaults: Record<Color, [string, string]> = {
  amber: ['#C78A00', '#FFCB55'], mint: ['#008B65', '#59DBA6'],
  blue: ['#1571C6', '#70BBFF'], rose: ['#BE427D', '#F386B6'],
};

function hex(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

export function swatches(): Swatch[] {
  const custom = vscode.workspace.getConfiguration('codeMargins').get<Partial<Record<Color, Partial<Omit<Swatch, 'name'>>>>>('colors');
  return colors.map((name) => ({
    name,
    light: hex(custom?.[name]?.light, defaults[name][0]),
    dark: hex(custom?.[name]?.dark, defaults[name][1]),
  }));
}

export function noteBody(annotation: Annotation): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString();
  const labels = [annotation.category, ...annotation.tags.map((tag) => `#${tag}`)].filter(Boolean).join(' · ');
  if (annotation.note) markdown.appendText(annotation.note);
  if (annotation.note && labels) markdown.appendMarkdown('\n\n');
  if (labels) markdown.appendText(labels);
  return markdown;
}

function hover(annotation: Annotation, line: number): vscode.MarkdownString | undefined {
  if (!annotation.note && !annotation.category && annotation.tags.length === 0) return undefined;
  const markdown = new vscode.MarkdownString();
  markdown.appendMarkdown(`**My annotation · Line ${line + 1}**\n\n`);
  markdown.appendMarkdown(noteBody(annotation).value);
  return markdown;
}

export class Decorations implements vscode.Disposable {
  private readonly highlights = new Map<Color, vscode.TextEditorDecorationType>();
  private readonly hover = vscode.window.createTextEditorDecorationType({});
  private readonly gutter: vscode.TextEditorDecorationType;
  private readonly inline: vscode.TextEditorDecorationType;
  private wholeLine = true;

  constructor(extensionUri: vscode.Uri) {
    this.gutter = vscode.window.createTextEditorDecorationType({
      gutterIconSize: 'contain',
      light: { gutterIconPath: vscode.Uri.joinPath(extensionUri, 'media', 'gutter-light.svg') },
      dark: { gutterIconPath: vscode.Uri.joinPath(extensionUri, 'media', 'gutter-dark.svg') },
    });
    this.inline = vscode.window.createTextEditorDecorationType({
      after: { margin: '0 0 0 1.2em', color: new vscode.ThemeColor('editorCodeLens.foreground'), fontStyle: 'italic' },
    });
    this.configure();
  }

  configure(): void {
    for (const decoration of this.highlights.values()) decoration.dispose();
    const settings = vscode.workspace.getConfiguration('codeMargins');
    this.wholeLine = settings.get<string>('highlightStyle', 'line') === 'line';
    const raw = settings.get<number>('highlightOpacity', 0.24);
    const alpha = Math.round(Math.max(0.05, Math.min(0.5, Number.isFinite(raw) ? raw : 0.24)) * 255).toString(16).padStart(2, '0');
    for (const { name, light, dark } of swatches()) {
      this.highlights.set(name, vscode.window.createTextEditorDecorationType({
        isWholeLine: this.wholeLine,
        light: { backgroundColor: light + alpha },
        dark: { backgroundColor: dark + alpha },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      }));
    }
  }

  render(editor: vscode.TextEditor, annotations: LocatedAnnotation[], nativeMarker?: { id: string; line: number }): void {
    const settings = vscode.workspace.getConfiguration('codeMargins');
    const showGutter = settings.get<boolean>('gutterIndicators', true);
    const showInline = settings.get<boolean>('inlinePreviews', false);
    const highlights = new Map<Color, vscode.Range[]>(colors.map((color) => [color, []]));
    const occupiedLines = new Set<number>();
    const hovers: vscode.DecorationOptions[] = [];
    const gutter = new Map<number, vscode.Range>();
    const previews = new Map<number, vscode.DecorationOptions>();
    for (const { annotation, range } of [...annotations].sort((a, b) => b.annotation.updatedAt - a.annotation.updatedAt)) {
      const last = lastAnnotatedLine(range);
      const ranges = highlights.get(annotation.color);
      if (this.wholeLine) {
        // Keep a single color per line when selections overlap.
        for (let line = range.start.line; line <= last; line++) {
          if (occupiedLines.has(line)) continue;
          occupiedLines.add(line);
          ranges?.push(editor.document.lineAt(line).range);
        }
      } else {
        ranges?.push(range);
      }
      const hoverMessage = hover(annotation, range.start.line);
      if (hoverMessage) hovers.push({ range, hoverMessage });
      if (showGutter && annotation.id !== nativeMarker?.id && range.start.line !== nativeMarker?.line) {
        gutter.set(range.start.line, editor.document.lineAt(range.start.line).range);
      }
      if (showInline && annotation.note) {
        if (previews.has(last)) continue;
        const lineEnd = editor.document.lineAt(last).range.end;
        const note = annotation.note.replace(/\s+/g, ' ').trim();
        previews.set(last, {
          range: new vscode.Range(lineEnd, lineEnd),
          renderOptions: { after: { contentText: note.length > 84 ? `${note.slice(0, 81)}…` : note } },
        });
      }
    }
    for (const [color, decoration] of this.highlights) editor.setDecorations(decoration, highlights.get(color) ?? []);
    editor.setDecorations(this.hover, hovers);
    editor.setDecorations(this.gutter, [...gutter.values()]);
    editor.setDecorations(this.inline, [...previews.values()]);
  }

  dispose(): void {
    for (const decoration of this.highlights.values()) decoration.dispose();
    this.hover.dispose();
    this.gutter.dispose();
    this.inline.dispose();
  }
}
