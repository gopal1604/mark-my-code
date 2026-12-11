import { watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import * as vscode from 'vscode';

/**
 * Watches for changes that VS Code editor events do not report: Git HEAD files (branch switches and checkouts)
 * and the directories of annotated files (edits, moves, and deletes made outside VS Code).
 */
export class ChangeWatchers implements vscode.Disposable {
  private readonly heads = new Map<string, FSWatcher>();
  private readonly directories = new Map<string, vscode.Disposable>();
  private files = new Set<string>();

  constructor(
    private readonly onChange: () => void,
    private readonly log: (error: unknown) => void,
  ) {}

  /** Whether `path` is an annotated file. */
  tracks(path: string): boolean {
    return this.files.has(path);
  }

  watchHeads(paths: ReadonlySet<string>): void {
    for (const [path, watcher] of this.heads) {
      if (paths.has(path)) continue;
      watcher.close();
      this.heads.delete(path);
    }
    for (const path of paths) {
      if (this.heads.has(path)) continue;
      try {
        // Git replaces HEAD atomically. Watching the parent keeps the watcher alive across checkouts.
        const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
          if (!name || name === basename(path)) this.onChange();
        });
        watcher.on('error', (error: Error) => {
          watcher.close();
          this.heads.delete(path);
          this.log(error);
        });
        this.heads.set(path, watcher);
      } catch (error) {
        this.log(error);
      }
    }
  }

  watchFiles(paths: ReadonlySet<string>): void {
    this.files = new Set(paths);
    const directories = new Set([...paths].map(dirname));
    for (const [directory, watcher] of this.directories) {
      if (directories.has(directory)) continue;
      watcher.dispose();
      this.directories.delete(directory);
    }
    const changed = (uri: vscode.Uri) => {
      if (this.files.has(uri.fsPath)) this.onChange();
    };
    for (const directory of directories) {
      if (this.directories.has(directory)) continue;
      const pattern = new vscode.RelativePattern(vscode.Uri.file(directory), '*');
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      this.directories.set(
        directory,
        vscode.Disposable.from(
          watcher,
          watcher.onDidChange(changed),
          watcher.onDidCreate(changed),
          watcher.onDidDelete(changed),
        ),
      );
    }
  }

  dispose(): void {
    for (const watcher of this.heads.values()) watcher.close();
    for (const watcher of this.directories.values()) watcher.dispose();
    this.heads.clear();
    this.directories.clear();
  }
}
