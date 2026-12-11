import * as vscode from 'vscode';
import { highlightAlpha, highlightsWholeLines, showsGutterIndicators, showsInlinePreviews, swatches } from '../config';
import { commandPrefix } from '../contributions';
import { annotationLabels, colors, type Annotation, type Color } from '../core/model';

/** An annotation and where it currently is in an open document. */
export interface LocatedAnnotation {
  annotation: Annotation;
  range: vscode.Range;
}

/** Longest inline preview, in characters, before it is cut with an ellipsis. */
const inlinePreviewLength = 84;
/** Commands that hover links may run. Each takes an annotation ID. */
const hoverCommands = ['openNotePreview', 'editAnnotation', 'deleteAnnotation'] as const;

/** The last line with selected text. A range that ends at column 0 does not include its end line. */
export function lastAnnotatedLine(range: vscode.Range): number {
  return range.end.character === 0 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line;
}

/** The heading of a note in hovers, inline threads, and the Note Preview panel. */
export function noteTitle(range: vscode.Range): string {
  return `My annotation · Line ${range.start.line + 1}`;
}

/** The note text followed by its labels. User text is escaped, never rendered as Markdown. */
export function noteBody(annotation: Annotation): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString();
  const labels = annotationLabels(annotation).join(' · ');
  if (annotation.note) markdown.appendText(annotation.note);
  if (annotation.note && labels) markdown.appendMarkdown('\n\n');
  if (labels) markdown.appendText(labels);
  return markdown;
}

function commandLink(label: string, command: (typeof hoverCommands)[number], id: string): string {
  const args = encodeURIComponent(JSON.stringify([id]));
  return `[${label}](command:${commandPrefix}.${command}?${args})`;
}

/** The note, its labels, and links to act on the annotation. */
function hoverMessage(annotation: Annotation, range: vscode.Range): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString();
  markdown.isTrusted = { enabledCommands: hoverCommands.map((command) => `${commandPrefix}.${command}`) };
  markdown.appendMarkdown(`**${noteTitle(range)}**\n\n`);
  const body = noteBody(annotation).value;
  if (body) markdown.appendMarkdown(`${body}\n\n`);
  const links = [
    annotation.note ? commandLink('Open in Preview', 'openNotePreview', annotation.id) : undefined,
    commandLink(annotation.note ? 'Edit' : 'Add Note', 'editAnnotation', annotation.id),
    commandLink('Delete', 'deleteAnnotation', annotation.id),
  ];
  markdown.appendMarkdown(links.filter(Boolean).join(' · '));
  return markdown;
}

function inlinePreview(note: string): string {
  const text = note.replace(/\s+/g, ' ').trim();
  return text.length > inlinePreviewLength ? `${text.slice(0, inlinePreviewLength - 3)}…` : text;
}

/** Draws annotations in editors: highlights, gutter icons, hovers, and optional inline previews. */
export class Decorations implements vscode.Disposable {
  private readonly highlights = new Map<Color, vscode.TextEditorDecorationType>();
  private readonly hovers = vscode.window.createTextEditorDecorationType({});
  private readonly gutter: vscode.TextEditorDecorationType;
  private readonly inlinePreviews = vscode.window.createTextEditorDecorationType({
    after: { margin: '0 0 0 1.2em', color: new vscode.ThemeColor('editorCodeLens.foreground'), fontStyle: 'italic' },
  });
  private wholeLine = true;

  constructor(extensionUri: vscode.Uri) {
    const icon = (name: string) => vscode.Uri.joinPath(extensionUri, 'media', name);
    this.gutter = vscode.window.createTextEditorDecorationType({
      gutterIconSize: 'contain',
      light: { gutterIconPath: icon('gutter-light.svg') },
      dark: { gutterIconPath: icon('gutter-dark.svg') },
    });
    this.configure();
  }

  /** Recreates the highlight styles from the current settings. */
  configure(): void {
    for (const decoration of this.highlights.values()) decoration.dispose();
    this.wholeLine = highlightsWholeLines();
    const alpha = highlightAlpha();
    for (const { name, light, dark } of swatches()) {
      this.highlights.set(
        name,
        vscode.window.createTextEditorDecorationType({
          isWholeLine: this.wholeLine,
          light: { backgroundColor: light + alpha },
          dark: { backgroundColor: dark + alpha },
          rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
        }),
      );
    }
  }

  /**
   * Replaces the decorations in `editor` with `annotations`.
   * `nativeMarker` is an open inline thread, which draws its own gutter icon.
   */
  render(
    editor: vscode.TextEditor,
    annotations: LocatedAnnotation[],
    nativeMarker?: { id: string; line: number },
  ): void {
    const { document } = editor;
    const showGutter = showsGutterIndicators();
    const showInline = showsInlinePreviews();
    const highlights = new Map<Color, vscode.Range[]>(colors.map((color) => [color, []]));
    const highlightedLines = new Set<number>();
    const hovers: vscode.DecorationOptions[] = [];
    const gutter = new Map<number, vscode.Range>();
    const previews = new Map<number, vscode.DecorationOptions>();
    // Newest first, so the newest annotation keeps its color where whole-line highlights overlap.
    const newestFirst = [...annotations].sort((a, b) => b.annotation.updatedAt - a.annotation.updatedAt);
    for (const { annotation, range } of newestFirst) {
      const lastLine = lastAnnotatedLine(range);
      const ranges = highlights.get(annotation.color);
      if (this.wholeLine) {
        for (let line = range.start.line; line <= lastLine; line++) {
          if (highlightedLines.has(line)) continue;
          highlightedLines.add(line);
          ranges?.push(document.lineAt(line).range);
        }
      } else {
        ranges?.push(range);
      }
      // With whole-line highlights the hover covers the whole line too, matching what the user sees.
      const hoverRange = this.wholeLine
        ? new vscode.Range(range.start.line, 0, lastLine, document.lineAt(lastLine).range.end.character)
        : range;
      hovers.push({ range: hoverRange, hoverMessage: hoverMessage(annotation, range) });
      if (showGutter && annotation.id !== nativeMarker?.id && range.start.line !== nativeMarker?.line) {
        gutter.set(range.start.line, document.lineAt(range.start.line).range);
      }
      if (showInline && annotation.note && !previews.has(lastLine)) {
        const lineEnd = document.lineAt(lastLine).range.end;
        previews.set(lastLine, {
          range: new vscode.Range(lineEnd, lineEnd),
          renderOptions: { after: { contentText: inlinePreview(annotation.note) } },
        });
      }
    }
    for (const [color, decoration] of this.highlights) editor.setDecorations(decoration, highlights.get(color) ?? []);
    editor.setDecorations(this.hovers, hovers);
    editor.setDecorations(this.gutter, [...gutter.values()]);
    editor.setDecorations(this.inlinePreviews, [...previews.values()]);
  }

  dispose(): void {
    for (const decoration of this.highlights.values()) decoration.dispose();
    this.hovers.dispose();
    this.gutter.dispose();
    this.inlinePreviews.dispose();
  }
}
