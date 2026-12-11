# Changelog

All notable changes to Mark My Code are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

## 0.2.0 - 2026-12-11

### Breaking changes

- Command, setting, and view IDs now start with `markMyCode.` instead of `codeMargins.`. Your `codeMargins.*` settings are copied to the new names the first time this version starts. Keyboard shortcuts you customized for the old command IDs must be set again: open **Mark My Code: Customize Keyboard Shortcuts**.
- `codeMargins.editAtCursor` and `codeMargins.deleteAtCursor` are now `markMyCode.editAnnotation` and `markMyCode.deleteAnnotation`.
- Default shortcuts now cover only the essential actions. **Show Note Preview** (Alt+Shift+P) and **Toggle Editor Annotations** (Alt+Shift+V) no longer have shortcuts; use the editor toolbar and sidebar buttons, or assign your own.

### Added

- **Edit Annotation** (Alt+Shift+E) and **Delete Annotation** (Alt+Shift+D) shortcuts for the annotation at the cursor.
- **Delete** on each sidebar entry and in the editor's **Mark My Code** context menu.
- Hovers link to **Open in Preview**, **Edit**, and **Delete**. Highlights without a note now have a hover too.
- **Go to Annotation…** searches every annotation in the open repositories and folders.
- **Go to Next Annotation** and **Go to Previous Annotation** move between annotations in the current file.
- **Export Annotations as Markdown…** in the sidebar's **…** menu.
- **Customize Keyboard Shortcuts** in the sidebar's **…** menu.

### Changed

- Annotations follow files and folders that are renamed or moved in VS Code, instead of becoming detached.
- Clicking a sidebar entry no longer opens the Note Preview panel. The panel shows the note when it is already open.
- Annotated files that are not open are read from disk, without opening them as documents, so language servers and linters are not woken up for them.
- With whole-line highlights, Edit, Delete, and hovers work anywhere on a highlighted line.

### Fixed

- The sidebar no longer shows "Open a file or folder to start annotating" while annotations are still loading.
- Sidebar entries align their note and labels with the file name.
- Packaging always starts from a clean build, so renamed source files cannot leave stale code in the extension.

## 0.1.9

- Initial release.
