#!/usr/bin/env node
// codeindex — a navigable, versioned code index for AI agents and humans.
// Node >= 22, no npm dependencies. Optional: Universal Ctags for non-C# languages.
//
// Commands (run from anywhere inside the project, or pass --root <dir>):
//   init                 create codeindex/ with a starter config and templates, then scan
//   plan                 phases and task checkboxes from the plan in codeindex.json: progress, current phase, next task
//   scan [--check]       refresh symbols, render docs, bump versions; --check only verifies (exit 1 if stale)
//   todo [unit]          list symbols/files that still need a description
//   find <text>          search units, files and symbols (name, signature, description)
//   changes [--since R]  since the last CHANGELOG commit (or rev R): STATE "In progress", commits, files by unit, new index entries; warns about unlogged work
//   install-hook         install a git pre-commit hook that refuses commits with a stale index
//   version              print the codeindex version
//
// Layout (codeindex/):  codeindex.json (config) · MAP.md · INDEX.md · STATE.md · CHANGELOG.md
//                       systems/<id>.md · units/<id>.md · data/<unit>.json (descriptions) · data/state.json
// Exit codes: 0 ok · 1 stale (--check) or not found · 2 error.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCSharp } from './lib/csharp.mjs';

const VERSION = '0.2.0';
const DIR = 'codeindex';
const PLAN_CANDIDATES = ['PLAN.md', 'ROADMAP.md', 'docs/PLAN.md', 'docs/ROADMAP.md'];
const GEN_MARK = '<!-- codeindex:generated — do not edit by hand (except the Notes block). Descriptions live in codeindex/data/<unit>.json -->';
const NOTES_BEGIN = '<!-- codeindex:notes -->';
const NOTES_END = '<!-- codeindex:notes-end -->';
const SEP = '│';
const DEFAULT_EXCLUDES = ['**/node_modules/**', '**/.git/**', '**/Library/**', '**/Temp/**', '**/Logs/**', '**/obj/**', '**/bin/**', '**/Build/**', '**/Builds/**', '**/UserSettings/**', '**/codeindex/**', '**/dist/**', '**/.venv/**', '**/__pycache__/**'];
const CTAGS_SKIP_KINDS = new Set(['local', 'namespace', 'package', 'import', 'parameter', 'label', 'macroparam', 'module', 'heading', 'chapter', 'section', 'subsection', 'unknown', 'reference', 'externvar', 'alias']);
const TYPE_KINDS = new Set(['class', 'struct', 'interface', 'enum', 'record', 'record struct', 'record class', 'delegate', 'trait', 'type', 'typedef', 'union', 'protocol', 'object']);
const INSTALL = {
  node: 'Install Node.js >= 22: winget install OpenJS.NodeJS.LTS · brew install node · or https://nodejs.org',
  ctags: 'Install Universal Ctags: winget install UniversalCtags.Ctags · brew install universal-ctags · apt install universal-ctags',
};

// ───────────────────────── entry ─────────────────────────

const args = process.argv.slice(2);
const command = args[0] || 'help';
/** True when a CLI flag is present. */
const flag = (name) => args.includes(name);
/** Value that follows a CLI option, if any. */
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

/** CLI entry point: checks Node version and dispatches the command. */
function main() {
try {
  if (Number(process.versions.node.split('.')[0]) < 22) { console.error(INSTALL.node); process.exit(2); }
  if (command === 'version' || command === '--version') { console.log(VERSION); process.exit(0); }
  if (!['init', 'plan', 'scan', 'todo', 'find', 'changes', 'install-hook'].includes(command)) {
    const header = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 19).map((l) => l.slice(3));
    console.log(`codeindex ${VERSION}\n` + header.join('\n'));
    process.exit(command === 'help' || command === '--help' ? 0 : 2);
  }
  const root = findRoot(option('--root'), command === 'init' || command === 'install-hook');
  const today = process.env.CODEINDEX_TODAY || new Date().toLocaleDateString('sv-SE');
  switch (command) {
    case 'init': process.exit(init(root, today));
    case 'plan': process.exit(planCommand(root));
    case 'scan': process.exit(scan(root, today, flag('--check')));
    case 'todo': process.exit(todo(root, positional()[0]));
    case 'find': process.exit(find(root, positional().join(' ')));
    case 'changes': process.exit(changes(root, option('--since')));
    case 'install-hook': process.exit(installHook(root));
  }
} catch (e) {
  console.error('codeindex: ' + (e && e.message ? e.message : e));
  if (process.env.CODEINDEX_DEBUG) console.error(e);
  process.exit(2);
}
}

// ───────────────────────── project & config ─────────────────────────

/** Finds the project root (folder holding codeindex/codeindex.json); for init, falls back to the git root. */
function findRoot(explicit, allowMissing) {
  if (explicit) return path.resolve(explicit);
  let dir = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(dir, DIR, 'codeindex.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (allowMissing) {
    const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
    return git.status === 0 ? path.resolve(git.stdout.trim()) : process.cwd();
  }
  throw new Error(`no ${DIR}/codeindex.json found (run "init" first, or pass --root)`);
}

/** Reads codeindex.json and applies defaults (excludes, parsers, visibility, ctags kinds). */
function loadConfig(root) {
  const cfg = JSON.parse(readText(path.join(root, DIR, 'codeindex.json')));
  cfg.excludes = [...DEFAULT_EXCLUDES, ...(cfg.excludes || [])];
  cfg.systems = cfg.systems || [];
  cfg.units = cfg.units || [];
  cfg.visibility = { includePrivate: false, alwaysNames: [], alwaysAttributes: [], ...(cfg.visibility || {}) };
  // Attributes whose symbols are self-describing by name (tests): no description needed.
  cfg.visibility.autoDescriptions = { Test: 'Test.', TestCase: 'Test case.', UnityTest: 'Test.', Fact: 'Test.', Theory: 'Test.', SetUp: 'Test setup.', TearDown: 'Test teardown.', OneTimeSetUp: 'Test setup.', OneTimeTearDown: 'Test teardown.', ...(cfg.visibility.autoDescriptions || {}) };
  cfg.parsers = { '.cs': 'csharp', ...(cfg.parsers || {}) };
  cfg.tree = { depth: 3, ignore: [], ...(cfg.tree || {}) };
  // Symbol kinds kept from ctags (allowlist). Add e.g. "constant" or "variable" per project if useful.
  cfg.ctagsKinds = cfg.ctagsKinds || ['class', 'function', 'method', 'interface', 'enum', 'struct', 'trait', 'type', 'typedef', 'union', 'protocol', 'delegate', 'constructor', 'implementation', 'object', 'record', 'macro', 'subroutine', 'procedure', 'filter'];
  for (const u of cfg.units) if (!/^[a-z0-9][a-z0-9_-]*$/.test(u.id)) throw new Error(`unit id "${u.id}" must be lowercase letters, digits, - or _`);
  for (const s of cfg.systems) if (!/^[a-z0-9][a-z0-9_-]*$/.test(s.id)) throw new Error(`system id "${s.id}" must be lowercase letters, digits, - or _`);
  return cfg;
}

// ───────────────────────── analysis ─────────────────────────

/** Collects files and symbols for every unit. Returns { units: [{cfg, files:[{rel, abs, desc, symbols}]}], warnings }. */
function analyze(root, cfg) {
  const warnings = [];
  let ctagsOk = null;
  const units = [];
  const claimed = new Map();

  for (const unitCfg of cfg.units) {
    const rels = new Set();
    for (const pattern of unitCfg.paths || []) {
      for (const p of fs.globSync(pattern, { cwd: root })) {
        const rel = p.split(path.sep).join('/');
        if (!fs.statSync(path.join(root, rel)).isFile()) continue;
        if (cfg.excludes.some((g) => path.matchesGlob(rel, g))) continue;
        if ((unitCfg.exclude || []).some((g) => path.matchesGlob(rel, g))) continue;
        rels.add(rel);
      }
    }
    const files = [...rels].sort().map((rel) => ({ rel, abs: path.join(root, rel), symbols: [], headerDoc: '' }));
    for (const f of files) {
      if (claimed.has(f.rel)) warnings.push(`${f.rel} matches units "${claimed.get(f.rel)}" and "${unitCfg.id}"`);
      claimed.set(f.rel, unitCfg.id);
    }
    units.push({ cfg: unitCfg, files });
  }

  const ctagsFiles = [];
  for (const unit of units) {
    for (const f of unit.files) {
      const text = readText(f.abs);
      f.lines = text.split(/\r?\n/);
      f.headerDoc = headerComment(f.lines);
      const parser = cfg.parsers[path.extname(f.rel).toLowerCase()] || 'ctags';
      if (parser === 'csharp') f.symbols = parseCSharp(text).map((s) => ({ ...s, doc: leadingDoc(f.lines, s.declLine || s.line) }));
      else if (parser === 'ctags') ctagsFiles.push(f);
      // parser "none": file is listed without symbols
    }
  }

  if (ctagsFiles.length) {
    if (ctagsOk === null) ctagsOk = spawnSync('ctags', ['--version'], { encoding: 'utf8' }).status === 0;
    if (!ctagsOk) warnings.push(`${ctagsFiles.length} file(s) need Universal Ctags for symbols. ${INSTALL.ctags}`);
    else runCtags(ctagsFiles, warnings, new Set(cfg.ctagsKinds));
  }

  for (const unit of units) for (const f of unit.files) f.symbols = filterSymbols(f.symbols, cfg.visibility);
  return { units, warnings };
}

/** Runs Universal Ctags once for all non-C# files and keeps declaration-level symbols only. */
function runCtags(files, warnings, kinds) {
  const byAbs = new Map(files.map((f) => [path.resolve(f.abs), f]));
  const res = spawnSync('ctags', ['--output-format=json', '--sort=no', '--fields=+nKSsaZe', '--extras=-F', '-f', '-', '-L', '-'], { input: files.map((f) => f.abs).join('\n'), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (res.status !== 0) { warnings.push('ctags failed: ' + (res.stderr || '').trim()); return; }
  for (const line of res.stdout.split('\n')) {
    if (!line.trim()) continue;
    let tag; try { tag = JSON.parse(line); } catch { continue; }
    if (tag._type !== 'tag') continue;
    const f = byAbs.get(path.resolve(tag.path));
    if (!f || CTAGS_SKIP_KINDS.has(tag.kind) || /__anon/.test(tag.scope || '')) continue;
    if (['function', 'method', 'getter', 'setter', 'subroutine', 'procedure'].includes(tag.scopeKind)) continue; // locals inside bodies
    if (!kinds.has(tag.kind) || tag.name.includes('.') || /anonymous/i.test(tag.scope || '')) continue;
    const typeref = tag.typeref ? tag.typeref.replace(/^typename:/, '') : '';
    const signature = `${typeref && !TYPE_KINDS.has(tag.kind) ? typeref + ' ' : ''}${TYPE_KINDS.has(tag.kind) ? tag.kind + ' ' : ''}${tag.name}${tag.signature || ''}`;
    f.symbols.push({
      name: tag.name, kind: tag.kind, line: tag.line, signature, access: tag.access || 'public',
      scope: tag.scopeKind === 'namespace' || tag.scopeKind === 'package' ? '' : (tag.scope || ''),
      attrs: [], isType: TYPE_KINDS.has(tag.kind),
      doc: leadingDoc(f.lines, tag.line) || trailingDocstring(f.lines, tag.line),
    });
  }
  for (const f of files) f.symbols.sort((a, b) => a.line - b.line);
}

/** Applies visibility rules: hides private symbols unless documented, whitelisted or attributed. */
function filterSymbols(symbols, vis) {
  const hidden = [];
  const out = [];
  for (const s of symbols) {
    const full = s.scope ? `${s.scope}.${s.name}` : s.name;
    if (hidden.some((h) => s.scope === h || (s.scope || '').startsWith(h + '.'))) { if (s.isType) hidden.push(full); continue; }
    const isPrivate = /^private/.test(s.access || '');
    const keep = !isPrivate || vis.includePrivate || s.doc || vis.alwaysNames.includes(s.name) || (s.attrs || []).some((a) => vis.alwaysAttributes.includes(a.name));
    if (!keep) { if (s.isType) hidden.push(full); continue; }
    const tooltip = (s.attrs || []).find((a) => a.name === 'Tooltip');
    if (!s.doc && tooltip) s.doc = tooltip.args.replace(/^"|"$/g, '');
    const auto = (s.attrs || []).map((a) => vis.autoDescriptions[a.name]).find(Boolean);
    if (!s.doc && auto) s.doc = auto;
    out.push(s);
  }
  return out;
}

// ───────────────────────── doc comments (language-agnostic) ─────────────────────────

const COMMENT_LINE = /^(\/\/\/|\/\/|--|#(?![!\[])(?!\s*(?:region|endregion|if|endif|else|elif|pragma|define|undef|nullable|include|warning|error)\b)|\/\*|\*)/;

/** Doc comment directly above a declaration (any comment syntax), skipping attributes/decorators. */
function leadingDoc(lines, line) {
  let j = line - 2;
  // Skip lines that hold only attributes/decorators ("[Tooltip(...)]", "@decorator(...)", "#[derive(...)]").
  // A line like "[SerializeField] private int _x;" is a declaration, not an attribute line.
  while (j >= 0 && /^\s*(?:(?:#?\[[^\]]*\]\s*)+|@[\w.]+(?:\(.*\))?)\s*(?:\/\/.*)?$/.test(lines[j])) j--;
  const block = [];
  while (j >= 0) {
    const t = lines[j].trim();
    if (!t || !COMMENT_LINE.test(t)) break;
    block.unshift(t);
    j--;
  }
  return cleanDoc(block);
}

/** Python-style docstring right below a declaration. */
function trailingDocstring(lines, line) {
  const next = (lines[line] || '').trim();
  const m = /^[rRuU]?("""|''')(.*)$/.exec(next);
  if (!m) return '';
  const rest = m[2];
  if (rest.includes(m[1])) return cleanText(rest.split(m[1])[0]);
  const body = [rest];
  for (let k = line + 1; k < lines.length && k < line + 30; k++) {
    if (lines[k].includes(m[1])) { body.push(lines[k].split(m[1])[0]); break; }
    body.push(lines[k]);
  }
  return cleanText(body.join(' ').split(/\n\s*\n/)[0]);
}

/** First sentence of the comment block at the top of a file. */
function headerComment(lines) {
  const block = [];
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) { if (block.length) break; continue; }
    if (t.startsWith('#!') && !block.length) continue; // shebang
    if (!COMMENT_LINE.test(t)) break;
    block.push(t);
  }
  return firstSentence(cleanDoc(block));
}

/** Strips comment markers, keeps <summary> content and drops JSDoc tags. */
function cleanDoc(block) {
  if (!block.length) return '';
  let s = block.map((l) => l.replace(/^(\/\/\/|\/\/|--|#|\/\*\*|\/\*|\*\/|\*)\s?/, '').replace(/\*\/\s*$/, '')).join('\n');
  const summary = /<summary>([\s\S]*?)<\/summary>/i.exec(s);
  if (summary) s = summary[1];
  s = s.split(/\n\s*@\w+/)[0]; // JSDoc / Javadoc tags
  return cleanText(s);
}

/** Turns XML doc tags into plain text/backticks and collapses whitespace. */
function cleanText(s) {
  return s
    .replace(/<(?:see|seealso)\s+(?:cref|href|langword)="(?:\w:)?([^"]+)"\s*\/>/g, '`$1`')
    .replace(/<(?:paramref|typeparamref)\s+name="([^"]+)"\s*\/>/g, '`$1`')
    .replace(/<c>([\s\S]*?)<\/c>/g, '`$1`')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** First sentence of a text. */
const firstSentence = (s) => { const m = /^(.+?[.!?])(\s|$)/.exec(s || ''); return m ? m[1] : (s || ''); };

// ───────────────────────── descriptions (data/<unit>.json) ─────────────────────────

/** Stable key for a symbol in the data files: scope › signature (no access modifier). */
const symbolKey = (s) => `${s.scope ? s.scope + ' › ' : ''}${s.signature.replace(/^(?:(?:public|private|protected|internal)\s+)+/, '')}`;
/** Escapes a string for use in a RegExp. */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Merges agent-written descriptions with fresh analysis. Returns the new data object and notes. */
function mergeDescriptions(unit, old) {
  const data = { unit: unit.cfg.id, help: 'Fill the empty strings with one short English sentence. Symbols with a doc comment in code are not listed (the comment is used).', files: {} };
  const notes = [];
  const oldFiles = (old && old.files) || {};
  for (const f of unit.files) {
    const prev = oldFiles[f.rel] || { desc: '', symbols: {} };
    const entry = { desc: prev.desc || '', symbols: {} };
    const prevSymbols = { ...(prev.symbols || {}) };
    for (const s of f.symbols) {
      const key = symbolKey(s);
      let desc = prevSymbols[key];
      if (desc === undefined) { // signature changed? carry over by scope + name
        const prefix = s.scope ? s.scope + ' › ' : '';
        const nameRe = new RegExp(`(^|[\\s.])${escapeRe(s.name)}(?=[<(\\s\\[]|$)`);
        const sameName = Object.keys(prevSymbols).filter((k) => k.startsWith(prefix) && (s.scope || !k.includes(' › ')) && nameRe.test(k.slice(prefix.length)));
        if (sameName.length === 1 && prevSymbols[sameName[0]]) { desc = prevSymbols[sameName[0]]; notes.push(`${f.rel}: kept description of "${s.name}" (signature changed)`); }
      }
      delete prevSymbols[key];
      s.agentDesc = desc || '';
      if (!s.doc) entry.symbols[key] = desc || '';
    }
    entry.desc = entry.desc || '';
    f.agentDesc = entry.desc;
    data.files[f.rel] = entry;
  }
  return { data, notes };
}

/** Description shown for a symbol: code doc comment first, then agent description. */
const symbolDesc = (s) => s.doc || s.agentDesc || '';
/** Description shown for a file: agent text, main type doc, or header comment. */
const fileDesc = (f) => {
  if (f.agentDesc) return f.agentDesc;
  const base = path.basename(f.rel, path.extname(f.rel));
  const main = f.symbols.find((s) => s.isType && !s.scope && s.name.replace(/<.*$/, '') === base && s.doc) || f.symbols.find((s) => s.isType && !s.scope && s.doc);
  return firstSentence(main ? main.doc : f.headerDoc);
};

// ───────────────────────── versions & changelogs ─────────────────────────

/** Next minor version (0.1 → 0.2). */
function bump(v) { const [a, b] = String(v).split('.').map(Number); return `${a || 0}.${(b || 0) + 1}`; }
/** Shallow equality of two string maps. */
const sameMap = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => b[k] === a[k]);

/** One version per day at most: same-day changes accumulate into the latest entry. */
function updateDoc(state, id, sigs, today, firstText, diff, notes) {
  let doc = state.docs[id];
  if (!doc) {
    doc = state.docs[id] = { version: '0.1', base: {}, current: sigs, changelog: [{ version: '0.1', date: today, changes: [firstText()] }] };
    notes.push(`${id}: created (0.1)`);
    return doc;
  }
  if (sameMap(doc.current, sigs)) return doc;
  const last = doc.changelog[0];
  if (last && last.date === today) {
    if (Object.keys(doc.base).length === 0 && doc.changelog.length === 1) last.changes = [firstText()];
    else {
      const changes = diff(doc.base, sigs);
      if (changes.length === 0) { doc.changelog.shift(); doc.version = doc.changelog[0] ? doc.changelog[0].version : '0.1'; }
      else last.changes = changes;
    }
    doc.current = sigs;
    notes.push(`${id}: ${doc.version} (updated today's entry)`);
    return doc;
  }
  const previous = doc.version;
  doc.base = doc.current;
  doc.version = bump(doc.version);
  doc.changelog.unshift({ version: doc.version, date: today, changes: diff(doc.base, sigs) });
  doc.current = sigs;
  notes.push(`${id}: ${previous} → ${doc.version}`);
  return doc;
}

/** Changelog lines for added/removed/changed symbols and files of a unit. */
function diffSymbols(before, after) {
  const parse = (k) => { const [file, scope, name, sig] = k.split(SEP); return { file, scope, name, sig }; };
  const label = (p) => `\`${p.scope ? p.scope + '.' : ''}${p.name}\``;
  const changes = [];
  const added = Object.keys(after).filter((k) => !(k in before)).sort();
  const removed = Object.keys(before).filter((k) => !(k in after)).sort();
  for (const k of added) {
    const p = parse(k);
    if (p.name === '') { changes.push(`+ file \`${p.file}\``); continue; }
    const i = removed.findIndex((r) => { const q = parse(r); return q.file === p.file && q.scope === p.scope && q.name === p.name; });
    if (i >= 0) { changes.push(`~ ${label(p)}: \`${parse(removed[i]).sig}\` → \`${p.sig}\``); removed.splice(i, 1); }
    else changes.push(`+ ${label(p)}: \`${p.sig}\``);
  }
  for (const k of removed) { const p = parse(k); changes.push(p.name === '' ? `- file \`${p.file}\`` : `- ${label(p)}: \`${p.sig}\``); }
  for (const k of Object.keys(after).filter((k) => k in before && before[k] !== after[k]).sort()) {
    const p = parse(k);
    changes.push(p.name === '' ? `~ file \`${p.file}\`: description updated` : `~ ${label(p)}: description updated`);
  }
  return changes;
}

/** Changelog lines for a flat key → description map (INDEX.md). */
function diffEntries(before, after) {
  const changes = [];
  for (const k of Object.keys(after).filter((k) => !(k in before)).sort()) changes.push(`+ \`${k}\``);
  for (const k of Object.keys(before).filter((k) => !(k in after)).sort()) changes.push(`- \`${k}\``);
  for (const k of Object.keys(after).filter((k) => k in before && before[k] !== after[k]).sort()) changes.push(`~ \`${k}\`: description updated`);
  return changes;
}

// ───────────────────────── rendering ─────────────────────────

/** Escapes text for Markdown table cells (keeps `code` spans). */
const esc = (s) => (s || '').split('`').map((part, i) => (i % 2 ? part : part.replace(/</g, '&lt;').replace(/>/g, '&gt;'))).join('`').replace(/\|/g, '\\|');
/** Wraps text in a Markdown code span safe for tables. */
const code = (s) => '`' + (s || '').replace(/\|/g, '\\|') + '`';
/** Relative Markdown link target from one folder to a project file. */
const link = (fromDir, root, rel) => { const r = path.relative(fromDir, path.join(root, rel)).split(path.sep).join('/'); return /\s/.test(r) ? `<${r}>` : r; };

/** Renders the Changelog section of a generated doc. */
function renderChangelog(doc) {
  let out = '## Changelog\n';
  for (const e of doc.changelog) {
    out += `\n### ${e.version} — ${e.date}\n\n`;
    for (const c of e.changes) out += `- ${c}\n`;
  }
  return out;
}

/** Renders units/<id>.md: files, types, members with line and description. */
function renderUnit(root, cfg, unit, doc, notesText) {
  const unitDir = path.join(root, DIR, 'units');
  const system = cfg.systems.find((s) => s.id === unit.cfg.system);
  const symbols = unit.files.reduce((n, f) => n + f.symbols.length, 0);
  const missing = unit.files.reduce((n, f) => n + f.symbols.filter((s) => !symbolDesc(s)).length + (fileDesc(f) ? 0 : 1), 0);
  let out = `${GEN_MARK}\n# Unit: ${unit.cfg.id}${unit.cfg.name ? ' — ' + unit.cfg.name : ''}\n\n`;
  out += `**Version:** ${doc.version} · **System:** ${system ? `[${system.name}](../systems/${system.id}.md)` : '—'} · [MAP](../MAP.md) · [INDEX](../INDEX.md)\n\n`;
  out += `${esc(unit.cfg.description || '_No description in codeindex.json._')}\n\n`;
  out += `| Paths | Files | Symbols | Missing descriptions |\n|---|---|---|---|\n| ${(unit.cfg.paths || []).map(code).join('<br>')} | ${unit.files.length} | ${symbols} | ${missing} |\n\n`;
  out += `## Notes\n\n${NOTES_BEGIN}\n${notesText}\n${NOTES_END}\n\n## Files\n`;
  for (const f of unit.files) {
    out += `\n### [${f.rel}](${link(unitDir, root, f.rel)})\n\n${esc(fileDesc(f) || '—')}\n`;
    const groups = new Map();
    for (const s of f.symbols) {
      const owner = s.isType ? (s.scope ? `${s.scope}.${s.name}` : s.name) : (s.scope || '');
      if (!groups.has(owner)) groups.set(owner, { type: null, members: [] });
      if (s.isType) groups.get(owner).type = s; else groups.get(owner).members.push(s);
    }
    for (const [owner, g] of groups) {
      out += '\n';
      if (g.type) out += `#### ${code(owner)} · ${g.type.kind} · L${g.type.line}\n\n${code(g.type.signature)}${symbolDesc(g.type) ? ' — ' + esc(symbolDesc(g.type)) : ''}\n\n`;
      else if (owner) out += `#### ${code(owner)}\n\n`;
      if (g.members.length) {
        out += '| L | Symbol | Description |\n|---|---|---|\n';
        for (const m of g.members) out += `| ${m.line} | ${code(m.signature)} | ${esc(symbolDesc(m) || '—')} |\n`;
      }
    }
  }
  return out + '\n' + renderChangelog(doc);
}

/** Renders INDEX.md: units and files lookup tables. */
function renderIndex(root, cfg, units, doc) {
  let out = `${GEN_MARK}\n# Index — ${cfg.project || path.basename(root)}\n\n`;
  out += `**Version:** ${doc.version} · Lookup table: find the unit or file, then open its unit doc. Overview: [MAP](MAP.md) · Status: [STATE](STATE.md)\n\n`;
  out += '## Units\n\n| Unit | System | Description | Files | Symbols |\n|---|---|---|---|---|\n';
  for (const u of units) {
    const sys = cfg.systems.find((s) => s.id === u.cfg.system);
    out += `| [${u.cfg.id}](units/${u.cfg.id}.md) | ${sys ? `[${sys.name}](systems/${sys.id}.md)` : '—'} | ${esc(u.cfg.description || '—')} | ${u.files.length} | ${u.files.reduce((n, f) => n + f.symbols.length, 0)} |\n`;
  }
  out += '\n## Files\n\n| File | Unit | Main symbols | Description |\n|---|---|---|---|\n';
  for (const u of units) for (const f of u.files) {
    const tops = f.symbols.filter((s) => s.isType && !s.scope).map((s) => code(s.name));
    out += `| ${code(f.rel)} | [${u.cfg.id}](units/${u.cfg.id}.md) | ${tops.join(', ') || '—'} | ${esc(fileDesc(f) || '—')} |\n`;
  }
  return out + '\n' + renderChangelog(doc);
}

/** Generated systems table for MAP.md. */
function systemsBlock(cfg, units) {
  let out = '| System | Description | Units |\n|---|---|---|\n';
  for (const s of cfg.systems) {
    const us = units.filter((u) => u.cfg.system === s.id).map((u) => `[${u.cfg.id}](units/${u.cfg.id}.md)`);
    out += `| [${s.name}](systems/${s.id}.md) | ${esc(s.description || '—')} | ${us.join(', ') || (s.status ? esc(s.status) : '—')} |\n`;
  }
  return out;
}

/** Generated units table for systems/<id>.md. */
function unitsBlock(system, units) {
  const us = units.filter((u) => u.cfg.system === system.id);
  if (!us.length) return `_No units yet${system.status ? ' — ' + esc(system.status) : ''}._`;
  let out = '| Unit | Description | Files |\n|---|---|---|\n';
  for (const u of us) out += `| [${u.cfg.id}](../units/${u.cfg.id}.md) | ${esc(u.cfg.description || '—')} | ${u.files.map((f) => code(path.basename(f.rel))).join(', ')} |\n`;
  return out;
}

/** Generated folder tree for MAP.md, marking unit roots. */
function treeBlock(root, cfg, units) {
  const marks = new Map();
  for (const u of units) for (const p of u.cfg.paths || []) {
    const parts = p.split('/');
    const deep = parts.findIndex((seg) => seg.includes('**'));
    const segs = deep >= 0 ? deep : parts.length - 1; // folder that holds the unit
    for (const f of u.files) { // resolve single-level wildcards through a real matching file
      if (!path.matchesGlob(f.rel, p)) continue;
      const dir = f.rel.split('/').slice(0, Math.max(segs, 1)).join('/');
      if (!marks.has(dir)) marks.set(dir, new Set());
      marks.get(dir).add(u.cfg.id);
      break;
    }
  }
  const lines = [`${path.basename(root)}/`];
  const walk = (rel, depth, prefix) => {
    if (depth > cfg.tree.depth) return;
    let entries;
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => (rel ? rel + '/' : '') + e.name)
      .filter((r) => !path.basename(r).startsWith('.') && !cfg.excludes.some((g) => g !== '**/codeindex/**' && path.matchesGlob(r + '/x', g)) && !cfg.tree.ignore.some((g) => path.matchesGlob(r, g)))
      .sort();
    dirs.forEach((r, i) => {
      const last = i === dirs.length - 1;
      const mark = marks.has(r) ? `   ← unit: ${[...marks.get(r)].join(', ')}` : '';
      lines.push(`${prefix}${last ? '└── ' : '├── '}${path.basename(r)}/${mark}`);
      if (r !== DIR) walk(r, depth + 1, prefix + (last ? '    ' : '│   ')); // never list the index's own folders
    });
  };
  walk('', 1, '');
  return '```\n' + lines.join('\n') + '\n```';
}

/** Replaces the content between codeindex:begin/end markers of a hand-written doc. */
function replaceBlock(text, name, content) {
  const begin = `<!-- codeindex:begin ${name} -->`, end = `<!-- codeindex:end ${name} -->`;
  const a = text.indexOf(begin), b = text.indexOf(end);
  if (a < 0 || b < a) return null;
  return text.slice(0, a + begin.length) + '\n' + content.trimEnd() + '\n' + text.slice(b);
}

/** Starter content for a new systems/<id>.md. */
function systemTemplate(s, today) {
  return `# System: ${s.name}

**Version:** 0.1 · [MAP](../MAP.md) · [INDEX](../INDEX.md)

${s.description || ''}

## How it works

_TODO: purpose, main flow, entry points, rules. Keep it short; link design docs instead of copying them._

## Units

<!-- codeindex:begin units -->
<!-- codeindex:end units -->

## References

_Design documents, tickets, external docs._

## Changelog

### 0.1 — ${today}

- Created.
`;
}

// ───────────────────────── commands ─────────────────────────

/** Command scan: refreshes data, renders docs and bumps versions; --check only verifies. */
function scan(root, today, check) {
  const cfg = loadConfig(root);
  const { units, warnings } = analyze(root, cfg);
  const dataDir = path.join(root, DIR, 'data');
  const statePath = path.join(dataDir, 'state.json');
  const state = JSON.parse(readText(statePath) || '{"docs":{}}');
  state.docs = state.docs || {};
  const outputs = new Map(); // abs path -> content
  const notes = [];
  const mergeNotes = [];

  for (const unit of units) {
    const dataPath = path.join(dataDir, `${unit.cfg.id}.json`);
    const { data, notes: n } = mergeDescriptions(unit, JSON.parse(readText(dataPath) || 'null'));
    mergeNotes.push(...n);
    outputs.set(dataPath, JSON.stringify(data, null, 2) + '\n');

    const sigs = {};
    for (const f of unit.files) {
      sigs[[f.rel, '', '', ''].join(SEP)] = fileDesc(f);
      for (const s of f.symbols) sigs[[f.rel, s.scope || '', s.name, s.signature].join(SEP)] = symbolDesc(s);
    }
    const docId = `units/${unit.cfg.id}.md`;
    const symbolCount = unit.files.reduce((n, f) => n + f.symbols.length, 0);
    const doc = updateDoc(state, docId, sigs, today, () => `Initial index: ${unit.files.length} files, ${symbolCount} symbols.`, diffSymbols, notes);
    const unitPath = path.join(root, DIR, docId);
    const notesText = extractBetween(readText(unitPath), NOTES_BEGIN, NOTES_END) ?? '_None._';
    outputs.set(unitPath, renderUnit(root, cfg, unit, doc, notesText));
  }

  const indexSigs = {};
  for (const u of units) {
    indexSigs[`unit ${u.cfg.id}`] = u.cfg.description || '';
    for (const f of u.files) indexSigs[f.rel] = fileDesc(f);
  }
  const indexDoc = updateDoc(state, 'INDEX.md', indexSigs, today, () => `Initial index: ${units.length} units, ${units.reduce((n, u) => n + u.files.length, 0)} files.`, diffEntries, notes);
  outputs.set(path.join(root, DIR, 'INDEX.md'), renderIndex(root, cfg, units, indexDoc));

  const mapPath = path.join(root, DIR, 'MAP.md');
  let map = readText(mapPath);
  if (map) {
    for (const [name, content] of [['systems', systemsBlock(cfg, units)], ['tree', treeBlock(root, cfg, units)]]) {
      const next = replaceBlock(map, name, content);
      if (next === null) warnings.push(`MAP.md has no "${name}" block (<!-- codeindex:begin ${name} --> … <!-- codeindex:end ${name} -->)`);
      else map = next;
    }
    outputs.set(mapPath, map);
  } else warnings.push('codeindex/MAP.md is missing (run "init" to create templates)');

  for (const s of cfg.systems) {
    const p = path.join(root, DIR, 'systems', `${s.id}.md`);
    const current = readText(p) || systemTemplate(s, today);
    const next = replaceBlock(current, 'units', unitsBlock(s, units));
    if (next === null) warnings.push(`systems/${s.id}.md has no "units" block`);
    outputs.set(p, next ?? current);
  }

  const liveDocs = new Set([...units.map((u) => `units/${u.cfg.id}.md`), 'INDEX.md']);
  for (const id of Object.keys(state.docs)) if (!liveDocs.has(id)) delete state.docs[id];
  const ordered = { docs: Object.fromEntries(Object.keys(state.docs).sort().map((k) => [k, { ...state.docs[k], base: sortObj(state.docs[k].base), current: sortObj(state.docs[k].current) }])) };
  outputs.set(statePath, JSON.stringify(ordered, null, 2) + '\n');

  // stale generated files (removed units)
  const stale = [];
  for (const sub of ['units', 'data']) {
    const dir = path.join(root, DIR, sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (outputs.has(p) || name === 'state.json') continue;
      if (sub === 'units' && name.endsWith('.md') && (readText(p) || '').startsWith(GEN_MARK)) stale.push(p);
      if (sub === 'data' && name.endsWith('.json')) stale.push(p);
    }
  }

  const changed = [...outputs].filter(([p, c]) => readText(p) !== c).map(([p]) => p);
  const rel = (p) => path.relative(root, p).split(path.sep).join('/');
  for (const w of warnings) console.log('warning: ' + w);

  if (check) {
    if (warnings.some((w) => w.includes('Universal Ctags'))) { console.log('codeindex: cannot verify without Universal Ctags (see warning above).'); return 2; }
    if (!changed.length && !stale.length) { console.log('codeindex: up to date.'); return 0; }
    console.log('codeindex: out of date:');
    for (const p of changed) console.log('  - ' + rel(p));
    for (const p of stale) console.log('  - remove ' + rel(p));
    console.log(`Run: node "${scriptPathFrom(root)}" scan`);
    return 1;
  }

  for (const p of changed) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, outputs.get(p), 'utf8'); }
  for (const p of stale) fs.rmSync(p);
  const fileCount = units.reduce((n, u) => n + u.files.length, 0);
  const symbolCount = units.reduce((n, u) => n + u.files.reduce((m, f) => m + f.symbols.length, 0), 0);
  const missing = units.reduce((n, u) => n + u.files.reduce((m, f) => m + f.symbols.filter((s) => !symbolDesc(s)).length + (fileDesc(f) ? 0 : 1), 0), 0);
  console.log(`codeindex: ${units.length} units · ${fileCount} files · ${symbolCount} symbols · ${missing} missing descriptions · ${changed.length + stale.length} file(s) written`);
  for (const n of [...notes, ...mergeNotes]) console.log('  ' + n);
  if (missing) console.log('  → run "todo" and fill descriptions in codeindex/data/<unit>.json, then scan again');
  return 0;
}

/** Command init: creates codeindex/ (config guess and templates), then scans. */
function init(root, today) {
  const dir = path.join(root, DIR);
  const cfgPath = path.join(dir, 'codeindex.json');
  fs.mkdirSync(path.join(dir, 'systems'), { recursive: true });
  const exists = fs.existsSync(cfgPath);
  const name = exists ? (JSON.parse(readText(cfgPath)).project || path.basename(root)) : path.basename(root);
  if (!exists) {
  const guess = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !['node_modules', 'docs', DIR, 'dist', 'build', 'bin', 'obj'].includes(e.name))
    .map((e) => ({ id: e.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'), name: e.name, system: 'main', description: '', paths: [`${e.name}/**/*`] }));
  const cfg = {
    project: name,
    description: 'TODO: one paragraph about what this project is.',
    systems: [{ id: 'main', name: 'Main', description: 'TODO: split into real systems.' }],
    units: guess,
    excludes: [],
    parsers: { '.cs': 'csharp', '.md': 'none', '.json': 'none', '.txt': 'none' },
    visibility: { includePrivate: false, alwaysNames: [], alwaysAttributes: [] },
    tree: { depth: 3, ignore: [] },
    plan: { overview: PLAN_CANDIDATES.find((p) => fs.existsSync(path.join(root, p))) || null, phases: [] },
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  }
  const templates = {
    'MAP.md': `# Map — ${name}\n\n**Version:** 0.1 · Hand-written overview with generated blocks. Read this first; then [INDEX](INDEX.md) to locate files, [STATE](STATE.md) for current status.\n\n## What this is\n\n_TODO: one paragraph._\n\n## Systems\n\n<!-- codeindex:begin systems -->\n<!-- codeindex:end systems -->\n\n## Structure\n\n<!-- codeindex:begin tree -->\n<!-- codeindex:end tree -->\n\n## Where to look\n\n| Looking for | Go to |\n|---|---|\n| _TODO_ | |\n\n## Conventions\n\n_TODO: rules every agent must follow in this codebase._\n\n## Changelog\n\n### 0.1 — ${today}\n\n- Created.\n`,
    'STATE.md': `# State — ${name}\n\n**Version:** 0.1 · **Updated:** ${today}\n\n## Now\n\n_TODO: current phase and goal (run \"plan\")._\n\n## In progress\n\n_Nothing._\n\n## Next\n\n1. _TODO_\n\n## Open issues\n\n_None._\n\n## Changelog\n\n### 0.1 — ${today}\n\n- Created.\n`,
    'CHANGELOG.md': `# Changelog — ${name}\n\nOne entry per work session, newest first. Each entry: date, agent, summary, plan tasks done or advanced, units touched, commits, notes for the next agent.\n\n## ${today} — setup\n\n- **Summary:** codeindex initialized.\n`,
  };
  for (const [file, content] of Object.entries(templates)) { const p = path.join(dir, file); if (!fs.existsSync(p)) fs.writeFileSync(p, content); }
  console.log(`codeindex: created ${path.relative(process.cwd(), dir) || DIR}/ — review codeindex.json (units, systems), then scan`);
  const status = scan(root, today, false);
  if (!readPlan(root, loadConfig(root))) console.log('\ncodeindex: no plan yet. Before writing code, agree one with the user (phases with "- [ ]" tasks) and set "plan" in codeindex.json — run "plan" for how.');
  return status;
}

/** Command todo: lists files and symbols without description. */
function todo(root, only) {
  const cfg = loadConfig(root);
  const { units } = analyze(root, cfg);
  let total = 0;
  for (const unit of units) {
    if (only && unit.cfg.id !== only) continue;
    const { data } = mergeDescriptions(unit, JSON.parse(readText(path.join(root, DIR, 'data', `${unit.cfg.id}.json`)) || 'null'));
    const rows = [];
    for (const f of unit.files) {
      if (!fileDesc(f)) rows.push(`  ${f.rel}  (file description → files["${f.rel}"].desc)`);
      for (const s of f.symbols) if (!symbolDesc(s)) rows.push(`  ${f.rel}:${s.line}  ${symbolKey(s)}`);
    }
    void data;
    if (!rows.length) continue;
    total += rows.length;
    console.log(`\n[${unit.cfg.id}] codeindex/data/${unit.cfg.id}.json — ${rows.length} missing`);
    console.log(rows.join('\n'));
  }
  console.log(total ? `\n${total} description(s) missing. Prefer a doc comment in code; otherwise fill the empty strings in the data file, then scan.` : 'codeindex: all descriptions present.');
  return 0;
}

/** Command find: searches units, files and symbols by name, signature or description. */
function find(root, query) {
  if (!query) { console.error('usage: find <text>'); return 2; }
  const cfg = loadConfig(root);
  const { units } = analyze(root, cfg);
  const q = query.toLowerCase();
  const hits = [];
  for (const s of cfg.systems) {
    if (`${s.id} ${s.name} ${s.description || ''} ${s.status || ''}`.toLowerCase().includes(q)) hits.push({ score: 3, text: `system ${s.id} → codeindex/systems/${s.id}.md — ${s.description || ''}${s.status ? ` [${s.status}]` : ''}` });
  }
  for (const u of units) {
    mergeDescriptions(u, JSON.parse(readText(path.join(root, DIR, 'data', `${u.cfg.id}.json`)) || 'null'));
    if (`${u.cfg.id} ${u.cfg.name || ''} ${u.cfg.description || ''}`.toLowerCase().includes(q)) hits.push({ score: 3, text: `unit   ${u.cfg.id} → codeindex/units/${u.cfg.id}.md — ${u.cfg.description || ''}` });
    for (const f of u.files) {
      if (`${f.rel} ${fileDesc(f)}`.toLowerCase().includes(q)) hits.push({ score: 2, text: `file   ${f.rel}  [${u.cfg.id}] — ${fileDesc(f)}` });
      for (const s of f.symbols) {
        const hay = `${s.name} ${s.signature} ${symbolDesc(s)}`.toLowerCase();
        if (hay.includes(q)) hits.push({ score: s.name.toLowerCase() === q ? 4 : s.name.toLowerCase().includes(q) ? 3 : 1, text: `symbol ${f.rel}:${s.line}  [${u.cfg.id}]  ${s.scope ? s.scope + ' › ' : ''}${s.signature} — ${symbolDesc(s) || '(no description)'}` });
      }
    }
  }
  hits.sort((a, b) => b.score - a.score);
  if (!hits.length) { console.log(`codeindex: nothing matches "${query}"`); return 1; }
  console.log(hits.slice(0, 40).map((h) => h.text).join('\n'));
  if (hits.length > 40) console.log(`… ${hits.length - 40} more`);
  return 0;
}

/** Command changes: STATE's "In progress" note, commits, changed files by unit and new index entries since the last CHANGELOG commit (or --since); warns when that work was never logged. */
function changes(root, since) {
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  if (git('rev-parse', '--git-dir').status !== 0) { console.error('changes: not a git repository'); return 2; }
  const explicit = Boolean(since);
  if (!since) {
    const last = git('log', '-1', '--format=%h', '--', `${DIR}/CHANGELOG.md`).stdout.trim();
    since = last || git('rev-list', '--max-parents=0', 'HEAD').stdout.trim().split('\n')[0];
  }
  const cfg = loadConfig(root);
  const { units } = analyze(root, cfg);
  const owner = new Map();
  for (const u of units) for (const f of u.files) owner.set(f.rel, u.cfg.id);
  const log = git('log', '--oneline', `${since}..HEAD`).stdout.trim();
  const committed = git('diff', '--name-only', `${since}..HEAD`).stdout.trim().split('\n').filter(Boolean);
  const pending = git('status', '--porcelain', '-uall').stdout.split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  console.log(`Since ${since} (last commit that touched ${DIR}/CHANGELOG.md unless --since was given)\n`);
  console.log(`Plan: ${planLine(root, cfg)}\n`);
  const progress = markdownSection(readText(path.join(root, DIR, 'STATE.md')) || '', 'In progress');
  if (progress !== null) console.log('In progress (STATE.md):\n' + (progress ? progress.split('\n').map((l) => '  ' + l).join('\n') : '  (nothing)') + '\n');
  console.log('Commits:\n' + (log ? log.split('\n').map((l) => '  ' + l).join('\n') : '  (none)'));
  const summarize = (title, files) => {
    const byUnit = new Map();
    for (const f of files) { const u = owner.get(f) || (f.startsWith(DIR + '/') ? '(codeindex)' : '(not in a unit)'); if (!byUnit.has(u)) byUnit.set(u, []); byUnit.get(u).push(f); }
    console.log(`\n${title}:` + (files.length ? '' : ' (none)'));
    for (const [u, fs_] of [...byUnit].sort()) console.log(`  ${u}: ${fs_.length} file(s)\n${fs_.slice(0, 12).map((f) => '    ' + f).join('\n')}${fs_.length > 12 ? `\n    … ${fs_.length - 12} more` : ''}`);
  };
  summarize('Committed changes by unit', committed);
  summarize('Uncommitted changes by unit', pending);
  // Only index changelog lines that did not exist at `since` (versions are per day, so dates alone are too coarse).
  const parseState = (text) => { try { return JSON.parse(text || '{"docs":{}}'); } catch { return { docs: {} }; } };
  const old = git('show', `${since}:${DIR}/data/state.json`);
  const before = parseState(old.status === 0 ? old.stdout : '');
  const now = parseState(readText(path.join(root, DIR, 'data', 'state.json')));
  const entries = [];
  for (const [id, d] of Object.entries(now.docs || {})) {
    const seen = new Set(((before.docs || {})[id]?.changelog || []).flatMap((e) => e.changes));
    const fresh = (d.changelog || []).flatMap((e) => e.changes).filter((c) => !seen.has(c));
    if (fresh.length) entries.push(`  ${id} ${d.version}: ${fresh.slice(0, 6).join(' · ')}${fresh.length > 6 ? ` … (+${fresh.length - 6})` : ''}`);
  }
  console.log('\nIndex changes since then:\n' + (entries.length ? entries.join('\n') : '  (none)'));
  const logged = pending.includes(`${DIR}/CHANGELOG.md`);
  if (!explicit && !logged && (log || pending.length)) {
    console.log(`\nWARNING: this work has no ${DIR}/CHANGELOG.md entry yet. If it is not yours, the previous session ended without closing (out of quota?): read "In progress" above and the files listed, then continue it and log it in your own entry.`);
  }
  return 0;
}

/**
 * Reads the plan named by codeindex.json "plan": { overview, phases }. Each file in "phases" (globs, natural order) is one
 * phase; with no phase files, each heading of the overview that holds checkboxes is one phase. Tasks are Markdown
 * checkboxes outside code fences: "- [ ]" open, "- [x]" done, "- [-]" deferred (does not block the phase).
 * Returns null when no plan file exists.
 */
function readPlan(root, cfg) {
  // No "plan" key at all: fall back to a conventional file name.
  const conf = cfg.plan || { overview: PLAN_CANDIDATES.find((p) => fs.existsSync(path.join(root, p))) || null, phases: [] };
  const overview = conf.overview && fs.existsSync(path.join(root, conf.overview)) ? conf.overview : null;
  const files = [...new Set((conf.phases || []).flatMap((g) => fs.globSync(g, { cwd: root }).map((f) => f.split(path.sep).join('/'))))]
    .filter((f) => fs.statSync(path.join(root, f)).isFile())
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const phases = [];
  const parse = (rel, perHeading) => {
    const lines = (readText(path.join(root, rel)) || '').split('\n');
    let fence = false;
    let current = null;
    let fileTitle = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
      if (fence) continue;
      const h = /^(#{1,6})\s+(.*)$/.exec(l);
      if (h) {
        if (h[1].length === 1 && fileTitle === null) fileTitle = h[2].trim();
        if (perHeading && h[1].length > 1) current = { source: rel, line: i + 1, title: h[2].trim(), tasks: [] };
        continue;
      }
      const t = /^\s*[-*+] \[([ xX-])\]\s+(.*)$/.exec(l);
      if (!t) continue;
      if (!perHeading && !current) current = { source: rel, line: 1, title: '', tasks: [] };
      if (!current) continue;
      if (!phases.includes(current)) phases.push(current);
      const mark = t[1].toLowerCase();
      current.tasks.push({ line: i + 1, state: mark === 'x' ? 'done' : mark === '-' ? 'deferred' : 'open', text: t[2].replace(/\*\*|`/g, '').trim() });
    }
    if (!perHeading) {
      if (!current) phases.push(current = { source: rel, line: 1, title: '', tasks: [] });
      current.title = fileTitle || rel;
    }
  };
  if (files.length) for (const rel of files) parse(rel, false);
  else if (overview) parse(overview, true);
  if (!overview && !files.length) return null;
  return { overview, phases };
}

/** Status of a plan phase: done (no open tasks), current (first with open tasks or none yet), or todo. */
function phaseSummary(plan) {
  const current = plan.phases.find((p) => p.tasks.length === 0 || p.tasks.some((t) => t.state === 'open')) || null;
  const next = current ? current.tasks.find((t) => t.state === 'open') || null : null;
  return { current, next };
}

/** One-line description of where the plan stands (current phase and next task), used by plan and changes. */
function planLine(root, cfg) {
  const plan = readPlan(root, cfg);
  if (!plan) return 'none — agree one with the user before coding (run "plan")';
  const { current, next } = phaseSummary(plan);
  if (!current) return `all ${plan.phases.length} phase(s) done — plan the next phase with the user${plan.overview ? ` (overview: ${plan.overview})` : ''}`;
  const done = current.tasks.filter((t) => t.state !== 'open').length;
  return `${current.title} (${done}/${current.tasks.length})` + (next ? ` · next: ${current.source}:${next.line} ${next.text}` : ' · no tasks yet: write them with the user');
}

/** Command plan: phases with task progress, the current phase and its next open task; exit 1 when there is no plan. */
function planCommand(root) {
  const cfg = loadConfig(root);
  const plan = readPlan(root, cfg);
  if (!plan) {
    const template = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'PLAN.md');
    console.log([
      'codeindex: no plan.',
      'codeindex records work against a plan: phases (or sprints, milestones) with "- [ ]" tasks, each with a done criterion.',
      'Before writing code, ask the user how to make it: build the plan together now, or refine it from their ideas until they say it is ready.',
      'Size it to the request (a small site: one phase, a few tasks; a large game: many phases, one doc per phase). Use planning skills if your environment has them.',
      `Template: ${path.relative(root, template).split(path.sep).join('/')}`,
      `Then set "plan" in ${DIR}/codeindex.json, e.g. { "overview": "PLAN.md", "phases": [] } or { "overview": "docs/plan.md", "phases": ["docs/phases/*.md"] }.`,
    ].join('\n'));
    return 1;
  }
  const { current, next } = phaseSummary(plan);
  console.log(`Plan: ${plan.overview || '(no overview)'} · ${plan.phases.length} phase(s)\n`);
  for (const p of plan.phases) {
    const open = p.tasks.filter((t) => t.state === 'open').length;
    const done = p.tasks.filter((t) => t.state === 'done').length;
    const deferred = p.tasks.length - open - done;
    const mark = p === current ? '▶' : open || !p.tasks.length ? ' ' : '✓';
    console.log(`  ${mark} ${p.title}  ${done}/${p.tasks.length}${deferred ? ` (${deferred} deferred)` : ''}  — ${p.source}${p.line > 1 ? ':' + p.line : ''}`);
  }
  console.log('');
  if (!current) console.log(`All phases done. Next: plan the next phase with the user${plan.overview ? ` (overview: ${plan.overview})` : ''}.`);
  else if (!next) console.log(`Current: ${current.title} — no tasks yet: write them with the user (${current.source}).`);
  else console.log(`Current: ${current.title}\nNext task: ${current.source}:${next.line}  ${next.text}`);
  const deferred = plan.phases.flatMap((p) => p.tasks.filter((t) => t.state === 'deferred').map((t) => `  ${p.source}:${t.line}  ${t.text}`));
  if (deferred.length) console.log('\nDeferred:\n' + deferred.join('\n'));
  return 0;
}

/** Body of the markdown "## <title>" section (trimmed), or null when the section does not exist. */
function markdownSection(text, title) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${title}`.toLowerCase());
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^##?\s/.test(lines[end])) end++;
  const body = lines.slice(start + 1, end).join('\n').trim();
  return /^_(nothing|none)\.?_$/i.test(body) ? '' : body;
}

/** Command install-hook: writes the git pre-commit hook from hooks/pre-commit with this script's path. */
function installHook(root) {
  const git = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: root, encoding: 'utf8' });
  if (git.status !== 0) { console.error('install-hook: not a git repository'); return 2; }
  const hooksDir = path.resolve(root, git.stdout.trim());
  const script = fileURLToPath(import.meta.url);
  const target = scriptPathFrom(root);
  const template = readText(path.join(path.dirname(script), '..', 'hooks', 'pre-commit'));
  if (!template) { console.error('install-hook: hooks/pre-commit template not found next to the script'); return 2; }
  const hookPath = path.join(hooksDir, 'pre-commit');
  const existing = readText(hookPath);
  if (existing && !existing.includes('codeindex')) {
    console.error(`install-hook: ${hookPath} already exists and is not a codeindex hook. Add this line to it by hand:\n  node "${target}" scan --check || exit 1`);
    return 2;
  }
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(hookPath, template.replace(/__CODEINDEX_SCRIPT__/g, target), { mode: 0o755 });
  console.log(`codeindex: pre-commit hook installed → node "${target}" scan --check`);
  return 0;
}

// ───────────────────────── utils ─────────────────────────

/** Path of this script as seen from the project root: relative when inside it, absolute otherwise. */
function scriptPathFrom(root) {
  const script = fileURLToPath(import.meta.url);
  const rel = path.relative(root, script);
  return (rel.startsWith('..') || path.isAbsolute(rel) ? script : rel).split(path.sep).join('/');
}

/** Positional arguments after the command, skipping flags and option values. */
function positional() {
  const out = [];
  for (let i = 1; i < args.length; i++) {
    if (['--root', '--since'].includes(args[i])) { i++; continue; }
    if (!args[i].startsWith('--')) out.push(args[i]);
  }
  return out;
}

/** Reads a UTF-8 file with LF line endings, or null when missing. */
function readText(p) { try { return fs.readFileSync(p, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n'); } catch { return null; } }
/** Copy of an object with sorted keys (stable JSON). */
function sortObj(o) { return Object.fromEntries(Object.keys(o || {}).sort().map((k) => [k, o[k]])); }
/** Text between two markers, or null. */
function extractBetween(text, a, b) {
  if (!text) return null;
  const i = text.indexOf(a), j = text.indexOf(b);
  if (i < 0 || j < i) return null;
  return text.slice(i + a.length, j).replace(/^\n+|\n+$/g, '');
}

main();
