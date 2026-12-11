// Checks that package.json and the code agree, since nothing else ties them together.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import * as contributions from '../src/contributions';
import { colors, defaultSwatches } from '../src/core/model';

// Compiled to dist/test, so the manifest is two levels up.
const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'));
const { commands, menus, keybindings, configuration, views, submenus } = manifest.contributes;
const declared = new Set<string>(commands.map(({ command }: { command: string }) => command));

test('color settings match the built-in colors', () => {
  const settings = configuration.properties;
  assert.deepEqual(settings['markMyCode.colors'].default, defaultSwatches);
  assert.deepEqual(Object.keys(settings['markMyCode.colors'].patternProperties), [`^(${colors.join('|')})$`]);
  assert.deepEqual(settings['markMyCode.defaultColor'].enum, [...colors]);
});

test('menus and keybindings refer only to declared commands and submenus', () => {
  const submenuIds = new Set(submenus.map(({ id }: { id: string }) => id));
  for (const [menu, items] of Object.entries(menus) as [string, { command?: string; submenu?: string }[]][]) {
    for (const item of items) {
      if (item.submenu) assert.ok(submenuIds.has(item.submenu), `${menu}: ${item.submenu}`);
      else assert.ok(declared.has(item.command ?? ''), `${menu}: ${item.command}`);
    }
  }
  for (const { command } of keybindings) assert.ok(declared.has(command), command);
});

test('every contribution uses the markMyCode prefix', () => {
  const ids = [
    ...declared,
    ...Object.keys(configuration.properties),
    ...Object.values(views)
      .flat()
      .map((view) => (view as { id: string }).id),
  ];
  for (const id of ids) assert.match(id, /^markMyCode\./);
});

test('IDs in contributions.ts are declared in package.json', () => {
  const viewIds = new Set(
    Object.values(views)
      .flat()
      .map((view) => (view as { id: string }).id),
  );
  assert.ok(viewIds.has(contributions.sidebarViewId));
  assert.ok(viewIds.has(contributions.previewViewId));
  assert.ok([...declared].every((command) => command.startsWith(`${contributions.commandPrefix}.`)));
  assert.ok(Object.keys(configuration.properties).every((key) => key.startsWith(`${contributions.settingsSection}.`)));
});
