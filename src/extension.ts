import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import * as vscode from 'vscode';
import { captureAnchor, resolveAnchor, SourceText } from './anchor';
import { Decorations, lastAnnotatedLine, swatches, type LocatedAnnotation } from './decorations';
import { categories, colors, scopeKey, type Annotation, type Color, type Details, type NewAnnotation, type Point, type Scope } from './model';
import { NotePreview, type NotePresentation } from './notePreview';
import type { Entry, ScopeOption, Snapshot } from './protocol';
import { contains, fileInScope, RepositoryScan } from './repositories';
import { Sidebar } from './sidebar';
import { AnnotationStore } from './store';

const hiddenKey = 'codeMargins.editorHidden';
const conflict = 'This annotation changed in another window. Close the form and reopen the annotation to see the latest version.';

type Target = Pick<NewAnnotation, 'scope' | 'file' | 'anchor'>;
type Draft = { token: string; target: Target; previous?: Annotation };
type Location = { range: vscode.Range } | { detached: string };

function pathFor(target: Pick<Target, 'scope' | 'file'>): string {
  return resolve(target.scope.root, target.file);
}

function scopeOption(scope: Scope): ScopeOption {
  let name = basename(scope.root) || scope.root;
  if (scope.kind === 'git') {
    const ref = scope.ref.startsWith('commit:') ? `Detached HEAD (${scope.ref.slice(7, 15)})` : scope.ref.replace(/^refs\/heads\//, '');
    name += ` · ${ref}`;
  }
  return { key: scopeKey(scope), label: name, description: scope.root };
}

function displayFile(target: Pick<Target, 'scope' | 'file'>): string {
  return target.file || basename(target.scope.root);
}

function point(position: vscode.Position): Point {
  return { line: position.line, column: position.character };
}

function position(value: Point): vscode.Position {
  return new vscode.Position(value.line, value.column);
}

function includesLine(range: vscode.Range, line: number): boolean {
  return line >= range.start.line && line <= lastAnnotatedLine(range);
}

function intersectsSelection(range: vscode.Range, selection: vscode.Selection): boolean {
  return selection.isEmpty ? range.contains(selection.active) : range.intersection(selection)?.isEmpty === false;
}

function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultColor(): Color {
  const requested = vscode.workspace.getConfiguration('codeMargins').get<Color>('defaultColor', 'amber');
  return colors.includes(requested) ? requested : 'amber';
}

function detailsFrom(message: object): Details | undefined {
  const { note, color, category, tags } = message as Record<string, unknown>;
  if (typeof note !== 'string' || note.length > 10000 || typeof tags !== 'string' || tags.length > 600) return undefined;
  if (!colors.some((value) => value === color) || (category !== '' && !categories.some((value) => value === category))) return undefined;
  const unique = new Map<string, string>();
  for (const raw of tags.split(',')) {
    const tag = raw.trim().replace(/^#+/, '').trim();
    if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
  }
  return { note: note.trim(), color: color as Color, category: category as Details['category'], tags: [...unique.values()] };
}

class CodeMargins implements vscode.Disposable {
  private readonly store: AnnotationStore;
  private readonly decorations: Decorations;
  private readonly notePreview: NotePreview;
  private readonly sidebar: Sidebar;
  private readonly output = vscode.window.createOutputChannel('Mark My Code');
  private readonly disposables: vscode.Disposable[] = [this.output];
  private readonly headWatchers = new Map<string, FSWatcher>();
  private readonly fileWatchers = new Map<string, vscode.Disposable>();
  private readonly sources = new WeakMap<vscode.TextDocument, { version: number; source: SourceText }>();
  private trackedFiles = new Set<string>();
  private activeScopes = new Set<string>();
  private draft?: Draft;
  private generation = 0;
  private visibleNotes?: { generation: number; byEditor: Map<vscode.TextEditor, LocatedAnnotation[]> };
  private canEditSelection?: boolean;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private hidden: boolean;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.store = new AnnotationStore(vscode.Uri.joinPath(context.globalStorageUri, 'annotations.sqlite').fsPath);
    this.decorations = new Decorations(context.extensionUri);
    this.notePreview = new NotePreview(context.extensionUri);
    this.sidebar = new Sidebar(context.extensionUri, (message) => void this.receive(message).catch((error: unknown) => this.report(error)));
    this.hidden = context.workspaceState.get(hiddenKey, false);
    this.sidebar.render(this.snapshot([], []));
    this.disposables.push(
      vscode.window.registerWebviewViewProvider('codeMargins.annotations', this.sidebar, { webviewOptions: { retainContextWhenHidden: true } }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.schedule()),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateEditMenu()),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
        if (textEditor === vscode.window.activeTextEditor) this.updateEditMenu();
        if (kind === vscode.TextEditorSelectionChangeKind.Mouse || kind === vscode.TextEditorSelectionChangeKind.Keyboard) {
          this.followPreview(textEditor);
        }
      }),
      vscode.window.onDidChangeWindowState(({ focused }) => { if (focused) this.schedule(); }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.schedule()),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (contentChanges.length && this.trackedFiles.has(document.uri.fsPath)) this.schedule();
      }),
      vscode.workspace.onDidRenameFiles(() => this.schedule()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration('codeMargins')) return;
        this.decorations.configure();
        this.schedule();
      }),
    );

    this.command('highlight', () => this.highlight(false));
    this.command('highlightWithColor', () => this.highlight(true));
    this.command('addNote', () => this.addNote());
    this.command('showNotePreview', (target) => this.showNotePreview(target));
    this.command('openNotePreview', (id) => this.openNote(id, 'panel'));
    this.command('openInlineNote', (id) => this.openNote(id, 'inline'));
    this.command('editAtCursor', () => this.manageAtCursor(false));
    this.command('deleteAtCursor', () => this.manageAtCursor(true));
    this.command('toggle', () => this.setHidden(!this.hidden));
    this.command('hide', () => this.setHidden(true));
    this.command('show', () => this.setHidden(false));
    void vscode.commands.executeCommand('setContext', 'codeMargins.hidden', this.hidden);
    this.schedule(0);
  }

  private command(name: string, run: (...args: unknown[]) => Promise<void>): void {
    this.disposables.push(vscode.commands.registerCommand(`codeMargins.${name}`, async (...args: unknown[]) => {
      try { await run(...args); } catch (error) { this.report(error); }
    }));
  }

  private report(error: unknown): void {
    if (this.disposed) return;
    const message = readableError(error);
    this.output.appendLine(message);
    void vscode.window.showErrorMessage(`Mark My Code: ${message}`);
  }

  private snapshot(scopes: ScopeOption[], entries: Entry[], problem?: string): Snapshot {
    return { scopes, entries, hidden: this.hidden, colors: swatches(), categories, problem };
  }

  private async setHidden(hidden: boolean): Promise<void> {
    this.hidden = hidden;
    if (hidden) {
      this.notePreview.close();
      for (const editor of vscode.window.visibleTextEditors) this.decorations.render(editor, []);
    }
    this.schedule(0);
    this.updateEditMenu();
    await Promise.all([
      this.context.workspaceState.update(hiddenKey, hidden),
      vscode.commands.executeCommand('setContext', 'codeMargins.hidden', hidden),
    ]);
  }

  private schedule(delay = 75): void {
    if (this.disposed) return;
    const generation = ++this.generation;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(generation).catch((error: unknown) => {
      if (generation !== this.generation || this.disposed) return;
      this.output.appendLine(readableError(error));
      this.sidebar.render(this.snapshot([], [], 'Could not load annotations. See Mark My Code in the Output panel.'));
    }), delay);
  }

  private async scopeFor(path: string, directory: boolean, scan = new RepositoryScan()): Promise<{ scope: Scope; head?: string }> {
    const repo = await scan.find(directory ? path : dirname(path));
    if (repo) return repo;
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(path))?.uri.fsPath;
    return { scope: folder || directory ? { kind: 'folder', root: folder ?? path, ref: '' } : { kind: 'file', root: path, ref: '' } };
  }

  private source(document: vscode.TextDocument): SourceText {
    const cached = this.sources.get(document);
    if (cached?.version === document.version) return cached.source;
    const source = new SourceText(document.getText());
    this.sources.set(document, { version: document.version, source });
    return source;
  }

  private locate(annotation: Annotation, document: vscode.TextDocument): Location {
    const result = resolveAnchor(annotation.anchor, this.source(document));
    if ('reason' in result) {
      return { detached: result.reason === 'ambiguous' ? 'Multiple possible matches in the file.' : 'The original selection could no longer be found.' };
    }
    return { range: new vscode.Range(position(result.start), position(result.end)) };
  }

  private async readDocument(path: string): Promise<vscode.TextDocument | { detached: string }> {
    try {
      if (!(await stat(path)).isFile()) return { detached: 'The original file is no longer available.' };
      return await vscode.workspace.openTextDocument(vscode.Uri.file(path));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { detached: 'The original file is missing or was moved.' };
      this.output.appendLine(readableError(error));
      return { detached: 'The file could not be read.' };
    }
  }

  private async refresh(generation: number): Promise<void> {
    const editors = vscode.window.visibleTextEditors;
    const folders = (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) => uri.scheme === 'file').map(({ uri }) => uri.fsPath);
    const known = this.store.repositoryRoots().filter((root) => folders.some((folder) => contains(folder, root)));
    const directories = new Set([...folders, ...known]);
    const paths = new Set(editors.filter(({ document }) => document.uri.scheme === 'file').map(({ document }) => document.uri.fsPath));
    const scan = new RepositoryScan();
    const scopes = new Map<string, Scope>();
    const heads = new Set<string>();
    const failures: string[] = [];
    const editorScopes = new Map<string, string>();
    const discover = async (path: string, directory: boolean) => {
      try {
        const result = await this.scopeFor(path, directory, scan);
        // A previous nested repository can be removed or cease to be a repository.
        if (directory && !folders.includes(path) && (result.scope.kind !== 'git' || result.scope.root !== path)) return;
        const key = scopeKey(result.scope);
        scopes.set(key, result.scope);
        if (result.head) heads.add(result.head);
        if (!directory) editorScopes.set(path, key);
      } catch (error) {
        failures.push(readableError(error));
      }
    };
    await Promise.all([...directories].map((path) => discover(path, true)).concat([...paths].map((path) => discover(path, false))));
    if (generation !== this.generation || this.disposed) return;
    this.watchHeads(heads);
    this.activeScopes = new Set(scopes.keys());
    const byFile = new Map<string, Annotation[]>();
    for (const scope of scopes.values()) {
      for (const annotation of this.store.list(scope)) {
        const path = pathFor(annotation);
        const file = byFile.get(path) ?? [];
        file.push(annotation);
        byFile.set(path, file);
      }
    }
    this.trackedFiles = new Set(byFile.keys());
    this.watchFiles();

    const entries: Entry[] = [];
    const locations = new Map<string, LocatedAnnotation[]>();
    const files = [...byFile];
    for (let offset = 0; offset < files.length; offset += 8) {
      await Promise.all(files.slice(offset, offset + 8).map(async ([path, annotations]) => {
        const document = await this.readDocument(path);
        if (generation !== this.generation || this.disposed) return;
        const located: LocatedAnnotation[] = [];
        for (const annotation of annotations) {
          const result = 'detached' in document ? document : this.locate(annotation, document);
          if ('range' in result) located.push({ annotation, range: result.range });
          entries.push({
            id: annotation.id, scope: scopeKey(annotation.scope), file: displayFile(annotation),
            line: ('range' in result ? result.range.start.line : annotation.anchor.start.line) + 1,
            excerpt: annotation.anchor.text.slice(0, 500), note: annotation.note, color: annotation.color,
            category: annotation.category, tags: annotation.tags, detached: 'detached' in result ? result.detached : undefined,
          });
        }
        locations.set(path, located);
      }));
      if (generation !== this.generation || this.disposed) return;
    }
    const visible = new Map<vscode.TextEditor, LocatedAnnotation[]>();
    for (const editor of editors) {
      const path = editor.document.uri.fsPath;
      const key = editorScopes.get(path);
      const found = editor.document.uri.scheme === 'file' && !this.hidden && key ? locations.get(path) ?? [] : [];
      visible.set(editor, found.filter(({ annotation }) => scopeKey(annotation.scope) === key));
    }
    this.notePreview.sync(visible);
    this.visibleNotes = { generation, byEditor: visible };
    this.updateEditMenu();
    for (const [editor, notes] of visible) this.decorations.render(editor, notes, this.notePreview.nativeMarker(editor.document));
    entries.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id));
    const options = [...scopes.values()].map(scopeOption).sort((a, b) => a.label.localeCompare(b.label) || a.description.localeCompare(b.description));
    const duplicates = new Set(options.filter((option, index) => options[index - 1]?.label === option.label || options[index + 1]?.label === option.label).map((option) => option.label));
    for (const option of options) if (duplicates.has(option.label)) option.label += ` (${option.description})`;
    if (failures.length) this.output.appendLine(failures.join('\n'));
    this.sidebar.render(this.snapshot(options, entries, failures.length ? 'Some repository scopes could not be read. See Mark My Code in the Output panel.' : undefined));
  }

  private watchHeads(heads: Set<string>): void {
    for (const [path, watcher] of this.headWatchers) {
      if (!heads.has(path)) { watcher.close(); this.headWatchers.delete(path); }
    }
    for (const path of heads) {
      if (this.headWatchers.has(path)) continue;
      try {
        // Git replaces HEAD atomically. Watching the parent keeps the watcher alive across checkouts.
        const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
          if (!name || name === basename(path)) this.schedule();
        });
        watcher.on('error', (error: Error) => {
          watcher.close();
          this.headWatchers.delete(path);
          this.output.appendLine(error.message);
        });
        this.headWatchers.set(path, watcher);
      } catch (error) {
        this.output.appendLine(readableError(error));
      }
    }
  }

  private watchFiles(): void {
    const directories = new Set([...this.trackedFiles].map(dirname));
    for (const [directory, watcher] of this.fileWatchers) {
      if (!directories.has(directory)) { watcher.dispose(); this.fileWatchers.delete(directory); }
    }
    const changed = (uri: vscode.Uri) => { if (this.trackedFiles.has(uri.fsPath)) this.schedule(); };
    for (const directory of directories) {
      if (this.fileWatchers.has(directory)) continue;
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(directory), '*'));
      this.fileWatchers.set(directory, vscode.Disposable.from(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed)));
    }
  }

  private async selection(): Promise<Target | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file' || editor.selection.isEmpty || !editor.document.getText(editor.selection).trim()) {
      void vscode.window.showInformationMessage('Select code in a local file to attach an annotation.');
      return undefined;
    }
    const file = editor.document.uri.fsPath;
    const anchor = captureAnchor(this.source(editor.document), point(editor.selection.start), point(editor.selection.end));
    const { scope } = await this.scopeFor(file, false);
    return { scope, file: fileInScope(scope, file), anchor };
  }

  private async isCurrent(target: Target): Promise<boolean> {
    const { scope } = await this.scopeFor(pathFor(target), false);
    return scopeKey(scope) === scopeKey(target.scope);
  }

  private async highlight(pick: boolean): Promise<void> {
    const target = await this.selection();
    if (!target) return;
    let color = defaultColor();
    if (pick) {
      const chosen = await vscode.window.showQuickPick(swatches().map((shade) => ({
        label: shade.name[0].toUpperCase() + shade.name.slice(1), color: shade.name,
      })), { title: 'Highlight With Color', placeHolder: 'Choose a highlight color' });
      if (!chosen) return;
      color = chosen.color;
    }
    if (!await this.isCurrent(target)) throw new Error('The repository or branch changed. Select the code again.');
    this.store.create({ ...target, note: '', category: '', tags: [], color });
    this.schedule(0);
    vscode.window.setStatusBarMessage(this.hidden ? 'Highlight saved · Editor annotations hidden' : 'Highlight saved', 2000);
  }

  private async addNote(): Promise<void> {
    const target = await this.selection();
    if (target) await this.openForm(target);
  }

  private async openForm(target: Target, previous?: Annotation): Promise<void> {
    if (this.draft) {
      await vscode.commands.executeCommand('codeMargins.annotations.focus');
      void vscode.window.showInformationMessage('Save or cancel the open annotation before starting another.');
      return;
    }
    const token = randomUUID();
    this.draft = { token, target, previous };
    await this.sidebar.edit({
      token, note: previous?.note ?? '', color: previous?.color ?? defaultColor(), category: previous?.category ?? '', tags: previous?.tags ?? [],
      title: previous ? 'Edit annotation' : 'Add note', location: `${displayFile(target)} · ${scopeOption(target.scope).label}`,
      excerpt: target.anchor.text.slice(0, 500), editing: !!previous,
    });
  }

  private async annotationAtCursor(title: string, notesOnly = false): Promise<Annotation | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') return;
    const selection = editor.selection;
    const wholeLine = notesOnly && vscode.workspace.getConfiguration('codeMargins').get<string>('highlightStyle', 'line') === 'line';
    return this.pickAnnotation(editor.document, title, notesOnly, (range) => {
      if (wholeLine && selection.isEmpty) return includesLine(range, selection.active.line);
      return intersectsSelection(range, selection);
    });
  }

  private updateEditMenu(): void {
    const editor = vscode.window.activeTextEditor;
    const matching = editor && !this.hidden && this.visibleNotes?.generation === this.generation
      && this.visibleNotes.byEditor.get(editor)?.some(({ range }) => intersectsSelection(range, editor.selection));
    const canEdit = matching === true;
    if (canEdit === this.canEditSelection) return;
    this.canEditSelection = canEdit;
    void vscode.commands.executeCommand('setContext', 'codeMargins.canEditSelection', canEdit);
  }

  private async pickAnnotation(
    document: vscode.TextDocument, title: string, notesOnly: boolean, includes: (range: vscode.Range) => boolean,
  ): Promise<Annotation | undefined> {
    const path = document.uri.fsPath;
    const { scope } = await this.scopeFor(path, false);
    const matches = this.store.list(scope).filter((annotation) => {
      if (pathFor(annotation) !== path || (notesOnly && !annotation.note)) return false;
      const location = this.locate(annotation, document);
      return 'range' in location && includes(location.range);
    });
    if (!matches.length) {
      void vscode.window.showInformationMessage(notesOnly ? 'There is no note at this location.' : 'No annotation at the cursor or selection. Detached annotations are listed in Mark My Code.');
      return;
    }
    if (matches.length === 1) return matches[0];
    const choice = await vscode.window.showQuickPick(matches.map((item) => ({
      label: (item.note || item.anchor.text).replace(/\s+/g, ' ').slice(0, 100),
      description: item.category || item.color, annotation: item,
    })), { title, placeHolder: 'Choose the annotation' });
    return choice?.annotation;
  }

  private async manageAtCursor(remove: boolean): Promise<void> {
    const annotation = await this.annotationAtCursor(remove ? 'Delete Annotation' : 'Edit Annotation');
    if (!annotation) return;
    if (remove) await this.deleteAnnotation(annotation);
    else await this.openForm(annotation, annotation);
  }

  private visibleNoteAtCursor(editor: vscode.TextEditor): LocatedAnnotation | undefined {
    if (this.visibleNotes?.generation !== this.generation || !editor.selection.isEmpty) return;
    const notes = this.visibleNotes.byEditor.get(editor);
    if (!notes?.length) return;
    const caret = editor.selection.active;
    const precise = notes.find(({ annotation, range }) => annotation.note && range.contains(caret));
    if (precise) return precise;
    if (vscode.workspace.getConfiguration('codeMargins').get<string>('highlightStyle', 'line') === 'line') {
      return notes.find(({ annotation, range }) => annotation.note && includesLine(range, caret.line));
    }
    return undefined;
  }

  private followPreview(editor: vscode.TextEditor): void {
    if (this.hidden || !this.notePreview.followsCursor) return;
    const note = this.visibleNoteAtCursor(editor);
    if (note) this.notePreview.follow(editor.document, note);
  }

  private async showNotePreview(target: unknown): Promise<void> {
    if (this.hidden) return;
    let editor = vscode.window.activeTextEditor;
    if (target instanceof vscode.Uri && editor?.document.uri.toString() !== target.toString()) {
      editor = vscode.window.visibleTextEditors.find(({ document }) => document.uri.toString() === target.toString());
    }
    const note = editor && this.visibleNoteAtCursor(editor);
    if (editor && note) await this.notePreview.show(editor.document, note, 'panel');
    else await this.notePreview.showPanel();
    this.schedule(0);
  }

  private async openNote(target: unknown, presentation: NotePresentation): Promise<void> {
    if (this.hidden) {
      void vscode.window.showInformationMessage('Show editor annotations to open a note.');
      return;
    }
    const title = presentation === 'panel' ? 'Open Note Preview' : 'Open Inline Note';
    let annotation: Annotation | undefined;
    if (typeof target === 'string') {
      annotation = this.store.get(target);
    } else if (typeof target === 'object' && target !== null && 'lineNumber' in target && 'uri' in target) {
      const { lineNumber, uri } = target;
      if (!(uri instanceof vscode.Uri) || uri.scheme !== 'file' || typeof lineNumber !== 'number' || !Number.isInteger(lineNumber) || lineNumber < 1) return;
      const document = await vscode.workspace.openTextDocument(uri);
      annotation = await this.pickAnnotation(document, title, true, (range) => includesLine(range, lineNumber - 1));
    } else {
      annotation = await this.annotationAtCursor(title, true);
    }
    if (annotation?.note) await this.jump(annotation, presentation);
  }

  private async jump(annotation: Annotation, preview?: NotePresentation): Promise<void> {
    if (!await this.isCurrent(annotation)) throw new Error('This annotation belongs to a different branch.');
    const document = await this.readDocument(pathFor(annotation));
    if ('detached' in document) {
      void vscode.window.showInformationMessage(`${document.detached} Select replacement code and choose Reattach in Mark My Code.`);
      return;
    }
    const located = this.locate(annotation, document);
    const editor = await vscode.window.showTextDocument(document);
    if ('range' in located) {
      const presentation = annotation.note && !this.hidden ? preview : undefined;
      editor.selection = new vscode.Selection(located.range.start, presentation ? located.range.start : located.range.end);
      editor.revealRange(located.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      if (presentation) {
        const opening = this.notePreview.show(document, { annotation, range: located.range }, presentation);
        this.schedule(0);
        await opening;
      }
    } else {
      const saved = document.validatePosition(position(annotation.anchor.start));
      editor.selection = new vscode.Selection(saved, saved);
      editor.revealRange(new vscode.Range(saved, saved), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      void vscode.window.showInformationMessage(`${located.detached} Select replacement code and choose Reattach in Mark My Code.`);
    }
  }

  private async reattach(annotation: Annotation): Promise<void> {
    const target = await this.selection();
    if (!target) return;
    if (scopeKey(target.scope) !== scopeKey(annotation.scope)) throw new Error('Select replacement code in the same repository and branch.');
    if (!await this.isCurrent(target)) throw new Error('The repository or branch changed. Select the replacement code again.');
    if (!this.store.update(annotation, { file: target.file, anchor: target.anchor })) throw new Error(conflict);
    this.schedule(0);
    vscode.window.setStatusBarMessage('Annotation reattached', 2000);
  }

  private async deleteAnnotation(annotation: Annotation): Promise<boolean> {
    const answer = await vscode.window.showWarningMessage('Delete this annotation?', { modal: true }, 'Delete');
    if (answer !== 'Delete') return false;
    if (!await this.isCurrent(annotation)) throw new Error('Switch to the annotation’s branch before deleting it.');
    if (!this.store.remove(annotation)) throw new Error(conflict);
    this.schedule(0);
    return true;
  }

  private closeDraft(token: string): void {
    if (this.draft?.token !== token) return;
    this.draft = undefined;
    this.sidebar.closeForm(token);
  }

  private async receive(value: unknown): Promise<void> {
    if (typeof value !== 'object' || value === null || !('type' in value)) return;
    if ('token' in value && typeof value.token === 'string' && this.draft?.token === value.token) {
      const { token, target, previous } = this.draft;
      if (value.type === 'cancel') this.closeDraft(token);
      try {
        if (value.type === 'save') {
          const details = detailsFrom(value);
          if (!details || (!previous && !details.note)) throw new Error('Enter a note and choose a valid color.');
          if (!await this.isCurrent(target)) throw new Error('Return to the original repository and branch to save this annotation.');
          if (this.draft?.token !== token) return;
          if (previous) {
            if (!this.store.update(previous, details)) throw new Error(conflict);
          } else {
            this.store.create({ ...target, ...details });
          }
          this.closeDraft(token);
          this.schedule(0);
        }
        if (value.type === 'delete' && previous) {
          if (await this.deleteAnnotation(previous)) this.closeDraft(token);
          else this.sidebar.formError(token, '');
        }
      } catch (error) {
        this.sidebar.formError(token, readableError(error));
        this.schedule();
      }
      return;
    }
    if (!('id' in value) || typeof value.id !== 'string') return;
    const annotation = this.store.get(value.id);
    if (!annotation || !this.activeScopes.has(scopeKey(annotation.scope))) { this.schedule(); return; }
    if (value.type === 'jump') await this.jump(annotation, 'panel');
    if (value.type === 'edit') await this.openForm(annotation, annotation);
    if (value.type === 'reattach') await this.reattach(annotation);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    for (const watcher of this.headWatchers.values()) watcher.close();
    for (const watcher of this.fileWatchers.values()) watcher.dispose();
    for (const disposable of this.disposables) disposable.dispose();
    this.decorations.dispose();
    this.notePreview.dispose();
    this.store.close();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  try {
    context.subscriptions.push(new CodeMargins(context));
  } catch (error) {
    void vscode.window.showErrorMessage(`Mark My Code could not start: ${readableError(error)}`);
    throw error;
  }
}
