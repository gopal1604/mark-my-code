import * as vscode from 'vscode';
import { lastAnnotatedLine, noteBody, type LocatedAnnotation } from './decorations';
import { NoteCard, noteCardViewId } from './noteCard';

export type NotePresentation = 'panel' | 'inline';
interface VisibleNote {
  id: string;
  uri: string;
  revision: number;
  thread?: vscode.CommentThread;
}

export class NotePreview implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController('codeMargins.inlineNote', 'Mark My Code');
  private readonly icon: vscode.Uri;
  private readonly card: NoteCard;
  private readonly registration: vscode.Disposable;
  private visible?: VisibleNote;

  constructor(extensionUri: vscode.Uri) {
    const media = vscode.Uri.joinPath(extensionUri, 'media');
    this.icon = vscode.Uri.joinPath(media, 'icon.png');
    this.card = new NoteCard(media);
    this.registration = vscode.window.registerWebviewViewProvider(noteCardViewId, this.card);
  }

  get followsCursor(): boolean {
    return this.card.isVisible && !this.visible?.thread;
  }

  async showPanel(): Promise<void> {
    this.close();
    await this.card.show();
  }

  follow(document: vscode.TextDocument, note: LocatedAnnotation): void {
    if (!this.followsCursor) return;
    this.visible = { id: note.annotation.id, uri: document.uri.toString(), revision: note.annotation.revision };
    this.card.render(note);
  }

  async show(document: vscode.TextDocument, note: LocatedAnnotation, presentation: NotePresentation): Promise<void> {
    // Recreate the thread when explicitly opening it: the native widget may have been collapsed.
    this.visible?.thread?.dispose();
    const current: VisibleNote = { id: note.annotation.id, uri: document.uri.toString(), revision: note.annotation.revision };
    this.visible = current;
    if (presentation === 'panel') {
      await this.card.show(note);
      return;
    }
    this.card.render(undefined);
    const thread = this.controller.createCommentThread(document.uri, this.range(document, note.range), [this.comment(note)]);
    thread.canReply = false;
    thread.label = this.label(note.range);
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    current.thread = thread;
  }

  nativeMarker(document: vscode.TextDocument): { id: string; line: number } | undefined {
    const preview = this.visible;
    const range = preview?.thread?.range;
    if (range && preview?.uri === document.uri.toString()) return { id: preview.id, line: range.start.line };
    return undefined;
  }

  sync(editors: Map<vscode.TextEditor, LocatedAnnotation[]>): void {
    if (!this.visible) return;
    const preview = this.visible;
    for (const [editor, notes] of editors) {
      if (editor.document.uri.toString() !== preview.uri) continue;
      const note = notes.find(({ annotation }) => annotation.id === preview.id && annotation.note);
      if (!note) continue;
      const thread = preview.thread;
      if (thread) {
        const range = this.range(editor.document, note.range);
        if (!thread.range?.isEqual(range)) thread.range = range;
        const label = this.label(note.range);
        if (thread.label !== label) thread.label = label;
        if (preview.revision !== note.annotation.revision) {
          thread.comments = [this.comment(note)];
          preview.revision = note.annotation.revision;
        }
      } else {
        this.card.render(note);
      }
      return;
    }
    this.close();
  }

  private label(range: vscode.Range): string {
    return `My annotation · Line ${range.start.line + 1}`;
  }

  private range(document: vscode.TextDocument, range: vscode.Range): vscode.Range {
    const end = document.lineAt(lastAnnotatedLine(range)).range.end;
    return new vscode.Range(end, end);
  }

  private comment(note: LocatedAnnotation): vscode.Comment {
    return {
      body: noteBody(note.annotation),
      mode: vscode.CommentMode.Preview,
      author: { name: 'Personal note', iconPath: this.icon },
    };
  }

  close(): void {
    this.visible?.thread?.dispose();
    this.visible = undefined;
    this.card.render(undefined);
  }

  dispose(): void {
    this.close();
    this.registration.dispose();
    this.controller.dispose();
  }
}
