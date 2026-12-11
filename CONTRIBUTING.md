# Contributing to Mark My Code

Thanks for helping. Bug reports, ideas, and pull requests are all welcome.

- **Found a bug or have an idea?** [Open an issue](https://github.com/gopal1604/mark-my-code/issues/new/choose).
- **Want to change code?** For anything beyond a small fix, open an issue first so we can agree on the approach.
- **Sending a pull request?** Keep it focused on one change, and make sure `npm run lint`, `npm run format:check`, and `npm test` pass. The pull request template has a short checklist.

## Requirements

- Desktop VS Code **1.110 or newer**. The extension stores annotations with the `node:sqlite` module that ships with it.
- Node.js **22.18 or newer**.

## Run and debug

```sh
npm ci
npm test
```

Open this folder in VS Code and press **F5** with the **Run Mark My Code** launch configuration. This compiles the TypeScript and opens an Extension Development Host. Open a local code file there and select some code.

- Set breakpoints in `src/` to debug the extension host.
- To debug the sidebar, run **Developer: Toggle Developer Tools** in the development window and inspect the sidebar webview.
- After editing, run `npm run compile` and reload the development window.

VS Code suggests the ESLint, Prettier, and EditorConfig extensions for this folder. With them installed, files are formatted when you save.

## Scripts

| Script            | What it does                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `npm run compile` | Type-checks and compiles the extension and the sidebar script into `dist/`.                   |
| `npm test`        | Compiles, then runs the unit tests in `test/` with the Node.js test runner.                   |
| `npm run lint`    | Checks the code with ESLint, including the project rules described under Conventions.         |
| `npm run format`  | Formats every file with Prettier. `npm run format:check` only reports differences.            |
| `npm run clean`   | Deletes `dist/`. Packaging runs it first, so files from renamed sources never reach the VSIX. |
| `npm run package` | Builds a `.vsix` with the official VS Code packager.                                          |

Continuous integration runs lint, the format check, and the tests on Linux, macOS, and Windows for every pull request.

## Project layout

```text
src/
  extension.ts       Entry point. Registers commands and events, and runs refreshes.
  config.ts          Typed access to the markMyCode.* settings.
  contributions.ts   IDs declared in package.json: views, context keys, and the command prefix.
  migration.ts       Copies settings saved under the old codeMargins.* names.
  protocol.ts        Messages between the extension and the sidebar webview.
  watchers.ts        Watches Git HEAD files and annotated files for changes made outside VS Code.
  core/              Plain Node.js logic. Never imports `vscode`, so it can be unit tested.
    anchor.ts        Records a selection and finds it again after the file changes.
    export.ts        Renders annotations as Markdown.
    model.ts         Annotation types, colors, categories, and size limits.
    scopes.ts        Finds the repository, branch, or folder an annotation belongs to.
    store.ts         SQLite storage shared by all VS Code windows.
  ui/                VS Code user interface.
    decorations.ts   Highlights, gutter icons, hovers, and inline previews.
    notePreview.ts   Shows a note in the Note Preview panel or as an inline comment thread.
    noteCard.ts      The Note Preview panel webview.
    sidebar.ts       Hosts the Annotations sidebar webview.
webview/
  sidebar.ts         Browser script for the sidebar. Compiled separately, with DOM types.
media/               Icons and webview styles.
test/                Unit tests for src/core, src/protocol.ts, and package.json.
docs/                Images for the README.
```

## How it works

1. **Refresh.** After a relevant event (editors, selections, file or Git HEAD changes, settings), `extension.ts` schedules a refresh. A refresh finds the active scopes, loads their annotations, locates each one in its file, then redraws the editors and the sidebar. Refreshes are debounced, and a refresh stops early when a newer one is scheduled.
2. **Sidebar.** The sidebar is a webview. After every refresh the extension sends it a complete `Snapshot`. The webview filters and renders it, and posts user actions back. See `src/protocol.ts`. The extension validates every message it receives.
3. **Concurrent windows.** Every annotation has a `revision`. An update or delete succeeds only if the revision has not changed since it was read, so two windows cannot silently overwrite each other.

## Conventions

- TypeScript in `strict` mode. Prettier formats everything; `.editorconfig` covers editors without it.
- `camelCase` for files, functions, and variables. `PascalCase` for classes, interfaces, and types.
- `src/core` never imports `vscode`. Add tests in `test/` when you change it. ESLint enforces the import rule.
- The webview imports only types from `src/`, and `src/core/model.ts` and `src/protocol.ts` import nothing from Node.js, because they are also compiled into the webview. ESLint enforces both.
- Never leave a promise unhandled: `await` it, or mark it with `void` and handle its errors.
- Every ID in `package.json` starts with `markMyCode.`. Code reads them from `src/contributions.ts`, and `test/manifest.test.ts` checks that the two agree.
- Command titles use title case, like other VS Code commands. Text inside views uses sentence case.
- Update `CHANGELOG.md` under **Unreleased** for every user-visible change.

## Anchors and storage

Each annotation stores the original selection, nearby text, and its line and column range. If code changes, Mark My Code looks for an exact or whitespace-tolerant match and uses nearby text to recover edited selections and distinguish repeated code. When a range cannot be identified confidently or a file is missing, the sidebar marks the annotation **Detached**. It can resolve again when the code returns. To move it manually, select replacement code in the same repository and branch, then click **Reattach** on the sidebar entry.

Annotations live in `annotations.sqlite` under VS Code’s local extension storage. Git checkouts and linked worktrees are scoped by their local root and branch. Switching branches changes the active annotations automatically, and switching back restores that branch’s set. Detached Git HEADs have their own scope per commit. Outside Git, annotations are scoped to the open folder or standalone file. The extension only reads project files and Git metadata. Annotations and visibility changes write to VS Code’s local storage.

## Package and install locally

```sh
npm run package
code --install-extension mark-my-code-<version>.vsix
```

If `code` is unavailable in your shell, use **Extensions → … → Install from VSIX…** and select the generated file. Reload VS Code if prompted. See the [VS Code publishing and packaging documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).

## Compatibility notes

- Before the `markMyCode` prefix, IDs started with `codeMargins`. `src/migration.ts` copies old settings once. The sidebar's hidden state falls back to the old key.
- Earlier test builds used other extension identifiers. Disable them before installing `stackscout.mark-my-code` to avoid duplicate commands and views. Each identifier has its own annotation database. Updates under the same identifier reuse that database.
- Versions 0.1.1 and later preserve Git branch names exactly. If 0.1.0 recorded annotations on a branch whose name ends in Unicode whitespace, those records use the trimmed branch name that 0.1.0 saved. They stay in that scope because the original branch name was absent from the saved record.

## README images

The README links to `docs/mark-my-code-demo.gif` with a relative path. When packaging, `vsce` rewrites it to the file on GitHub, so commit and push a new GIF before publishing a release that shows it.
