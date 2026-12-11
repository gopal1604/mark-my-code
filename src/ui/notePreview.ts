import * as vscode from 'vscode';
import { commentControllerId, previewViewId } from '../contributions';
import { lastAnnotatedLine, noteBody, noteTitle, type LocatedAnnotation } from './decorations';
import { NoteCard } from './noteCard';

/** Where a note opens: the Note Preview panel, or an inline comment thread below the code. */
export type NotePresentation = 'panel' | 'inline';

/** The note currently shown. */
interface OpenNote {
  id: string;
  uri: string;
  revision: number;
  /** Set while the note is shown inline. */
  thread?: vscode.CommentThread;
}

/** Inline threads sit at the end of the last annotated line, below the code they describe. */
function threadRange(document: vscode.TextDocument, range: vscode.Range): vscode.Range {
  const end = document.lineAt(lastAnnotatedLine(range)).range.end;
  return new vscode.Range(end, end);
}

/** Shows one note at a time, in the Note Preview panel or inline, and keeps it in step with its annotation. */
export class NotePreview implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController(commentControllerId, 'Mark My Code');
  private readonly authorIcon: vscode.Uri;
  private readonly card: NoteCard;
  private readonly registration: vscode.Disposable;
  private current?: OpenNote;

  constructor(extensionUri: vscode.Uri) {
    const media = vscode.Uri.joinPath(extensionUri, 'media');
    this.authorIcon = vscode.Uri.joinPath(media, 'icon.png');
    this.card = new NoteCard(media);
    this.registration = vscode.window.registerWebviewViewProvider(previewViewId, this.card);
  }

  get panelVisible(): boolean {
    return this.card.isVisible;
  }

  /** The panel follows the cursor while it is visible and no inline thread is open. */
  get followsCursor(): boolean {
    return this.card.isVisible && !this.current?.thread;
  }

  /** Opens the panel without a note. */
  async showPanel(): Promise<void> {
    this.close();
    await this.card.show();
  }

  /** Shows `note` in the panel after the cursor moves onto it. */
  follow(document: vscode.TextDocument, note: LocatedAnnotation): void {
    if (!this.followsCursor) return;
    this.current = { id: note.annotation.id, uri: document.uri.toString(), revision: note.annotation.revision };
    this.card.render(note);
  }

  async show(document: vscode.TextDocument, note: LocatedAnnotation, presentation: NotePresentation): Promise<void> {
    // Recreate the thread when explicitly opening it: the native widget may have been collapsed.
    this.current?.thread?.dispose();
    const current: OpenNote = {
      id: note.annotation.id,
      uri: document.uri.toString(),
      revision: note.annotation.revision,
    };
    this.current = current;
    if (presentation === 'panel') {
      await this.card.show(note);
      return;
    }
    this.card.render(undefined);
    const thread = this.controller.createCommentThread(document.uri, threadRange(document, note.range), [
      this.comment(note),
    ]);
    thread.canReply = false;
    thread.label = noteTitle(note.range);
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    current.thread = thread;
  }

  /** The note shown inline in `document`, if any. Its thread draws its own gutter icon. */
  nativeMarker(document: vscode.TextDocument): { id: string; line: number } | undefined {
    const range = this.current?.thread?.range;
    if (range && this.current?.uri === document.uri.toString()) return { id: this.current.id, line: range.start.line };
    return undefined;
  }

  /** After a refresh, moves or updates the shown note, and closes it if it is no longer in a visible editor. */
  sync(editors: Map<vscode.TextEditor, LocatedAnnotation[]>): void {
    const current = this.current;
    if (!current) return;
    for (const [editor, notes] of editors) {
      if (editor.document.uri.toString() !== current.uri) continue;
      const note = notes.find(({ annotation }) => annotation.id === current.id && annotation.note);
      if (!note) continue;
      const { thread } = current;
      if (!thread) {
        this.card.render(note);
        return;
      }
      const range = threadRange(editor.document, note.range);
      if (!thread.range?.isEqual(range)) thread.range = range;
      const label = noteTitle(note.range);
      if (thread.label !== label) thread.label = label;
      if (current.revision !== note.annotation.revision) {
        thread.comments = [this.comment(note)];
        current.revision = note.annotation.revision;
      }
      return;
    }
    this.close();
  }

  close(): void {
    this.current?.thread?.dispose();
    this.current = undefined;
    this.card.render(undefined);
  }

  dispose(): void {
    this.close();
    this.registration.dispose();
    this.controller.dispose();
  }

  private comment(note: LocatedAnnotation): vscode.Comment {
    return {
      body: noteBody(note.annotation),
      mode: vscode.CommentMode.Preview,
      author: { name: 'Personal note', iconPath: this.authorIcon },
    };
  }
}
