// Lightweight C# declaration scanner (no dependencies).
// Finds types and members (with line numbers and signatures) without a full parser:
// comments and string/char literals are masked, then braces are tracked to know whether
// we are inside a namespace, a type body (declarations) or a member body (skipped).
// Universal Ctags misses generic methods in C# and reports locals as members, hence this.

const MODS = String.raw`(?:(?:public|private|protected|internal|static|sealed|abstract|readonly|partial|new|unsafe|ref|file|required|virtual|override|async|extern|volatile|const)\s+)*`;
const TYPE_RE = new RegExp(String.raw`^(?<mods>${MODS})(?<kw>record\s+struct|record\s+class|record|class|struct|interface|enum)\s+(?<name>[A-Za-z_]\w*)(?<tp>\s*<[^{;]*?>)?(?<rest>[^{;]*)$`, 'sd');
const DELEGATE_RE = new RegExp(String.raw`^(?<mods>${MODS})delegate\s+(?<ret>.+?)\s+(?<name>[A-Za-z_]\w*)(?<tp>\s*<[^(]*?>)?\s*\((?<params>.*)\)`, 'sd');
const NAMESPACE_RE = /^namespace\s+(?<name>[\w.]+)/s;
const EVENT_RE = new RegExp(String.raw`^(?<mods>${MODS})event\s+(?<type>.+?)\s+(?<name>[A-Za-z_][\w.]*)\s*(?:$|=)`, 'sd');
const CONVERSION_RE = new RegExp(String.raw`^(?<mods>${MODS})(?<dir>implicit|explicit)\s+operator\s+(?<type>[^(]+?)\s*\((?<params>.*)\)`, 'sd');
const OPERATOR_RE = new RegExp(String.raw`^(?<mods>${MODS})(?<ret>.+?)\s+operator\s*(?<op>[^\s(]+)\s*\((?<params>.*)\)`, 'sd');
const INDEXER_RE = new RegExp(String.raw`^(?<mods>${MODS})(?<type>.+?)\s+(?<expl>[\w.<>]+\.)?this\s*\[(?<params>.*)\]`, 'sd');
const METHOD_RE = new RegExp(String.raw`^(?<mods>${MODS})(?:(?<ret>[^()=]+?)\s+)?(?<name>~?[A-Za-z_][\w.]*?)(?<tp>\s*<[^()]*?>)?\s*\((?<params>.*?)\)\s*(?<tail>(?::|where|=>).*)?$`, 'sd');
const PROPERTY_RE = new RegExp(String.raw`^(?<mods>${MODS})(?<type>.+?)\s+(?<name>[A-Za-z_][\w.]*)\s*(?<arrow>=>.*)?$`, 'sd');
const FIELD_RE = new RegExp(String.raw`^(?<mods>${MODS})(?<type>.+?)\s+(?<names>[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*$`, 'sd');
const SHOWN_MODS = new Set(['static', 'abstract', 'virtual', 'override', 'const', 'readonly', 'sealed', 'partial']);
const ACCESS = ['public', 'protected', 'internal', 'private'];

/** Masks comments, strings, chars and preprocessor lines with spaces (same length, newlines kept). */
export function maskCSharp(text) {
  const out = text.split('');
  const n = text.length;
  const blank = (a, b) => { for (let k = a; k < b && k < n; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' '; };
  const atLineStart = (i) => { for (let k = i - 1; k >= 0 && text[k] !== '\n'; k--) if (text[k] !== ' ' && text[k] !== '\t') return false; return true; };

  // Returns the index right after the string literal that starts at i (prefix chars included).
  const skipString = (i) => {
    let p = i, interpolated = false, verbatim = false;
    while (text[p] === '$' || text[p] === '@') { if (text[p] === '$') interpolated = true; else verbatim = true; p++; }
    if (text.startsWith('"""', p)) { // raw string literal
      let q = 0; while (text[p + q] === '"') q++;
      const end = text.indexOf('"'.repeat(q), p + q);
      return end < 0 ? n : end + q;
    }
    p++; // opening quote
    while (p < n) {
      const c = text[p];
      if (!verbatim && c === '\\') { p += 2; continue; }
      if (c === '"') {
        if (verbatim && text[p + 1] === '"') { p += 2; continue; }
        return p + 1;
      }
      if (interpolated && c === '{') {
        if (text[p + 1] === '{') { p += 2; continue; }
        let depth = 1; p++;
        while (p < n && depth > 0) {
          if (text[p] === '"' || ((text[p] === '$' || text[p] === '@') && (text[p + 1] === '"' || text[p + 2] === '"'))) { p = skipString(p); continue; }
          if (text[p] === '{') depth++;
          else if (text[p] === '}') depth--;
          p++;
        }
        continue;
      }
      if (c === '\n' && !verbatim) return p;
      p++;
    }
    return n;
  };

  let i = 0;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '/') { let e = text.indexOf('\n', i); if (e < 0) e = n; blank(i, e); i = e; continue; }
    if (c === '/' && d === '*') { let e = text.indexOf('*/', i + 2); e = e < 0 ? n : e + 2; blank(i, e); i = e; continue; }
    if (c === '#' && atLineStart(i)) { let e = text.indexOf('\n', i); if (e < 0) e = n; blank(i, e); i = e; continue; }
    if (c === '"' || ((c === '$' || c === '@') && (d === '"' || ((d === '$' || d === '@') && text[i + 2] === '"')))) {
      const e = skipString(i); blank(i, e); i = e; continue;
    }
    if (c === "'") {
      let e = i + 1;
      while (e < n && e < i + 12 && text[e] !== "'") e += text[e] === '\\' ? 2 : 1;
      blank(i, e + 1); i = e + 1; continue;
    }
    i++;
  }
  return out.join('');
}

/** Collapses whitespace. */
const flat = (s) => (s || '').replace(/\s+/g, ' ').trim();

/** Returns a function mapping a character offset to its 1-based line. */
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (offset) => { // 1-based line
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

/** Modifier list from a modifiers string. */
function splitMods(mods) { return flat(mods).split(' ').filter(Boolean); }

/** Access level from modifiers, with the language default as fallback. */
function accessOf(mods, fallback) {
  const m = splitMods(mods);
  if (m.includes('public')) return 'public';
  if (m.includes('protected') && m.includes('internal')) return 'protected internal';
  if (m.includes('private') && m.includes('protected')) return 'private protected';
  for (const a of ACCESS) if (m.includes(a)) return a;
  return fallback;
}

/** Modifiers worth showing in a signature (static, abstract, …). */
function shownMods(mods) {
  const m = splitMods(mods).filter((x) => SHOWN_MODS.has(x));
  return m.length ? m.join(' ') + ' ' : '';
}

/** Parses attribute names/arguments at the start of a declaration. Returns { attrs, offset }. */
function readAttributes(masked, text, start, end) {
  const attrs = [];
  let p = start;
  for (;;) {
    while (p < end && /\s/.test(masked[p])) p++;
    if (masked[p] !== '[') break;
    let depth = 0, q = p;
    for (; q < end; q++) {
      if (masked[q] === '[') depth++;
      else if (masked[q] === ']' && --depth === 0) break;
    }
    const inner = text.slice(p + 1, q).replace(/^\s*\w+\s*:\s*/, ''); // drop targets like "field:"
    for (const part of splitTopLevel(inner, ',')) {
      const m = /^\s*([\w.]+)\s*(?:\((.*)\))?\s*$/s.exec(part);
      if (m) attrs.push({ name: m[1].split('.').pop().replace(/Attribute$/, ''), args: m[2] ? flat(m[2]) : '' });
    }
    p = q + 1;
  }
  return { attrs, offset: p };
}

/** Splits on a separator outside brackets. */
function splitTopLevel(s, sep) {
  const parts = []; let depth = 0, last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '<' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === '>' || c === ']' || c === '}') depth--;
    else if (c === sep && depth === 0) { parts.push(s.slice(last, i)); last = i + 1; }
  }
  parts.push(s.slice(last));
  return parts;
}

/** Index of the first top-level occurrence of a char outside (), <>, [] (or -1). */
function topLevelIndex(s, predicate) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '[' || c === '<') { if (depth === 0 && predicate(c, i)) return i; depth++; continue; }
    if (c === ')' || c === ']' || c === '>') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && predicate(c, i)) return i;
  }
  return -1;
}

/**
 * Scans C# source text.
 * @returns {Array<{name,kind,line,signature,access,scope,attrs,declLine}>}
 *   declLine = first line of the declaration (attributes included), used to find doc comments.
 */
export function parseCSharp(text) {
  const masked = maskCSharp(text);
  const lineOf = lineIndex(text);
  const symbols = [];
  const stack = [{ kind: 'root', scan: true, path: [] }];
  let stmtStart = 0;

  const push = (sym) => { symbols.push(sym); return sym; };
  const g = (m, name) => (m.groups[name] === undefined ? '' : m.groups[name]);
  // Original-text slice for a regex group (same offsets as the masked text).
  const orig = (m, name, base) => (m.indices.groups[name] ? flat(text.slice(base + m.indices.groups[name][0], base + m.indices.groups[name][1])) : '');
  const lineAt = (m, name, base) => lineOf(base + m.indices.groups[name][0]);

  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch !== '{' && ch !== '}' && ch !== ';') continue;
    const ctx = stack[stack.length - 1];

    if (ch === '}') {
      if (ctx.kind === 'enum') parseEnumBody(ctx, i);
      if (ctx.property) ctx.property.signature += ' ' + accessorSummary(masked.slice(ctx.bodyStart, i));
      if (stack.length > 1) stack.pop();
      stmtStart = i + 1;
      continue;
    }
    if (!ctx.scan) {
      if (ch === '{') stack.push({ kind: 'block', scan: false });
      stmtStart = i + 1;
      continue;
    }

    const { attrs, offset } = readAttributes(masked, text, stmtStart, i);
    const declStart = offset;
    const decl = masked.slice(declStart, i);
    const trimmedStart = declStart + (decl.length - decl.trimStart().length);
    const declLine = lineOf(Math.min(...[stmtStart + (masked.slice(stmtStart, i).length - masked.slice(stmtStart, i).trimStart().length)]));
    const body = decl.trimStart();
    const base = trimmedStart;
    let next = { kind: 'block', scan: false };

    if (body.trim().length === 0 || /^using\b/.test(body)) {
      // nothing to declare
    } else if (NAMESPACE_RE.test(body)) {
      if (ch === '{') next = { kind: 'namespace', scan: true, path: ctx.path };
    } else {
      const m = TYPE_RE.exec(body);
      if (m) {
        const kw = flat(m.groups.kw);
        const name = g(m, 'name') + flat(g(m, 'tp'));
        const scope = ctx.path.join('.');
        let rest = orig(m, 'rest', base);
        if (rest.startsWith('(')) { const close = topLevelIndex(rest, (c, k) => c === ')' && k > 0); rest = close >= 0 ? rest.slice(close + 1).trim() : rest; }
        const bases = rest.startsWith(':') ? flat(rest.slice(1).split(/\swhere\s/)[0]) : '';
        const fallback = ctx.kind === 'type' ? (ctx.typeKind === 'interface' ? 'public' : 'private') : 'internal';
        push({
          name, kind: kw, line: lineAt(m, 'name', base), declLine, scope, attrs,
          access: accessOf(g(m, 'mods'), fallback),
          signature: `${shownMods(g(m, 'mods'))}${kw} ${name}${bases ? ' : ' + bases : ''}`,
          isType: true,
        });
        if (ch === '{') next = { kind: kw === 'enum' ? 'enum' : 'type', scan: kw !== 'enum', typeKind: kw, typeName: g(m, 'name'), path: [...ctx.path, name], bodyStart: i + 1 };
      } else if (DELEGATE_RE.test(body)) {
        const d = DELEGATE_RE.exec(body);
        const name = g(d, 'name') + flat(g(d, 'tp'));
        push({
          name, kind: 'delegate', line: lineAt(d, 'name', base), declLine, scope: ctx.path.join('.'), attrs,
          access: accessOf(g(d, 'mods'), ctx.kind === 'type' ? 'private' : 'internal'),
          signature: `delegate ${orig(d, 'ret', base)} ${name}(${orig(d, 'params', base)})`, isType: true,
        });
      } else if (ctx.kind === 'type') {
        const member = classifyMember(body, base, ch, ctx);
        if (member) {
          member.declLine = declLine; member.attrs = attrs; member.scope = ctx.path.join('.');
          push(member);
          if (ch === '{' && member.kind === 'property' && !member.expression) next = { kind: 'member', scan: false, property: member, bodyStart: i + 1 };
        }
      }
    }
    if (ch === '{') stack.push(next);
    stmtStart = i + 1;
  }
  return symbols;

  function classifyMember(body, base, terminator, ctx) {
    const fallback = ctx.typeKind === 'interface' ? 'public' : 'private';
    const inInterface = ctx.typeKind === 'interface';
    const vis = (mods) => accessOf(mods, fallback);
    const prefix = (mods) => { const a = vis(mods); return (inInterface || a === 'public' ? '' : a + ' ') + shownMods(mods); };
    let m;

    if ((m = EVENT_RE.exec(body))) {
      return { name: g(m, 'name'), kind: 'event', line: lineAt(m, 'name', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}event ${orig(m, 'type', base)} ${g(m, 'name')}` };
    }
    if ((m = CONVERSION_RE.exec(body))) {
      const name = `${g(m, 'dir')} operator ${flat(g(m, 'type'))}`;
      return { name, kind: 'operator', line: lineAt(m, 'dir', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}${name}(${orig(m, 'params', base)})` };
    }
    if ((m = OPERATOR_RE.exec(body)) && !/[=(]/.test(g(m, 'ret'))) {
      return { name: `operator ${g(m, 'op')}`, kind: 'operator', line: lineAt(m, 'op', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}${orig(m, 'ret', base)} operator ${g(m, 'op')}(${orig(m, 'params', base)})` };
    }
    if ((m = INDEXER_RE.exec(body)) && !/[=(]/.test(g(m, 'type'))) {
      return { name: 'this[]', kind: 'indexer', line: lineAt(m, 'type', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}${orig(m, 'type', base)} this[${orig(m, 'params', base)}]` };
    }

    const paren = topLevelIndex(body, (c) => c === '(');
    const assign = topLevelIndex(body, (c, k) => c === '=' && body[k + 1] !== '>' && body[k - 1] !== '=' && body[k + 1] !== '=');
    const arrow = body.indexOf('=>');
    const firstStop = Math.min(...[assign, arrow].filter((x) => x >= 0).concat([Infinity]));

    if (paren >= 0 && paren < firstStop) {
      m = METHOD_RE.exec(body);
      if (!m) return null;
      const name = g(m, 'name');
      if (name.startsWith('~')) return null;
      const ret = g(m, 'ret');
      if (!ret) {
        if (name !== ctx.typeName) return null;
        return { name: '.ctor', kind: 'constructor', line: lineAt(m, 'name', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}${name}(${orig(m, 'params', base)})` };
      }
      if (/\b(return|new|throw|await|if|while|for|foreach|switch|using|lock)\b/.test(ret)) return null;
      const tp = flat(g(m, 'tp'));
      return { name: name + tp, kind: 'method', line: lineAt(m, 'name', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}${orig(m, 'ret', base)} ${name}${tp}(${orig(m, 'params', base)})` };
    }

    if (arrow >= 0 && (assign < 0 || arrow < assign)) { // expression-bodied property
      m = PROPERTY_RE.exec(body.slice(0, arrow));
      if (!m) return null;
      return { name: g(m, 'name'), kind: 'property', expression: true, line: lineAt(m, 'name', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}${orig(m, 'type', base)} ${g(m, 'name')} { get; }` };
    }

    if (terminator === '{' && assign < 0) { // property with accessors
      m = PROPERTY_RE.exec(body);
      if (!m) return null;
      return { name: g(m, 'name'), kind: 'property', line: lineAt(m, 'name', base), access: vis(g(m, 'mods')), signature: `${prefix(g(m, 'mods'))}${orig(m, 'type', base)} ${g(m, 'name')}` };
    }

    // field (possibly with initializer)
    const head = assign >= 0 ? body.slice(0, assign) : body;
    m = FIELD_RE.exec(head);
    if (!m) return null;
    const mods = g(m, 'mods');
    const name = g(m, 'names').split(',')[0].trim();
    const isConst = splitMods(mods).includes('const');
    const value = isConst && assign >= 0 ? ' = ' + flat(text.slice(base + assign + 1, base + body.length)) : '';
    return { name, kind: isConst ? 'const' : 'field', line: lineAt(m, 'names', base), access: vis(mods), signature: `${prefix(mods)}${orig(m, 'type', base)} ${name}${value}` };
  }

  function parseEnumBody(ctx, end) {
    const bodyMasked = masked.slice(ctx.bodyStart, end);
    let offset = 0;
    for (const part of splitTopLevel(bodyMasked, ',')) {
      const m = /^\s*(?:\[[^\]]*\]\s*)*([A-Za-z_]\w*)/.exec(part);
      if (m) {
        const at = ctx.bodyStart + offset + part.indexOf(m[1], m[0].length - m[1].length);
        const valueMatch = /=\s*(.+)$/s.exec(part);
        symbols.push({ name: m[1], kind: 'enum member', line: lineOf(at), declLine: lineOf(at), scope: ctx.path.join('.'), attrs: [], access: 'public', signature: m[1] + (valueMatch ? ' = ' + flat(text.slice(ctx.bodyStart + offset + valueMatch.index + valueMatch[0].indexOf(valueMatch[1]), ctx.bodyStart + offset + part.length)) : '') });
      }
      offset += part.length + 1;
    }
  }
}

/** Accessor list of a property body, e.g. { get; private set; }. */
function accessorSummary(bodyMasked) {
  const parts = [];
  const re = /(?:^|[\s;}])((?:(?:private|protected|internal)\s+)*)(get|set|init)\s*(?=[;{=])/g;
  let m;
  while ((m = re.exec(bodyMasked))) parts.push(`${flat(m[1]) ? flat(m[1]) + ' ' : ''}${m[2]};`);
  return parts.length ? `{ ${parts.join(' ')} }` : '';
}
