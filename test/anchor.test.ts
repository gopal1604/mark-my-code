import assert from 'node:assert/strict';
import test from 'node:test';
import { captureAnchor, resolveAnchor, SourceText } from '../src/core/anchor';

function capture(text: string, selected: string, start = 0) {
  const source = new SourceText(text);
  const offset = source.text.indexOf(selected, start);
  assert.ok(offset >= 0);
  return captureAnchor(source, source.pointAt(offset), source.pointAt(offset + selected.length));
}

function attached(anchor: ReturnType<typeof capture>, text: string) {
  const source = new SourceText(text);
  const range = resolveAnchor(anchor, source);
  assert.ok('start' in range, JSON.stringify(range));
  return { range, selected: source.text.slice(source.offsetAt(range.start), source.offsetAt(range.end)) };
}

test('unchanged files preserve the selected occurrence, CRLF positions, and UTF-16 columns', () => {
  const text = "// 🌱 start\r\nconst apple = '🍎';\r\nconst other = '🍎';\r\n";
  const anchor = capture(text, "'🍎'", 30);
  assert.deepEqual(attached(anchor, text.replace(/\r\n/g, '\n')).range, {
    start: { line: 2, column: 14 },
    end: { line: 2, column: 18 },
  });
});

test('surrounding context finds the right duplicate after lines are inserted', () => {
  const text = 'function start() {\n  validate();\n}\n\nfunction finish() {\n  validate();\n}\n';
  const anchor = capture(text, 'validate();', text.indexOf('function finish'));
  const moved = '// banner\n// new copyright\n' + text;
  assert.equal(attached(anchor, moved).range.start.line, 7);
});

test('a unique complete selection can move together with its code', () => {
  const text =
    'function first() { return 10; }\nexport function target() { return 20; }\nfunction last() { return 30; }';
  const selected = 'export function target() { return 20; }';
  const moved = selected + '\n' + text.replace(selected + '\n', '');
  const result = attached(capture(text, selected), moved);
  assert.equal(result.range.start.line, 0);
  assert.equal(result.selected, selected);
});

test('stable surrounding text recovers an edited selection with a new length', () => {
  const text =
    'function computeInvoiceSubtotal() {\n  return calculateTotal(order);\n}\nexport const currency = "USD";';
  const revised = 'calculateTotal(order, { includeTax: false })';
  const original = 'calculateTotal(order)';
  assert.equal(attached(capture(text, original), text.replace(original, revised)).selected, revised);
});

test('changed indentation can recover a moved multiline selection', () => {
  const text = 'if (available) {\n  initialize(user);\n  connect(user);\n}\n';
  const selection = 'initialize(user);\n  connect(user);';
  const result = attached(capture(text, selection), 'setup(() => {\n\tinitialize(user);\n\t\tconnect(user);\n});');
  assert.equal(result.selected, 'initialize(user);\n\t\tconnect(user);');
});

test('a removed selection stays detached', () => {
  const text = 'const startOfAnnotatedBlock = 1;\n  logImportantResult();\nconst endOfAnnotatedBlock = 2;';
  const selected = '  logImportantResult();\n';
  assert.deepEqual(resolveAnchor(capture(text, selected), new SourceText(text.replace(selected, ''))), {
    reason: 'changed',
  });
});

test('a surviving copy does not steal an annotation after its original occurrence is deleted', () => {
  const text = 'function primary() {\n  return getValue();\n}\nfunction secondary() {\n  return getValue();\n}\n';
  const anchor = capture(text, 'getValue()');
  assert.deepEqual(resolveAnchor(anchor, new SourceText(text.replace('getValue()', ''))), { reason: 'changed' });
});

test('removing a function does not move its annotation to an identical call in another function', () => {
  const selected = 'calculate(cart)';
  const remaining = 'export function tax(cart) {\n  return calculate(cart);\n}\n';
  for (const original of ['const total = calculate(cart);\n  return total;', 'return calculate(cart);']) {
    const before = `export function subtotal(cart) {\n  ${original}\n}\n\n${remaining}`;
    assert.deepEqual(resolveAnchor(capture(before, selected), new SourceText(remaining)), { reason: 'changed' });
  }
});

test('a whitespace-only match does not move a fragment to an unrelated expression', () => {
  const anchor = capture('const subtotal = calculate(cart, tax);', 'calculate(cart, tax)');
  const unrelated = new SourceText('render(calculate(cart,  tax));');
  assert.deepEqual(resolveAnchor(anchor, unrelated), { reason: 'changed' });
});

test('a surviving complete line needs context if the original selection was duplicated', () => {
  const selected = 'initialize(user, { resetState: true });';
  for (const substitute of [selected, selected.replace('resetState: true', 'resetState:  true')]) {
    const remaining = `function onRetry() {\n  ${substitute}\n}\n`;
    const before = `if (session) {\n  ${selected}\n  logSession();\n}\n\n${remaining}`;
    assert.deepEqual(resolveAnchor(capture(before, selected), new SourceText(remaining)), { reason: 'changed' });
  }
});

test('anchors saved before uniqueness was recorded still resolve with matching context', () => {
  const text = 'export function subtotal(cart) {\n  const total = calculate(cart);\n  return total;\n}\n';
  const { uniqueLineSelection: _unused, ...legacy } = capture(text, 'calculate(cart)');
  assert.equal(attached(legacy, text).range.start.line, 1);
  assert.equal(attached(legacy, '// inserted line\n' + text).range.start.line, 2);
});

test('context-identical copies stay detached after an edit makes their identity uncertain', () => {
  const before = ' '.repeat(4) + 'prefix '.repeat(25);
  const after = 'suffix '.repeat(25);
  const code = `${before}work();${after}\n`;
  const anchor = capture(code + code, 'work();');
  assert.deepEqual(resolveAnchor(anchor, new SourceText('// moved\n' + code + code)), { reason: 'ambiguous' });
});

test('when code returns, a detached annotation resolves without being rewritten', () => {
  const source = 'const result = readCachedValue(key);\n';
  const anchor = capture(source, 'readCachedValue(key)');
  assert.deepEqual(resolveAnchor(anchor, new SourceText('const unset = true;')), { reason: 'changed' });
  assert.equal(attached(anchor, source).selected, 'readCachedValue(key)');
});
