import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { sidebarViewId } from '../contributions';
import { maxNoteLength, maxTagsLength } from '../core/model';
import type { Form, Snapshot, ToView } from '../protocol';

function isReadyMessage(message: unknown): boolean {
  return typeof message === 'object' && message !== null && 'type' in message && message.type === 'ready';
}

/** The Annotations sidebar. Hosts the webview script in `webview/sidebar.ts` and relays its messages. */
export class Sidebar implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  /** The latest snapshot and open form, replayed whenever the webview loads. */
  private snapshot?: Snapshot;
  private form?: Form;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly receive: (message: unknown) => void,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const { webview } = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const scripts = vscode.Uri.joinPath(this.extensionUri, 'dist', 'client', 'webview');
    webview.options = { enableScripts: true, localResourceRoots: [media, scripts] };
    webview.onDidReceiveMessage((message: unknown) => {
      if (isReadyMessage(message)) this.replay();
      else this.receive(message);
    });
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
    webview.html = this.html(
      webview,
      webview.asWebviewUri(vscode.Uri.joinPath(media, 'sidebar.css')),
      webview.asWebviewUri(vscode.Uri.joinPath(scripts, 'sidebar.js')),
    );
  }

  render(snapshot: Snapshot): void {
    this.snapshot = snapshot;
    this.post({ type: 'snapshot', snapshot });
  }

  /** Reveals the sidebar and opens the annotation form. */
  async edit(form: Form): Promise<void> {
    this.form = form;
    await vscode.commands.executeCommand(`${sidebarViewId}.focus`);
    this.post({ type: 'form', form });
  }

  closeForm(token: string): void {
    if (this.form?.token !== token) return;
    this.form = undefined;
    this.post({ type: 'closeForm', token });
  }

  /** Shows an error in the form and re-enables its buttons. An empty message only re-enables them. */
  formError(token: string, message: string): void {
    this.post({ type: 'formError', token, message });
  }

  private replay(): void {
    if (this.snapshot) this.post({ type: 'snapshot', snapshot: this.snapshot });
    if (this.form) this.post({ type: 'form', form: this.form });
  }

  private post(message: ToView): void {
    void this.view?.webview.postMessage(message);
  }

  private html(webview: vscode.Webview, css: vscode.Uri, script: vscode.Uri): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${css}">
  <title>Annotations</title>
</head>
<body>
  <main id="browse" aria-label="Browse annotations">
    <div class="toolbar">
      <div id="scope-label" class="scope-label" hidden></div>
      <select id="scope" aria-label="Repository or folder" hidden></select>
      <input id="search" type="search" placeholder="Search annotations" aria-label="Search annotations">
      <div class="filters" aria-label="Annotation filters">
        <select id="category-filter" aria-label="Filter by category"></select>
        <select id="tag-filter" aria-label="Filter by tag"></select>
        <select id="status-filter" aria-label="Filter by anchor status">
          <option value="">Any status</option>
          <option value="attached">Attached</option>
          <option value="detached">Detached</option>
        </select>
      </div>
    </div>
    <div id="summary" class="summary" role="status">Loading annotations…</div>
    <ul id="entries" class="entries" aria-label="Annotations"></ul>
  </main>
  <form id="annotation-form" hidden aria-labelledby="form-title">
    <div class="form-heading">
      <h2 id="form-title"></h2>
      <p id="form-location"></p>
    </div>
    <blockquote id="form-excerpt"></blockquote>
    <label for="note">Note</label>
    <textarea id="note" rows="5" maxlength="${maxNoteLength}" placeholder="Add a personal note…"></textarea>
    <fieldset>
      <legend>Color</legend>
      <div id="swatches" class="swatches"></div>
    </fieldset>
    <label for="category">Category</label>
    <select id="category"></select>
    <label for="tags">Tags</label>
    <input id="tags" type="text" maxlength="${maxTagsLength}" placeholder="Comma-separated tags">
    <p id="form-error" class="error" role="alert" hidden></p>
    <div class="form-actions">
      <button type="submit" id="save" class="primary">Save</button>
      <button type="button" id="cancel">Cancel</button>
      <button type="button" id="delete" class="text-button">Delete</button>
    </div>
  </form>
  <script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
