import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { swatches } from '../config';
import { previewViewId } from '../contributions';
import { annotationLabels } from '../core/model';
import { displayPath } from '../core/scopes';
import { noteTitle, type LocatedAnnotation } from './decorations';

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The Note Preview panel. Shows one note as static HTML, with scripts disabled. */
export class NoteCard implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private note?: LocatedAnnotation;
  private nonce = '';
  /** The HTML last assigned. Assigning identical HTML would still reload the webview. */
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
    else await vscode.commands.executeCommand(`${previewViewId}.focus`);
  }

  render(note?: LocatedAnnotation): void {
    this.note = note;
    if (!this.view) return;
    const { webview } = this.view;
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.media, 'noteCard.css'));
    const style = note ? this.accentStyle(note) : '';
    const content = note ? this.card(note) : '<p class="empty">Click an annotated line to read its note here.</p>';
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${this.nonce}';">
  <link rel="stylesheet" href="${css}">
  ${style}
  <title>Note Preview</title>
</head>
<body><main aria-label="Annotation preview">${content}</main></body>
</html>`;
    if (html === this.html) return;
    this.html = html;
    webview.html = html;
  }

  private accentStyle({ annotation }: LocatedAnnotation): string {
    const all = swatches();
    const accent = all.find(({ name }) => name === annotation.color) ?? all[0];
    return `<style nonce="${this.nonce}">:root{--note-light:${accent.light};--note-dark:${accent.dark};}</style>`;
  }

  private card({ annotation, range }: LocatedAnnotation): string {
    const labels = annotationLabels(annotation);
    return `<article class="note-card" aria-labelledby="note-title">
  <header>
    <h1 id="note-title"><span class="bubble" aria-hidden="true"></span>${escapeHtml(noteTitle(range))}</h1>
    <p class="path">${escapeHtml(displayPath(annotation))}</p>
  </header>
  <div class="note-text">${escapeHtml(annotation.note)}</div>
  ${labels.length ? `<p class="labels">${labels.map(escapeHtml).join(' · ')}</p>` : ''}
</article>`;
  }
}
