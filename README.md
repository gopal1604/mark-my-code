Highlight code and attach personal notes in VS Code. Annotations are stored locally by repository and Git branch.

![Mark My Code walkthrough showing how to highlight code, add a note, and open Note Preview](docs/mark-my-code-demo.gif)

## Quick start

1. Select code, right-click, and choose **Mark My Code → Highlight** or **Add Note…**.
2. Hover over an annotated line to read its note, or to edit or delete it.
3. Open **Mark My Code** in the Activity Bar to search, filter, edit, and export annotations.

## Features

- **Highlights and notes** in four colors, with optional categories and tags.
- **Per branch:** each Git branch keeps its own annotations, and switching back restores them.
- **Follows your code:** annotations move with edits, and with files renamed or moved in VS Code. If the code cannot be found, the annotation is marked **Detached**: select its new location and click **Reattach** in the sidebar.
- **Find them fast:** search and filter in the sidebar, run **Go to Annotation…**, or step through the current file with **Go to Next Annotation** and **Go to Previous Annotation**.
- **Note Preview** panel and inline notes. Open them from the editor toolbar or the line number context menu.
- **Export as Markdown** from the sidebar's **…** menu.
- **Private:** everything stays on your machine. Nothing is sent anywhere.

## Keyboard shortcuts

Hold **Option+Shift** on macOS or **Alt+Shift** on Windows and Linux.

| Key   | Action                              |
| ----- | ----------------------------------- |
| **L** | Highlight the selection             |
| **N** | Add a note to the selection         |
| **E** | Edit the annotation at the cursor   |
| **D** | Delete the annotation at the cursor |

To change them, or to add shortcuts for other commands, choose **Customize Keyboard Shortcuts** in the sidebar's **…** menu. Every command is also in the Command Palette under **Mark My Code**.

## Settings

Find these in **Settings → Mark My Code**.

| Setting                       | Default  | Description                                                         |
| ----------------------------- | -------- | ------------------------------------------------------------------- |
| `markMyCode.defaultColor`     | `amber`  | Color for quick highlights and new notes.                           |
| `markMyCode.highlightStyle`   | `line`   | `line` colors each annotated line; `selection` only the exact text. |
| `markMyCode.highlightOpacity` | `0.24`   | Opacity of the highlight background, from 0.05 to 0.5.              |
| `markMyCode.inlinePreviews`   | `false`  | Show a short note preview at the end of the annotated line.         |
| `markMyCode.gutterIndicators` | `true`   | Show an icon beside annotated lines.                                |
| `markMyCode.colors`           | built in | Custom `#RRGGBB` swatch colors for light and dark themes.           |

## Contributing

Bug reports, ideas, and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
