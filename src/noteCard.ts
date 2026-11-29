import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import * as vscode from 'vscode';
import { swatches, type LocatedAnnotation } from './decorations';

export const noteCardViewId = 'codeMargins.notePreview';

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class NoteCard implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private note?: LocatedAnnotation;
  private nonce = '';
  private html = '';

  constructor(private readonly media: vscode.Uri) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.nonce = randomBytes(16).toString('hex');
    view.webview.options = { enableScripts: false, localResourceRoots: [this.media] };
    view.onDidDispose(() => {
      if (view !== this.view) return;
      this.view = undefined;
      this.html = '';
    });
    this.render(this.note);
  }

  get isVisible(): boolean {
    return this.view?.visible === true;
  }

  async show(note?: LocatedAnnotation): Promise<void> {
    this.render(note);
    if (this.view) this.view.show(true);
    else await vscode.commands.executeCommand(`${noteCardViewId}.focus`);
  }

  render(note?: LocatedAnnotation): void {
    this.note = note;
    if (!this.view) return;
    const { webview } = this.view;
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.media, 'noteCard.css'));
    const styles = note ? this.accentStyles(note) : '';
    const content = note ? this.card(note) : '<p class="empty">Click an annotated line to read its note here.</p>';
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${this.nonce}';">
  <link rel="stylesheet" href="${css}">
  ${styles}
  <title>Note Preview</title>
</head>
<body><main aria-label="Annotation preview">${content}</main></body>
</html>`;
    if (html === this.html) return;
    this.html = html;
    webview.html = html;
  }

  private accentStyles({ annotation }: LocatedAnnotation): string {
    const colors = swatches();
    const accent = colors.find(({ name }) => name === annotation.color) ?? colors[0];
    return `<style nonce="${this.nonce}">:root{--note-light:${accent.light};--note-dark:${accent.dark};}</style>`;
  }

  private card({ annotation, range }: LocatedAnnotation): string {
    const path = annotation.file || basename(annotation.scope.root);
    const labels = [annotation.category, ...annotation.tags.map((tag) => `#${tag}`)].filter(Boolean);
    return `<article class="note-card" aria-labelledby="note-title">
  <header>
    <h1 id="note-title"><span class="bubble" aria-hidden="true"></span>My annotation · Line ${range.start.line + 1}</h1>
    <p class="path">${escapeText(path)}</p>
  </header>
  <div class="note-text">${escapeText(annotation.note)}</div>
  ${labels.length ? `<p class="labels">${labels.map(escapeText).join(' · ')}</p>` : ''}
</article>`;
  }
}
