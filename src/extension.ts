import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import * as vscode from 'vscode';
import { affectsSettings, defaultColor, highlightsWholeLines, swatches } from './config';
import {
  canEditContextKey,
  commandPrefix,
  hiddenContextKey,
  hiddenStateKey,
  legacyHiddenStateKey,
  sidebarViewId,
} from './contributions';
import { captureAnchor, resolveAnchor, SourceText } from './core/anchor';
import { annotationsToMarkdown, type ExportedAnnotation } from './core/export';
import {
  annotationLabels,
  categories,
  colorLabel,
  maxExcerptLength,
  type Annotation,
  type Color,
  type NewAnnotation,
  type Point,
  type Scope,
} from './core/model';
import { absolutePath, contains, displayPath, fileInScope, RepositoryScan, scopeKey, scopeLabel } from './core/scopes';
import { AnnotationStore } from './core/store';
import { migrateLegacySettings } from './migration';
import { parseDetails, type Entry, type ScopeOption, type Snapshot } from './protocol';
import { Decorations, lastAnnotatedLine, type LocatedAnnotation } from './ui/decorations';
import { NotePreview, type NotePresentation } from './ui/notePreview';
import { Sidebar } from './ui/sidebar';
import { ChangeWatchers } from './watchers';

/** Wait this long after an event before refreshing, so a burst of events causes one refresh. */
const refreshDelay = 75;
/** Annotated files read at the same time during a refresh. */
const readConcurrency = 8;
const conflictMessage =
  'This annotation changed in another window. Close the form and reopen the annotation to see the latest version.';
const reattachHint = 'Select replacement code and choose Reattach in Mark My Code.';
const utf8 = new TextDecoder();

/** A selection to annotate. */
type Target = Pick<NewAnnotation, 'scope' | 'file' | 'anchor'>;
/** The form open in the sidebar. `previous` is set when editing an existing annotation. */
type Draft = { token: string; target: Target; previous?: Annotation };
/** Where an annotation is in its file now, or why it cannot be found. */
type Placement = { range: vscode.Range } | { detached: string };

/** The scopes found by a refresh. */
interface Discovery {
  scopes: Map<string, Scope>;
  /** Git HEAD files of the active repositories. */
  heads: Set<string>;
  /** The scope key of each file open in an editor. */
  editorScopes: Map<string, string>;
  failures: string[];
}

function toPoint(position: vscode.Position): Point {
  return { line: position.line, column: position.character };
}

function toPosition(point: Point): vscode.Position {
  return new vscode.Position(point.line, point.column);
}

function includesLine(range: vscode.Range, line: number): boolean {
  return line >= range.start.line && line <= lastAnnotatedLine(range);
}

/**
 * Whether an annotation is under the cursor or selection.
 * With whole-line highlights, a cursor anywhere on a highlighted line counts, matching what the user sees.
 */
function isUnderSelection(range: vscode.Range, selection: vscode.Selection, wholeLine: boolean): boolean {
  if (!selection.isEmpty) return range.intersection(selection)?.isEmpty === false;
  return wholeLine ? includesLine(range, selection.active.line) : range.contains(selection.active);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Text collapsed to one line and cut to `length` characters. */
function oneLine(text: string, length: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

function scopeOption(scope: Scope): ScopeOption {
  return { key: scopeKey(scope), label: scopeLabel(scope), description: scope.root };
}

/** Appends the root path to labels shared by several scopes, such as two checkouts of `main`. */
function disambiguate(options: ScopeOption[]): void {
  const counts = new Map<string, number>();
  for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const option of options) {
    if ((counts.get(option.label) ?? 0) > 1) option.label += ` (${option.description})`;
  }
}

/** Connects the store, editors, sidebar, and note preview, and handles every command. */
class AnnotationController implements vscode.Disposable {
  private readonly store: AnnotationStore;
  private readonly decorations: Decorations;
  private readonly notePreview: NotePreview;
  private readonly sidebar: Sidebar;
  private readonly watchers: ChangeWatchers;
  private readonly output = vscode.window.createOutputChannel('Mark My Code');
  private readonly disposables: vscode.Disposable[] = [this.output];
  /** Parsed text of each open document, reused until the document changes. */
  private readonly sources = new WeakMap<vscode.TextDocument, { version: number; source: SourceText }>();
  /** Parsed text of annotated files that are not open, reused until the file changes on disk. */
  private readonly diskSources = new Map<string, { mtimeMs: number; size: number; source: SourceText }>();
  /** The scopes found by the latest refresh, by key. Sidebar actions and commands only apply to these. */
  private activeScopes = new Map<string, Scope>();
  /** What the sidebar lists after the latest refresh. */
  private listed: { entries: Entry[]; scopes: ScopeOption[] } = { entries: [], scopes: [] };
  private draft?: Draft;
  /** Increases with every scheduled refresh. A refresh stops when a newer one is scheduled. */
  private generation = 0;
  /** The annotations drawn in each visible editor, and the refresh that drew them. */
  private rendered?: { generation: number; byEditor: Map<vscode.TextEditor, LocatedAnnotation[]> };
  private canEditSelection?: boolean;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private hidden: boolean;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.store = new AnnotationStore(vscode.Uri.joinPath(context.globalStorageUri, 'annotations.sqlite').fsPath);
    this.decorations = new Decorations(context.extensionUri);
    this.notePreview = new NotePreview(context.extensionUri);
    this.sidebar = new Sidebar(context.extensionUri, (message) => {
      void this.receive(message).catch((error: unknown) => this.report(error));
    });
    this.watchers = new ChangeWatchers(
      () => this.schedule(),
      (error) => this.log(error),
    );
    this.hidden =
      context.workspaceState.get<boolean>(hiddenStateKey) ??
      context.workspaceState.get<boolean>(legacyHiddenStateKey, false);
    this.sidebar.render(this.snapshot({ loading: true }));
    this.disposables.push(
      vscode.window.registerWebviewViewProvider(sidebarViewId, this.sidebar, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.schedule()),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateSelectionContext()),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
        if (textEditor === vscode.window.activeTextEditor) this.updateSelectionContext();
        if (
          kind === vscode.TextEditorSelectionChangeKind.Mouse ||
          kind === vscode.TextEditorSelectionChangeKind.Keyboard
        ) {
          this.followPreview(textEditor);
        }
      }),
      vscode.window.onDidChangeWindowState(({ focused }) => {
        if (focused) this.schedule();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.schedule()),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (contentChanges.length && this.watchers.tracks(document.uri.fsPath)) this.schedule();
      }),
      vscode.workspace.onDidRenameFiles(({ files }) => {
        void this.followRenames(files)
          .catch((error: unknown) => this.log(error))
          .finally(() => this.schedule());
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!affectsSettings(event)) return;
        this.decorations.configure();
        this.schedule();
      }),
    );
    this.registerCommands();
    void vscode.commands.executeCommand('setContext', hiddenContextKey, this.hidden);
    void migrateLegacySettings(context.globalState).catch((error: unknown) => this.log(error));
    this.schedule(0);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.refreshTimer);
    this.watchers.dispose();
    for (const disposable of this.disposables) disposable.dispose();
    this.decorations.dispose();
    this.notePreview.dispose();
    this.store.close();
  }

  private registerCommands(): void {
    const commands: Record<string, (...args: unknown[]) => Promise<void>> = {
      highlight: () => this.highlight(),
      highlightWithColor: () => this.highlightWithColor(),
      addNote: () => this.addNote(),
      editAnnotation: (target) => this.editAnnotation(target),
      deleteAnnotation: (target) => this.deleteAnnotationCommand(target),
      showNotePreview: (target) => this.showNotePreview(target),
      openNotePreview: (target) => this.openNote(target, 'panel'),
      openInlineNote: (target) => this.openNote(target, 'inline'),
      goToAnnotation: () => this.goToAnnotation(),
      nextAnnotation: () => this.goToAdjacentAnnotation(1),
      previousAnnotation: () => this.goToAdjacentAnnotation(-1),
      exportAnnotations: (target) => this.exportAnnotations(target),
      customizeShortcuts: () => this.customizeShortcuts(),
      toggle: () => this.setHidden(!this.hidden),
      hide: () => this.setHidden(true),
      show: () => this.setHidden(false),
    };
    for (const [name, run] of Object.entries(commands)) {
      this.disposables.push(
        vscode.commands.registerCommand(`${commandPrefix}.${name}`, async (...args: unknown[]) => {
          try {
            await run(...args);
          } catch (error) {
            this.report(error);
          }
        }),
      );
    }
  }

  // Errors and state

  private log(error: unknown): void {
    this.output.appendLine(errorMessage(error));
  }

  private report(error: unknown): void {
    if (this.disposed) return;
    this.log(error);
    void vscode.window.showErrorMessage(`Mark My Code: ${errorMessage(error)}`);
  }

  private snapshot(content: Partial<Pick<Snapshot, 'scopes' | 'entries' | 'problem' | 'loading'>>): Snapshot {
    return { scopes: [], entries: [], ...content, hidden: this.hidden, colors: swatches(), categories };
  }

  private async setHidden(hidden: boolean): Promise<void> {
    this.hidden = hidden;
    if (hidden) {
      this.notePreview.close();
      for (const editor of vscode.window.visibleTextEditors) this.decorations.render(editor, []);
    }
    this.schedule(0);
    this.updateSelectionContext();
    await Promise.all([
      this.context.workspaceState.update(hiddenStateKey, hidden),
      vscode.commands.executeCommand('setContext', hiddenContextKey, hidden),
    ]);
  }

  /** The annotation with `id`, if it is in an active scope. Otherwise the sidebar is out of date, so refresh it. */
  private activeAnnotation(id: string): Annotation | undefined {
    const annotation = this.store.get(id);
    if (annotation && this.activeScopes.has(scopeKey(annotation.scope))) return annotation;
    this.schedule();
    return undefined;
  }

  // Refresh: find active scopes, locate their annotations, and redraw editors and the sidebar

  private schedule(delay = refreshDelay): void {
    if (this.disposed) return;
    const generation = ++this.generation;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refresh(generation).catch((error: unknown) => {
        if (this.isStale(generation)) return;
        this.log(error);
        this.sidebar.render(
          this.snapshot({ problem: 'Could not load annotations. See Mark My Code in the Output panel.' }),
        );
      });
    }, delay);
  }

  private isStale(generation: number): boolean {
    return generation !== this.generation || this.disposed;
  }

  private async refresh(generation: number): Promise<void> {
    const editors = vscode.window.visibleTextEditors;
    const discovery = await this.discoverScopes(editors);
    if (this.isStale(generation)) return;
    this.watchers.watchHeads(discovery.heads);
    this.activeScopes = discovery.scopes;

    const byFile = this.annotationsByFile(discovery.scopes.values());
    this.watchers.watchFiles(new Set(byFile.keys()));
    for (const path of this.diskSources.keys()) {
      if (!byFile.has(path)) this.diskSources.delete(path);
    }
    const located = await this.locateAll(byFile, generation);
    if (!located) return;

    this.renderEditors(editors, discovery.editorScopes, located.byFile, generation);
    this.renderSidebar(discovery, located.entries);
  }

  /** Finds the scope of each workspace folder, each nested repository with annotations, and each open file. */
  private async discoverScopes(editors: readonly vscode.TextEditor[]): Promise<Discovery> {
    const folders = (vscode.workspace.workspaceFolders ?? [])
      .filter(({ uri }) => uri.scheme === 'file')
      .map(({ uri }) => uri.fsPath);
    const nestedRepositories = this.store
      .repositoryRoots()
      .filter((root) => folders.some((folder) => contains(folder, root)));
    const files = editors
      .filter(({ document }) => document.uri.scheme === 'file')
      .map(({ document }) => document.uri.fsPath);
    const scan = new RepositoryScan();
    const discovery: Discovery = { scopes: new Map(), heads: new Set(), editorScopes: new Map(), failures: [] };
    const discover = async (path: string, isDirectory: boolean) => {
      try {
        const { scope, head } = await this.scopeFor(path, isDirectory, scan);
        // A nested repository can be deleted or stop being a repository.
        if (isDirectory && !folders.includes(path) && (scope.kind !== 'git' || scope.root !== path)) return;
        const key = scopeKey(scope);
        discovery.scopes.set(key, scope);
        if (head) discovery.heads.add(head);
        if (!isDirectory) discovery.editorScopes.set(path, key);
      } catch (error) {
        discovery.failures.push(errorMessage(error));
      }
    };
    await Promise.all([
      ...[...new Set([...folders, ...nestedRepositories])].map((path) => discover(path, true)),
      ...[...new Set(files)].map((path) => discover(path, false)),
    ]);
    return discovery;
  }

  /** The scope of a path: its Git repository, else its workspace folder, else the file itself. */
  private async scopeFor(
    path: string,
    isDirectory: boolean,
    scan = new RepositoryScan(),
  ): Promise<{ scope: Scope; head?: string }> {
    const repository = await scan.find(isDirectory ? path : dirname(path));
    if (repository) return repository;
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(path))?.uri.fsPath;
    if (folder || isDirectory) return { scope: { kind: 'folder', root: folder ?? path, ref: '' } };
    return { scope: { kind: 'file', root: path, ref: '' } };
  }

  private annotationsByFile(scopes: Iterable<Scope>): Map<string, Annotation[]> {
    const byFile = new Map<string, Annotation[]>();
    for (const scope of scopes) {
      for (const annotation of this.store.list(scope)) {
        const path = absolutePath(annotation);
        const annotations = byFile.get(path);
        if (annotations) annotations.push(annotation);
        else byFile.set(path, [annotation]);
      }
    }
    return byFile;
  }

  /** Reads each annotated file and locates its annotations. Returns undefined if a newer refresh started. */
  private async locateAll(
    byFile: Map<string, Annotation[]>,
    generation: number,
  ): Promise<{ entries: Entry[]; byFile: Map<string, LocatedAnnotation[]> } | undefined> {
    const entries: Entry[] = [];
    const locatedByFile = new Map<string, LocatedAnnotation[]>();
    const files = [...byFile];
    for (let offset = 0; offset < files.length; offset += readConcurrency) {
      await Promise.all(
        files.slice(offset, offset + readConcurrency).map(async ([path, annotations]) => {
          const source = await this.readSource(path);
          if (this.isStale(generation)) return;
          const located: LocatedAnnotation[] = [];
          for (const annotation of annotations) {
            const placement = 'detached' in source ? source : this.locate(annotation, source);
            if ('range' in placement) located.push({ annotation, range: placement.range });
            entries.push(this.entry(annotation, placement));
          }
          locatedByFile.set(path, located);
        }),
      );
      if (this.isStale(generation)) return undefined;
    }
    return { entries, byFile: locatedByFile };
  }

  private renderEditors(
    editors: readonly vscode.TextEditor[],
    editorScopes: Map<string, string>,
    located: Map<string, LocatedAnnotation[]>,
    generation: number,
  ): void {
    const byEditor = new Map<vscode.TextEditor, LocatedAnnotation[]>();
    for (const editor of editors) {
      const path = editor.document.uri.fsPath;
      const key = editorScopes.get(path);
      const notes = editor.document.uri.scheme === 'file' && !this.hidden && key ? (located.get(path) ?? []) : [];
      // A path can have annotations in more than one active scope. Draw only the editor's current scope.
      byEditor.set(
        editor,
        notes.filter(({ annotation }) => scopeKey(annotation.scope) === key),
      );
    }
    this.notePreview.sync(byEditor);
    this.rendered = { generation, byEditor };
    this.updateSelectionContext();
    for (const [editor, notes] of byEditor) {
      this.decorations.render(editor, notes, this.notePreview.nativeMarker(editor.document));
    }
  }

  private renderSidebar(discovery: Discovery, entries: Entry[]): void {
    entries.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id));
    const options = [...discovery.scopes.values()]
      .map(scopeOption)
      .sort((a, b) => a.label.localeCompare(b.label) || a.description.localeCompare(b.description));
    disambiguate(options);
    this.listed = { entries, scopes: options };
    let problem: string | undefined;
    if (discovery.failures.length) {
      this.output.appendLine(discovery.failures.join('\n'));
      problem = 'Some repository scopes could not be read. See Mark My Code in the Output panel.';
    }
    this.sidebar.render(this.snapshot({ scopes: options, entries, problem }));
  }

  private entry(annotation: Annotation, placement: Placement): Entry {
    const line = 'range' in placement ? placement.range.start.line : annotation.anchor.start.line;
    return {
      id: annotation.id,
      scope: scopeKey(annotation.scope),
      file: displayPath(annotation),
      line: line + 1,
      excerpt: annotation.anchor.text.slice(0, maxExcerptLength),
      note: annotation.note,
      color: annotation.color,
      category: annotation.category,
      tags: annotation.tags,
      detached: 'detached' in placement ? placement.detached : undefined,
    };
  }

  // Files and anchors

  private source(document: vscode.TextDocument): SourceText {
    const cached = this.sources.get(document);
    if (cached?.version === document.version) return cached.source;
    const source = new SourceText(document.getText());
    this.sources.set(document, { version: document.version, source });
    return source;
  }

  /**
   * A file's text: from its open document, including unsaved edits, or else from disk.
   * Closed files are read directly, because opening them as documents would also wake language servers and linters.
   */
  private async readSource(path: string): Promise<SourceText | { detached: string }> {
    try {
      const stats = await stat(path);
      if (!stats.isFile()) return { detached: 'The original file is no longer available.' };
      const open = vscode.workspace.textDocuments.find(({ uri }) => uri.scheme === 'file' && uri.fsPath === path);
      if (open) return this.source(open);
      const cached = this.diskSources.get(path);
      if (cached?.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached.source;
      const source = new SourceText(utf8.decode(await readFile(path)));
      this.diskSources.set(path, { mtimeMs: stats.mtimeMs, size: stats.size, source });
      return source;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { detached: 'The original file is missing or was moved.' };
      this.log(error);
      return { detached: 'The file could not be read.' };
    }
  }

  private locate(annotation: Annotation, source: SourceText): Placement {
    const result = resolveAnchor(annotation.anchor, source);
    if ('reason' in result) {
      return {
        detached:
          result.reason === 'ambiguous'
            ? 'Multiple possible matches in the file.'
            : 'The original selection could no longer be found.',
      };
    }
    return { range: new vscode.Range(toPosition(result.start), toPosition(result.end)) };
  }

  /** The active editor's selection as a target. If there is none, tells the user what to select. */
  private async selectionTarget(): Promise<Target | undefined> {
    const editor = vscode.window.activeTextEditor;
    const hasCode = editor?.document.uri.scheme === 'file' && !!editor.document.getText(editor.selection).trim();
    if (!editor || !hasCode) {
      void vscode.window.showInformationMessage('Select code in a local file to attach an annotation.');
      return undefined;
    }
    const { document, selection } = editor;
    const path = document.uri.fsPath;
    const anchor = captureAnchor(this.source(document), toPoint(selection.start), toPoint(selection.end));
    const { scope } = await this.scopeFor(path, false);
    return { scope, file: fileInScope(scope, path), anchor };
  }

  /** Whether the file is still in `target.scope`. False after switching to another branch, for example. */
  private async inCurrentScope(target: Pick<Target, 'scope' | 'file'>): Promise<boolean> {
    const { scope } = await this.scopeFor(absolutePath(target), false);
    return scopeKey(scope) === scopeKey(target.scope);
  }

  /** Updates annotations when their files, or folders containing them, are renamed or moved in VS Code. */
  private async followRenames(files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]): Promise<void> {
    const renames = files.filter(({ oldUri, newUri }) => oldUri.scheme === 'file' && newUri.scheme === 'file');
    if (!renames.length) return;
    const scan = new RepositoryScan();
    for (const scope of this.activeScopes.values()) {
      for (const annotation of this.store.list(scope)) {
        const path = absolutePath(annotation);
        const rename = renames.find(({ oldUri }) => contains(oldUri.fsPath, path));
        if (!rename) continue;
        const newPath = join(rename.newUri.fsPath, relative(rename.oldUri.fsPath, path));
        // An annotation never changes scope. A file moved into another repository or folder stays detached.
        const { scope: newScope } = await this.scopeFor(newPath, false, scan);
        if (scopeKey(newScope) !== scopeKey(annotation.scope)) continue;
        this.store.update(annotation, { file: fileInScope(newScope, newPath) });
      }
    }
  }

  // Creating annotations

  private async highlight(): Promise<void> {
    const target = await this.selectionTarget();
    if (target) await this.saveHighlight(target, defaultColor());
  }

  private async highlightWithColor(): Promise<void> {
    const target = await this.selectionTarget();
    if (!target) return;
    const choice = await vscode.window.showQuickPick(
      swatches().map(({ name }) => ({ label: colorLabel(name), color: name })),
      { title: 'Highlight With Color', placeHolder: 'Choose a highlight color' },
    );
    if (choice) await this.saveHighlight(target, choice.color);
  }

  private async saveHighlight(target: Target, color: Color): Promise<void> {
    if (!(await this.inCurrentScope(target))) {
      throw new Error('The repository or branch changed. Select the code again.');
    }
    this.store.create({ ...target, note: '', category: '', tags: [], color });
    this.schedule(0);
    vscode.window.setStatusBarMessage(
      this.hidden ? 'Highlight saved · Editor annotations hidden' : 'Highlight saved',
      2000,
    );
  }

  private async addNote(): Promise<void> {
    const target = await this.selectionTarget();
    if (target) await this.openForm(target);
  }

  // Finding and opening annotations

  /** The annotation named by a command argument (an ID, as in hover links), or else the one at the cursor. */
  private async commandTarget(target: unknown, title: string): Promise<Annotation | undefined> {
    return typeof target === 'string' ? this.activeAnnotation(target) : this.annotationAtCursor(title);
  }

  /** The annotation under the cursor or selection in the active editor. Asks the user to choose if there are several. */
  private async annotationAtCursor(title: string, notesOnly = false): Promise<Annotation | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') return undefined;
    const { selection } = editor;
    const wholeLine = highlightsWholeLines();
    return this.pickAnnotation(editor.document, title, notesOnly, (range) =>
      isUnderSelection(range, selection, wholeLine),
    );
  }

  private async pickAnnotation(
    document: vscode.TextDocument,
    title: string,
    notesOnly: boolean,
    isWanted: (range: vscode.Range) => boolean,
  ): Promise<Annotation | undefined> {
    const path = document.uri.fsPath;
    const { scope } = await this.scopeFor(path, false);
    const source = this.source(document);
    const matches = this.store.list(scope).filter((annotation) => {
      if (absolutePath(annotation) !== path || (notesOnly && !annotation.note)) return false;
      const placement = this.locate(annotation, source);
      return 'range' in placement && isWanted(placement.range);
    });
    if (!matches.length) {
      void vscode.window.showInformationMessage(
        notesOnly
          ? 'There is no note at this location.'
          : 'No annotation at the cursor or selection. Detached annotations are listed in Mark My Code.',
      );
      return undefined;
    }
    if (matches.length === 1) return matches[0];
    const choice = await vscode.window.showQuickPick(
      matches.map((annotation) => ({
        label: oneLine(annotation.note || annotation.anchor.text, 100),
        description: annotation.category || colorLabel(annotation.color),
        annotation,
      })),
      { title, placeHolder: 'Choose the annotation' },
    );
    return choice?.annotation;
  }

  /** The note under the caret in `editor`, preferring one whose exact range contains the caret. */
  private noteAtCaret(editor: vscode.TextEditor): LocatedAnnotation | undefined {
    if (this.rendered?.generation !== this.generation || !editor.selection.isEmpty) return undefined;
    const notes = this.rendered.byEditor.get(editor)?.filter(({ annotation }) => annotation.note);
    if (!notes?.length) return undefined;
    const caret = editor.selection.active;
    const exact = notes.find(({ range }) => range.contains(caret));
    if (exact || !highlightsWholeLines()) return exact;
    return notes.find(({ range }) => includesLine(range, caret.line));
  }

  /** Sets the context key that enables Edit and Delete for the annotation at the cursor. */
  private updateSelectionContext(): void {
    const editor = vscode.window.activeTextEditor;
    let canEdit = false;
    if (editor && !this.hidden && this.rendered?.generation === this.generation) {
      const wholeLine = highlightsWholeLines();
      const notes = this.rendered.byEditor.get(editor) ?? [];
      canEdit = notes.some(({ range }) => isUnderSelection(range, editor.selection, wholeLine));
    }
    if (canEdit === this.canEditSelection) return;
    this.canEditSelection = canEdit;
    void vscode.commands.executeCommand('setContext', canEditContextKey, canEdit);
  }

  private followPreview(editor: vscode.TextEditor): void {
    if (this.hidden || !this.notePreview.followsCursor) return;
    const note = this.noteAtCaret(editor);
    if (note) this.notePreview.follow(editor.document, note);
  }

  /** Navigation opens a note in the Note Preview panel only when the panel is already visible. */
  private previewPresentation(): NotePresentation | undefined {
    return this.notePreview.panelVisible ? 'panel' : undefined;
  }

  private async showNotePreview(target: unknown): Promise<void> {
    if (this.hidden) return;
    let editor = vscode.window.activeTextEditor;
    if (target instanceof vscode.Uri && editor?.document.uri.toString() !== target.toString()) {
      editor = vscode.window.visibleTextEditors.find(({ document }) => document.uri.toString() === target.toString());
    }
    const note = editor && this.noteAtCaret(editor);
    if (editor && note) await this.notePreview.show(editor.document, note, 'panel');
    else await this.notePreview.showPanel();
    this.schedule(0);
  }

  /**
   * Opens a note in the panel or inline. `target` is an annotation ID, the `{ lineNumber, uri }` argument of
   * the line number context menu, or undefined for the note at the cursor.
   */
  private async openNote(target: unknown, presentation: NotePresentation): Promise<void> {
    if (this.hidden) {
      void vscode.window.showInformationMessage('Show editor annotations to open a note.');
      return;
    }
    const title = presentation === 'panel' ? 'Open Note in Preview' : 'Open Note Inline';
    let annotation: Annotation | undefined;
    if (typeof target === 'string') {
      annotation = this.store.get(target);
    } else if (typeof target === 'object' && target !== null && 'lineNumber' in target && 'uri' in target) {
      const { lineNumber, uri } = target;
      if (!(uri instanceof vscode.Uri) || uri.scheme !== 'file') return;
      if (typeof lineNumber !== 'number' || !Number.isInteger(lineNumber) || lineNumber < 1) return;
      const document = await vscode.workspace.openTextDocument(uri);
      annotation = await this.pickAnnotation(document, title, true, (range) => includesLine(range, lineNumber - 1));
    } else {
      annotation = await this.annotationAtCursor(title, true);
    }
    if (annotation?.note) await this.jump(annotation, presentation);
  }

  /** Searches every annotation in the open repositories and folders, and reveals the chosen one. */
  private async goToAnnotation(): Promise<void> {
    const { entries, scopes } = this.listed;
    if (!entries.length) {
      void vscode.window.showInformationMessage('There are no annotations in the open repositories and folders.');
      return;
    }
    const scopeLabels = new Map(scopes.map(({ key, label }) => [key, label]));
    const items = entries.map((entry) => ({
      id: entry.id,
      label: `$(${entry.note ? 'note' : 'symbol-color'}) ${oneLine(entry.note || entry.excerpt, 120)}`,
      description: entry.detached ? `${entry.file} · Detached` : `${entry.file}:${entry.line}`,
      detail:
        [scopes.length > 1 ? scopeLabels.get(entry.scope) : undefined, ...annotationLabels(entry)]
          .filter(Boolean)
          .join(' · ') || undefined,
    }));
    const choice = await vscode.window.showQuickPick(items, {
      title: 'Go to Annotation',
      placeHolder: 'Search notes, code, files, and tags',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    const annotation = choice && this.activeAnnotation(choice.id);
    if (annotation) await this.jump(annotation, this.previewPresentation());
  }

  /** Moves the cursor to the next (1) or previous (-1) annotation in the active editor, wrapping around. */
  private async goToAdjacentAnnotation(direction: 1 | -1): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const notes = editor && this.rendered?.byEditor.get(editor);
    if (!editor || !notes?.length) {
      const message = this.hidden
        ? 'Show editor annotations to move between them.'
        : 'There are no annotations in this file.';
      void vscode.window.showInformationMessage(message);
      return;
    }
    const starts = [...new Map(notes.map(({ range }) => [range.start.line, range.start])).values()].sort(
      (a, b) => a.line - b.line,
    );
    const line = editor.selection.active.line;
    const target =
      direction === 1
        ? (starts.find((start) => start.line > line) ?? starts[0])
        : ([...starts].reverse().find((start) => start.line < line) ?? starts[starts.length - 1]);
    editor.selection = new vscode.Selection(target, target);
    editor.revealRange(new vscode.Range(target, target), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    this.followPreview(editor);
  }

  /** Reveals an annotation in its file. A note also opens in `presentation`, unless annotations are hidden. */
  private async jump(annotation: Annotation, presentation?: NotePresentation): Promise<void> {
    if (!(await this.inCurrentScope(annotation))) throw new Error('This annotation belongs to a different branch.');
    const path = absolutePath(annotation);
    const saved = await this.readSource(path);
    if ('detached' in saved) {
      void vscode.window.showInformationMessage(`${saved.detached} ${reattachHint}`);
      return;
    }
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
    const placement = this.locate(annotation, this.source(document));
    const editor = await vscode.window.showTextDocument(document);
    if ('detached' in placement) {
      const start = document.validatePosition(toPosition(annotation.anchor.start));
      editor.selection = new vscode.Selection(start, start);
      editor.revealRange(new vscode.Range(start, start), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      void vscode.window.showInformationMessage(`${placement.detached} ${reattachHint}`);
      return;
    }
    const { range } = placement;
    const preview = annotation.note && !this.hidden ? presentation : undefined;
    editor.selection = new vscode.Selection(range.start, preview ? range.start : range.end);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    if (preview) {
      const opening = this.notePreview.show(document, { annotation, range }, preview);
      this.schedule(0);
      await opening;
    }
  }

  // Changing annotations

  private async editAnnotation(target: unknown): Promise<void> {
    const annotation = await this.commandTarget(target, 'Edit Annotation');
    if (annotation) await this.openForm(annotation, annotation);
  }

  private async deleteAnnotationCommand(target: unknown): Promise<void> {
    const annotation = await this.commandTarget(target, 'Delete Annotation');
    if (annotation) await this.deleteAnnotation(annotation);
  }

  private async openForm(target: Target, previous?: Annotation): Promise<void> {
    if (this.draft) {
      await vscode.commands.executeCommand(`${sidebarViewId}.focus`);
      void vscode.window.showInformationMessage('Save or cancel the open annotation before starting another.');
      return;
    }
    const token = randomUUID();
    this.draft = { token, target, previous };
    await this.sidebar.edit({
      token,
      title: previous ? 'Edit annotation' : 'Add note',
      location: `${displayPath(target)} · ${scopeLabel(target.scope)}`,
      excerpt: target.anchor.text.slice(0, maxExcerptLength),
      editing: !!previous,
      note: previous?.note ?? '',
      color: previous?.color ?? defaultColor(),
      category: previous?.category ?? '',
      tags: previous?.tags ?? [],
    });
  }

  private closeDraft(token: string): void {
    if (this.draft?.token !== token) return;
    this.draft = undefined;
    this.sidebar.closeForm(token);
  }

  private async reattach(annotation: Annotation): Promise<void> {
    const target = await this.selectionTarget();
    if (!target) return;
    if (scopeKey(target.scope) !== scopeKey(annotation.scope)) {
      throw new Error('Select replacement code in the same repository and branch.');
    }
    if (!(await this.inCurrentScope(target))) {
      throw new Error('The repository or branch changed. Select the replacement code again.');
    }
    if (!this.store.update(annotation, { file: target.file, anchor: target.anchor })) throw new Error(conflictMessage);
    this.schedule(0);
    vscode.window.setStatusBarMessage('Annotation reattached', 2000);
  }

  /** Asks for confirmation, then deletes. Returns false if the user cancelled. */
  private async deleteAnnotation(annotation: Annotation): Promise<boolean> {
    const answer = await vscode.window.showWarningMessage('Delete this annotation?', { modal: true }, 'Delete');
    if (answer !== 'Delete') return false;
    if (!(await this.inCurrentScope(annotation))) {
      throw new Error('Switch to the annotation’s branch before deleting it.');
    }
    if (!this.store.remove(annotation)) throw new Error(conflictMessage);
    this.schedule(0);
    return true;
  }

  // Other commands

  /** Saves the annotations of the open repositories and folders as Markdown. `target` is an optional file URI. */
  private async exportAnnotations(target: unknown): Promise<void> {
    const listedById = new Map(this.listed.entries.map((entry) => [entry.id, entry]));
    const annotations: ExportedAnnotation[] = [];
    for (const scope of this.activeScopes.values()) {
      for (const annotation of this.store.list(scope)) {
        const entry = listedById.get(annotation.id);
        annotations.push({
          scope: scopeLabel(scope),
          file: displayPath(annotation),
          line: entry?.line ?? annotation.anchor.start.line + 1,
          detached: !entry || !!entry.detached,
          note: annotation.note,
          category: annotation.category,
          tags: annotation.tags,
          code: annotation.anchor.text,
        });
      }
    }
    if (!annotations.length) {
      void vscode.window.showInformationMessage(
        'There are no annotations to export in the open repositories and folders.',
      );
      return;
    }
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri =
      target instanceof vscode.Uri
        ? target
        : await vscode.window.showSaveDialog({
            title: 'Export Annotations',
            saveLabel: 'Export',
            defaultUri: folder && vscode.Uri.joinPath(folder, 'annotations.md'),
            filters: { Markdown: ['md'] },
          });
    if (!uri) return;
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(annotationsToMarkdown(annotations, new Date())));
    const count = `${annotations.length} annotation${annotations.length === 1 ? '' : 's'}`;
    void vscode.window.showInformationMessage(`Exported ${count}.`, 'Open').then(async (action) => {
      if (action === 'Open') await vscode.window.showTextDocument(uri);
    });
  }

  /** Opens the Keyboard Shortcuts editor, filtered to this extension's commands. */
  private async customizeShortcuts(): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', `@ext:${this.context.extension.id}`);
  }

  // Sidebar messages. The webview is a separate context, so every message is validated.

  private async receive(message: unknown): Promise<void> {
    if (typeof message !== 'object' || message === null || !('type' in message)) return;
    if ('token' in message) {
      if (this.draft && message.token === this.draft.token) await this.receiveFormMessage(message, this.draft);
      return;
    }
    if (!('id' in message) || typeof message.id !== 'string') return;
    const annotation = this.activeAnnotation(message.id);
    if (!annotation) return;
    if (message.type === 'jump') await this.jump(annotation, this.previewPresentation());
    else if (message.type === 'edit') await this.openForm(annotation, annotation);
    else if (message.type === 'reattach') await this.reattach(annotation);
    else if (message.type === 'delete') await this.deleteAnnotation(annotation);
  }

  private async receiveFormMessage(message: { type: unknown }, { token, target, previous }: Draft): Promise<void> {
    try {
      if (message.type === 'cancel') {
        this.closeDraft(token);
      } else if (message.type === 'save') {
        const details = parseDetails(message);
        if (!details || (!previous && !details.note)) throw new Error('Enter a note and choose a valid color.');
        if (!(await this.inCurrentScope(target))) {
          throw new Error('Return to the original repository and branch to save this annotation.');
        }
        if (this.draft?.token !== token) return;
        if (!previous) this.store.create({ ...target, ...details });
        else if (!this.store.update(previous, details)) throw new Error(conflictMessage);
        this.closeDraft(token);
        this.schedule(0);
      } else if (message.type === 'delete' && previous) {
        if (await this.deleteAnnotation(previous)) this.closeDraft(token);
        else this.sidebar.formError(token, '');
      }
    } catch (error) {
      this.sidebar.formError(token, errorMessage(error));
      this.schedule();
    }
  }
}

export function activate(context: vscode.ExtensionContext): void {
  try {
    context.subscriptions.push(new AnnotationController(context));
  } catch (error) {
    void vscode.window.showErrorMessage(`Mark My Code could not start: ${errorMessage(error)}`);
    throw error;
  }
}
