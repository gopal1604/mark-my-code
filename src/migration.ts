import * as vscode from 'vscode';
import { legacySettingsSection, settingsSection } from './contributions';

const settingNames = [
  'defaultColor',
  'highlightStyle',
  'highlightOpacity',
  'inlinePreviews',
  'gutterIndicators',
  'colors',
];
const migratedStateKey = 'markMyCode.migratedLegacySettings';

/**
 * Copies user settings saved under the old `codeMargins` prefix to `markMyCode`, once per installation.
 * A setting the user already set under the new name is left alone. Old values are not deleted:
 * VS Code shows them as unknown settings in settings.json.
 */
export async function migrateLegacySettings(globalState: vscode.Memento): Promise<void> {
  if (globalState.get(migratedStateKey)) return;
  const legacy = vscode.workspace.getConfiguration(legacySettingsSection);
  const current = vscode.workspace.getConfiguration(settingsSection);
  for (const name of settingNames) {
    const value = legacy.inspect(name)?.globalValue;
    if (value === undefined || current.inspect(name)?.globalValue !== undefined) continue;
    await current.update(name, value, vscode.ConfigurationTarget.Global);
  }
  await globalState.update(migratedStateKey, true);
}
