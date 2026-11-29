# Mark My Code development

## Run and debug

Use desktop VS Code **1.110 or newer** and Node.js **22.18 or newer**. From the extension folder:

```sh
npm ci
npm test
```

Open this folder in VS Code and press **F5** with the **Run Mark My Code** launch configuration. This compiles the TypeScript and opens an Extension Development Host. Open a local code file there and select some code. Set breakpoints in `src/` to debug the extension host. For sidebar client debugging, run **Developer: Toggle Developer Tools** in the development window and inspect the sidebar webview. After editing, run `npm run compile` and reload the development window.

## Package and install locally

```sh
npm run package -- --out stackscout.mark-my-code-0.1.9.vsix
code --install-extension stackscout.mark-my-code-0.1.9.vsix
```

If `code` is unavailable in your shell, use **Extensions → … → Install from VSIX…** and select the generated file. Reload VS Code if prompted. Packaging uses the official VS Code packager. [VS Code publishing and packaging documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)

Disable earlier test builds (`local-tools.code-margins` or `sivagopal.mark-my-code`) before installing `stackscout.mark-my-code` to avoid duplicate commands and views. Each identifier has its own annotation database. Updates under the same identifier reuse that database.

Versions 0.1.1 and later preserve Git branch names exactly. If 0.1.0 recorded annotations on a branch whose name ends in Unicode whitespace, those records use the trimmed branch name that 0.1.0 saved. They stay in that scope because the original branch name was absent from the saved record.

## Anchors and storage

Each annotation stores the original selection, nearby text, and its line and column range. If code changes, Mark My Code looks for an exact or whitespace-tolerant match and uses nearby text to recover edited selections and distinguish repeated code. When a range cannot be identified confidently or a file is missing, the sidebar marks the annotation **Detached**. It can resolve again when the code returns. To move it manually, select replacement code in the same repository and branch, then click **Reattach** on the sidebar entry.

Annotations live in `annotations.sqlite` under VS Code’s local extension storage. Git checkouts and linked worktrees are scoped by their local root and branch. Switching branches changes the active annotations automatically, and switching back restores that branch’s set. Detached Git HEADs have their own scope per commit. Outside Git, annotations are scoped to the open folder or standalone file. The extension only reads project files and Git metadata. Annotations and visibility changes write to VS Code’s local storage.

## Settings example

```jsonc
"codeMargins.colors": {
  "amber": { "light": "#AE7400", "dark": "#FFCB55" },
  "blue": { "dark": "#85C2FF" }
},
"codeMargins.inlinePreviews": true
```

## Demo asset

The walkthrough is in `docs/mark-my-code-demo.gif`. The Details page loads it from the `mark-my-code-assets` Cloudflare Worker. When changing the walkthrough, deploy the updated GIF as a static asset at `/mark-my-code-demo.gif`.
