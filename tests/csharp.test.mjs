import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCSharp, maskCSharp } from '../scripts/lib/csharp.mjs';

const source = fs.readFileSync(new URL('./fixtures/Hard.cs', import.meta.url), 'utf8');
const symbols = parseCSharp(source);
const find = (name, scope) => symbols.find((s) => s.name === name && (scope === undefined || s.scope === scope));

test('masking keeps length and newlines', () => {
  const masked = maskCSharp(source);
  assert.equal(masked.length, source.length);
  assert.equal(masked.split('\n').length, source.split('\n').length);
  assert.ok(!masked.includes('a{b};c'), 'string contents are masked');
});

test('finds types with kinds, bases and attributes', () => {
  const weird = find('Weird<T>', '');
  assert.equal(weird.kind, 'class');
  assert.equal(weird.line, 5);
  assert.match(weird.signature, /partial class Weird<T> : Base<T>, IThing/);
  assert.deepEqual(weird.attrs.map((a) => a.name), ['Serializable']);
  assert.equal(find('IThing').kind, 'interface');
  assert.equal(find('Handler<T>').kind, 'delegate');
  assert.equal(find('Mode').kind, 'enum');
});

test('finds members, including generic methods ctags misses', () => {
  const subscribe = find('Subscribe<TEvent>', 'Weird<T>');
  assert.ok(subscribe, 'generic method found');
  assert.equal(subscribe.line, 16);
  assert.equal(subscribe.signature, 'IDisposable Subscribe<TEvent>(Action<TEvent> handler)');
  assert.equal(find('Count').signature, 'int Count { get; private set; }');
  assert.equal(find('Name').signature, 'string Name { get; }');
  assert.equal(find('Changed').kind, 'event');
  assert.equal(find('.ctor').signature, 'Weird(int a)');
  assert.equal(find('operator +').kind, 'operator');
  assert.equal(find('this[]').kind, 'indexer');
  assert.equal(find('Path').signature, 'private const string Path = "a{b};c"');
  assert.equal(find('Do', 'IThing').access, 'public');
});

test('braces inside strings, chars and lambdas do not break scopes', () => {
  assert.equal(find('Update').scope, 'Weird<T>');
  assert.equal(find('_f').scope, 'Weird<T>');
  assert.equal(find('IThing').scope, '');
});

test('attributes and enum members', () => {
  const speed = find('_speed');
  assert.deepEqual(speed.attrs.map((a) => a.name), ['SerializeField', 'Tooltip']);
  assert.equal(speed.attrs[1].args, '"Speed in m/s"');
  assert.deepEqual(symbols.filter((s) => s.kind === 'enum member').map((s) => s.signature), ['Idle = 0', 'Run', 'Flee = 1 << 2']);
});
