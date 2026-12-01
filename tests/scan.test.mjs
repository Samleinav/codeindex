import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CLI = new URL('../scripts/codeindex.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeindex-test-'));
  fs.mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'core', 'Bus.cs'), [
    'namespace Demo {',
    '  /// <summary>Event bus.</summary>',
    '  public class Bus {',
    '    /// <summary>Sends an event.</summary>',
    '    public void Send(int id) { }',
    '    public void Clear() { }',
    '  }',
    '}',
  ].join('\n'));
  fs.mkdirSync(path.join(root, 'codeindex'));
  fs.writeFileSync(path.join(root, 'codeindex', 'codeindex.json'), JSON.stringify({
    project: 'Demo',
    systems: [{ id: 'messaging', name: 'Messaging', description: 'Events.' }],
    units: [{ id: 'core', system: 'messaging', description: 'Core code.', paths: ['src/core/**/*.cs'] }],
  }));
  return root;
}

const run = (root, args, date = '2026-01-01') => spawnSync(process.execPath, [CLI, ...args, '--root', root], { encoding: 'utf8', env: { ...process.env, CODEINDEX_TODAY: date } });
const read = (root, rel) => fs.readFileSync(path.join(root, 'codeindex', rel), 'utf8');

test('init creates templates and generated docs', () => {
  const root = project();
  const r = run(root, ['init']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const f of ['MAP.md', 'INDEX.md', 'STATE.md', 'CHANGELOG.md', 'units/core.md', 'systems/messaging.md', 'data/core.json', 'data/state.json']) {
    assert.ok(fs.existsSync(path.join(root, 'codeindex', f)), f);
  }
  const unit = read(root, 'units/core.md');
  assert.match(unit, /\*\*Version:\*\* 0\.1/);
  assert.match(unit, /\| 5 \| `void Send\(int id\)` \| Sends an event\. \|/);
  assert.equal(run(root, ['scan', '--check']).status, 0);
});

test('missing descriptions are listed and taken from data files', () => {
  const root = project();
  run(root, ['init']);
  assert.match(run(root, ['todo']).stdout, /Bus › void Clear\(\)/);
  const dataPath = path.join(root, 'codeindex', 'data', 'core.json');
  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  data.files['src/core/Bus.cs'].symbols['Bus › void Clear()'] = 'Drops every listener.';
  fs.writeFileSync(dataPath, JSON.stringify(data));
  run(root, ['scan']);
  assert.match(read(root, 'units/core.md'), /Drops every listener\./);
  assert.match(run(root, ['todo']).stdout, /all descriptions present/);
});

test('changes bump the version once per day and --check detects staleness', () => {
  const root = project();
  run(root, ['init'], '2026-01-01');
  const file = path.join(root, 'src', 'core', 'Bus.cs');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Send(int id)', 'Send(int id, bool now)'));
  assert.equal(run(root, ['scan', '--check'], '2026-01-02').status, 1);
  run(root, ['scan'], '2026-01-02');
  let unit = read(root, 'units/core.md');
  assert.match(unit, /\*\*Version:\*\* 0\.2/);
  assert.match(unit, /~ `Bus\.Send`: `void Send\(int id\)` → `void Send\(int id, bool now\)`/);

  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('public void Clear() { }', 'public void Clear() { }\n    /// <summary>Stops.</summary>\n    public void Stop() { }'));
  run(root, ['scan'], '2026-01-02');
  unit = read(root, 'units/core.md');
  assert.match(unit, /\*\*Version:\*\* 0\.2/, 'same day: no new version');
  assert.match(unit, /\+ `Bus\.Stop`: `void Stop\(\)`/);
  assert.equal(run(root, ['scan', '--check'], '2026-01-02').status, 0);
});

test('hand-written blocks are preserved', () => {
  const root = project();
  run(root, ['init']);
  const unitPath = path.join(root, 'codeindex', 'units', 'core.md');
  fs.writeFileSync(unitPath, fs.readFileSync(unitPath, 'utf8').replace('_None._', 'Keep me.'));
  const mapPath = path.join(root, 'codeindex', 'MAP.md');
  fs.writeFileSync(mapPath, fs.readFileSync(mapPath, 'utf8').replace('_TODO: one paragraph._', 'A demo project.'));
  run(root, ['scan']);
  assert.match(read(root, 'units/core.md'), /Keep me\./);
  assert.match(read(root, 'MAP.md'), /A demo project\./);
  assert.match(read(root, 'MAP.md'), /\[Messaging\]\(systems\/messaging\.md\)/);
});

test('a doc comment belongs only to the declaration right below it', () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'src', 'core', 'Fields.cs'), [
    'namespace Demo {',
    '  public class Fields {',
    '    /// <summary>First field.</summary>',
    '    [SerializeField] public int First;',
    '    [Tooltip("Second from tooltip.")]',
    '    [SerializeField] public int Second;',
    '  }',
    '}',
  ].join('\n'));
  run(root, ['init']);
  const unit = read(root, 'units/core.md');
  assert.match(unit, /`int First` \| First field\. \|/);
  assert.match(unit, /`int Second` \| Second from tooltip\. \|/);
});

test('changes shows In progress, only new index lines, and warns about unlogged work', () => {
  const root = project();
  run(root, ['init'], '2026-01-01');
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'start');

  let out = run(root, ['changes'], '2026-01-01').stdout;
  assert.match(out, /In progress \(STATE\.md\):\n  \(nothing\)/);
  assert.match(out, /Index changes since then:\n  \(none\)/, 'same-day entries that already existed are not listed');
  assert.doesNotMatch(out, /WARNING/);

  const statePath = path.join(root, 'codeindex', 'STATE.md');
  fs.writeFileSync(statePath, fs.readFileSync(statePath, 'utf8').replace('_Nothing._', 'Adding Bus.Stop; next: tests.'));
  const file = path.join(root, 'src', 'core', 'Bus.cs');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('public void Clear() { }', 'public void Clear() { }\n    /// <summary>Stops.</summary>\n    public void Stop() { }'));
  run(root, ['scan'], '2026-01-02');
  out = run(root, ['changes'], '2026-01-02').stdout;
  assert.match(out, /  Adding Bus\.Stop; next: tests\./);
  assert.match(out, /units\/core\.md 0\.2: \+ `Bus\.Stop`: `void Stop\(\)`/);
  assert.match(out, /WARNING: this work has no codeindex\/CHANGELOG\.md entry/);

  const logPath = path.join(root, 'codeindex', 'CHANGELOG.md');
  fs.appendFileSync(logPath, '\n## 2026-01-01 — test\n');
  assert.doesNotMatch(run(root, ['changes'], '2026-01-02').stdout, /WARNING/, 'a pending CHANGELOG entry means the session is being closed');
});

test('plan: missing plan exits 1 with guidance; init and changes mention it', () => {
  const root = project();
  const init = run(root, ['init']);
  assert.match(init.stdout, /no plan yet/);
  const r = run(root, ['plan']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /build the plan together now, or refine it from their ideas/);
  assert.match(r.stdout, /templates\/PLAN\.md/);
});

test('plan: one file, each heading with checkboxes is a phase; fences ignored; deferred does not block', () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'PLAN.md'), [
    '# Plan — Demo',
    '## Phase 1 — Base',
    '- [x] 1.1 Bus — done when tests pass',
    '- [-] 1.2 Logo — waiting for the user',
    '### Phase 2 — Shop',
    '```',
    '- [ ] not a task',
    '```',
    '- [x] 2.1 Cart',
    '- [ ] 2.2 **Checkout** — done when `pay()` works',
    '## Notes',
    'No tasks here.',
  ].join('\n'));
  run(root, ['init']);
  const r = run(root, ['plan']);
  assert.match(r.stdout, /^Plan: PLAN\.md/, 'PLAN.md is found without a "plan" key');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ Phase 1 — Base {2}1\/2 \(1 deferred\)/);
  assert.match(r.stdout, /▶ Phase 2 — Shop {2}1\/2/);
  assert.doesNotMatch(r.stdout, /Notes/);
  assert.match(r.stdout, /Next task: PLAN\.md:10 {2}2\.2 Checkout — done when pay\(\) works/);
  assert.match(r.stdout, /Deferred:\n {2}PLAN\.md:4 {2}1\.2 Logo/);
});

test('plan: one document per phase via globs, natural order, all done', () => {
  const root = project();
  fs.mkdirSync(path.join(root, 'docs', 'phases'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'phases', 'phase-10.md'), '# Ten\n- [x] a\n');
  fs.writeFileSync(path.join(root, 'docs', 'phases', 'phase-2.md'), '# Two\n- [x] b\n');
  run(root, ['init']);
  const cfgPath = path.join(root, 'codeindex', 'codeindex.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.plan = { overview: null, phases: ['docs/phases/*.md'] };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const r = run(root, ['plan']);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.indexOf('Two') < r.stdout.indexOf('Ten'), 'natural order');
  assert.match(r.stdout, /All phases done\. Next: plan the next phase with the user/);
});

test('find returns file and line', () => {
  const root = project();
  run(root, ['init']);
  const r = run(root, ['find', 'send']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /src\/core\/Bus\.cs:5/);
});
