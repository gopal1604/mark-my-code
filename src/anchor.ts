import { createHash } from 'node:crypto';
import type { Anchor, Point } from './model';

const contextSize = 128;
const maxOccurrences = 256;
const maxWhitespaceScanSize = 2_000_000;
const minRelocationLength = 24;

export class SourceText {
  readonly text: string;
  private readonly lineStarts: number[] = [0];
  private hash?: string;
  private compact?: { text: string; offsets: number[] };

  constructor(text: string) {
    this.text = text.replace(/\r\n/g, '\n');
    for (let index = this.text.indexOf('\n'); index !== -1; index = this.text.indexOf('\n', index + 1)) {
      this.lineStarts.push(index + 1);
    }
  }

  get digest(): string {
    return this.hash ??= createHash('sha256').update(this.text, 'utf16le').digest('hex');
  }

  offsetAt(point: Point): number {
    if (point.line >= this.lineStarts.length) return this.text.length;
    const start = this.lineStarts[point.line];
    const end = (this.lineStarts[point.line + 1] ?? this.text.length + 1) - 1;
    return Math.min(start + point.column, end);
  }

  pointAt(offset: number): Point {
    let low = 0;
    let high = this.lineStarts.length;
    while (high - low > 1) {
      const middle = (low + high) >>> 1;
      if (this.lineStarts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low, column: offset - this.lineStarts[low] };
  }

  normalizedWhitespace(): { text: string; offsets: number[] } {
    if (this.compact) return this.compact;
    const offsets: number[] = [];
    const text = this.text.replace(/\s+/g, (space: string, offset: number) => {
      for (let index = offsets.length ? offsets[offsets.length - 1] + 1 : 0; index <= offset; index++) offsets.push(index);
      // The offset for collapsed whitespace is its last character. Searches start and end on non-whitespace.
      offsets[offsets.length - 1] = offset + space.length - 1;
      return ' ';
    });
    for (let index = offsets.length ? offsets[offsets.length - 1] + 1 : 0; index < this.text.length; index++) offsets.push(index);
    this.compact = { text, offsets };
    return this.compact;
  }
}

function coversLines(text: string, start: number, end: number): boolean {
  const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const lineEnd = text.indexOf('\n', end);
  return !text.slice(lineStart, start).trim()
    && (text[end - 1] === '\n' || !text.slice(end, lineEnd === -1 ? text.length : lineEnd).trim());
}

function isUniqueLineSelection(source: string, selection: string, start: number, end: number): boolean {
  if (selection.length < minRelocationLength || source.length > maxWhitespaceScanSize || !coversLines(source, start, end)) return false;
  const needle = selection.trim().replace(/\s+/g, ' ');
  if (needle.length < minRelocationLength) return false;
  const compact = source.replace(/\s+/g, ' ');
  const first = compact.indexOf(needle);
  return first !== -1 && compact.indexOf(needle, first + 1) === -1;
}

export function captureAnchor(source: SourceText, start: Point, end: Point): Anchor {
  const from = source.offsetAt(start);
  const to = source.offsetAt(end);
  const text = source.text.slice(from, to);
  return {
    text,
    before: source.text.slice(Math.max(0, from - contextSize), from),
    after: source.text.slice(to, to + contextSize),
    start, end, digest: source.digest,
    uniqueLineSelection: isUniqueLineSelection(source.text, text, from, to),
  };
}

export type Resolution = { start: Point; end: Point } | { reason: 'ambiguous' | 'changed' };

interface Candidate {
  start: number;
  end: number;
  before: number;
  after: number;
  strength: number;
  distance: number;
}

function occurrences(text: string, needle: string): number[] | undefined {
  const matches: number[] = [];
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
    if (matches.length === maxOccurrences) return undefined;
    matches.push(index);
  }
  return matches;
}

function matchingSide(text: string, context: string, boundary: number, before: boolean): number {
  let length = 0;
  while (length < context.length) {
    const contextIndex = before ? context.length - length - 1 : length;
    const textIndex = before ? boundary - length - 1 : boundary + length;
    if (context[contextIndex] !== text[textIndex]) break;
    length++;
  }
  const matched = before ? context.slice(context.length - length) : context.slice(0, length);
  return matched.trim() ? length : 0;
}

function contextBoundaries(text: string, context: string, before: boolean): number[] {
  if (!context) return [before ? 0 : text.length];
  for (const size of new Set([Math.min(64, context.length), 32, 16, 8, 4])) {
    if (size > context.length) continue;
    const snippet = before ? context.slice(-size) : context.slice(0, size);
    if (snippet.trim().length < 3) continue;
    const matches = occurrences(text, snippet);
    if (matches?.length) return matches.map((offset) => before ? offset + snippet.length : offset);
  }
  return [];
}

function order(candidates: Candidate[]): Candidate[] {
  return candidates.sort((a, b) => b.strength - a.strength || a.distance - b.distance);
}

function distinguished(candidates: Candidate[]): Candidate | undefined {
  const [first, second] = candidates;
  if (!first || !second) return first;
  // A line number can support a context match, but cannot distinguish identical copies on its own.
  const gap = first.strength - second.strength;
  if (gap >= 6 || (gap >= 2 && first.distance + 3 < second.distance)) return first;
  return undefined;
}

function hasReliableContext(match: Candidate, anchor: Anchor): boolean {
  return Math.max(match.before, match.after) >= 32
    || (Math.min(match.before, match.after) >= 8 && match.strength >= 24)
    || (match.strength >= 8 && match.strength === anchor.before.length + anchor.after.length);
}

export function resolveAnchor(anchor: Anchor, source: SourceText): Resolution {
  const { text } = source;
  const original = source.offsetAt(anchor.start);
  if (text.startsWith(anchor.text, original) && source.digest === anchor.digest) {
    return { start: anchor.start, end: anchor.end };
  }

  const candidate = (start: number, end: number): Candidate => {
    const from = source.pointAt(start);
    const to = source.pointAt(end);
    const before = matchingSide(text, anchor.before, start, true);
    const after = matchingSide(text, anchor.after, end, false);
    return {
      start, end, before, after,
      strength: before + after,
      distance: Math.abs(from.line - anchor.start.line) + Math.abs(to.line - anchor.end.line)
        + Math.min(2, Math.abs(from.column - anchor.start.column) / 8),
    };
  };
  const position = (match: Candidate): Resolution => ({ start: source.pointAt(match.start), end: source.pointAt(match.end) });

  const exactOffsets = occurrences(text, anchor.text);
  const exact = order((exactOffsets ?? []).map((offset) => candidate(offset, offset + anchor.text.length)));
  const bestExact = distinguished(exact);
  const exactStrength = bestExact?.strength ?? 0;
  if (bestExact && exactStrength >= 24 && exactStrength === anchor.before.length + anchor.after.length) return position(bestExact);

  const starts = contextBoundaries(text, anchor.before, true);
  const ends = contextBoundaries(text, anchor.after, false);
  const edited: Candidate[] = [];
  let removedStrength = 0;
  for (const start of starts) {
    for (const end of ends) {
      if (end < start || end - start > anchor.text.length * 2 + 32) continue;
      const match = candidate(start, end);
      if (match.strength < 16) continue;
      if (text.slice(start, end).trim()) edited.push(match);
      else removedStrength = Math.max(removedStrength, match.strength);
    }
  }
  const bestEdited = distinguished(order(edited));
  if (removedStrength && removedStrength >= Math.max(exactStrength, bestEdited?.strength ?? 0)) return { reason: 'changed' };
  if (bestEdited && bestEdited.strength >= exactStrength + 8) {
    return position(bestEdited);
  }
  if (bestExact && hasReliableContext(bestExact, anchor)) return position(bestExact);

  const compactNeedle = anchor.text.trim().replace(/\s+/g, ' ');
  // Local context can disappear when an entire block moves. Only allow that shortcut
  // when the selection contained complete lines and was unique when it was captured.
  const canMoveWithoutContext = anchor.uniqueLineSelection === true;
  if (bestExact && exact.length === 1 && canMoveWithoutContext && coversLines(text, bestExact.start, bestExact.end)) {
    return position(bestExact);
  }
  let ambiguousWhitespace = false;
  if (compactNeedle.length >= 6 && exact.length <= 1 && exactOffsets && text.length <= maxWhitespaceScanSize) {
    const compact = source.normalizedWhitespace();
    const matches = occurrences(compact.text, compactNeedle);
    if (!matches) return { reason: 'ambiguous' };
    const normalized = order(matches.map((offset) => candidate(compact.offsets[offset], compact.offsets[offset + compactNeedle.length - 1] + 1)));
    const whitespaceMatch = distinguished(normalized);
    if (whitespaceMatch && (hasReliableContext(whitespaceMatch, anchor)
      || (normalized.length === 1 && canMoveWithoutContext && coversLines(text, whitespaceMatch.start, whitespaceMatch.end)))) {
      return position(whitespaceMatch);
    }
    ambiguousWhitespace = normalized.length > 1 && !whitespaceMatch;
  }
  if (!exactOffsets || exact.length > 1 || ambiguousWhitespace || edited.length > 1) return { reason: 'ambiguous' };
  return { reason: 'changed' };
}
