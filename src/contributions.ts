// Identifiers declared in package.json. Keep both in sync.

export const settingsSection = 'markMyCode';
export const commandPrefix = 'markMyCode';
export const sidebarViewId = 'markMyCode.annotations';
export const previewViewId = 'markMyCode.notePreview';
export const commentControllerId = 'markMyCode.inlineNote';

/** Context key: editor annotations are hidden. */
export const hiddenContextKey = 'markMyCode.hidden';
/** Context key: the cursor or selection is on an annotation, so Edit and Delete are available. */
export const canEditContextKey = 'markMyCode.canEditSelection';
/** Workspace state key that remembers whether editor annotations are hidden. */
export const hiddenStateKey = 'markMyCode.editorHidden';

/** Identifiers used before 0.2.0, when the extension was called Code Margins. Read only to migrate. */
export const legacySettingsSection = 'codeMargins';
export const legacyHiddenStateKey = 'codeMargins.editorHidden';
