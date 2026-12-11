// Typed access to the `markMyCode.*` settings declared in package.json.
import * as vscode from 'vscode';
import { settingsSection } from './contributions';
import { colors, defaultSwatches, type Color } from './core/model';
import type { Swatch } from './protocol';

function setting<T>(key: string, fallback: T): T {
  return vscode.workspace.getConfiguration(settingsSection).get<T>(key, fallback);
}

function hexColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

export function affectsSettings(event: vscode.ConfigurationChangeEvent): boolean {
  return event.affectsConfiguration(settingsSection);
}

/** The color for quick highlights and new notes. */
export function defaultColor(): Color {
  const requested = setting<string>('defaultColor', 'amber');
  return colors.find((color) => color === requested) ?? 'amber';
}

/** True when highlights span whole lines, false when they cover only the selected text. */
export function highlightsWholeLines(): boolean {
  return setting('highlightStyle', 'line') === 'line';
}

/** The highlight opacity as a two-digit hex alpha, for appending to `#RRGGBB`. */
export function highlightAlpha(): string {
  const opacity = setting('highlightOpacity', 0.24);
  const clamped = Math.max(0.05, Math.min(0.5, Number.isFinite(opacity) ? opacity : 0.24));
  return Math.round(clamped * 255)
    .toString(16)
    .padStart(2, '0');
}

export function showsGutterIndicators(): boolean {
  return setting('gutterIndicators', true);
}

export function showsInlinePreviews(): boolean {
  return setting('inlinePreviews', false);
}

/** The swatch for each color: the user's `#RRGGBB` values where valid, else the defaults. */
export function swatches(): Swatch[] {
  const custom = setting<Partial<Record<Color, Partial<Omit<Swatch, 'name'>>>> | undefined>('colors', undefined);
  return colors.map((name) => ({
    name,
    light: hexColor(custom?.[name]?.light, defaultSwatches[name].light),
    dark: hexColor(custom?.[name]?.dark, defaultSwatches[name].dark),
  }));
}
