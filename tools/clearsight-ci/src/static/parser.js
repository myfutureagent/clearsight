'use strict';
// A forgiving tag parser for HTML, JSX/TSX and Vue templates. It isn't a full parser:
// it finds intrinsic elements, their attributes (with JSX {expressions} and Vue bindings),
// text children and source positions, which is what the accessibility rules need.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function lineCol(src, idx, lineStarts) {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; }
  return { line: lo + 1, column: idx - lineStarts[lo] + 1 };
}

// Blank out regions that can contain "<" without being markup, keeping offsets intact.
function mask(src, kind) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  let out = src.replace(/<!--[\s\S]*?-->/g, blank);
  out = out.replace(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (m, a, _t, body, b) => a + blank(body) + b);
  if (kind === 'jsx') {
    // strings & comments outside JSX are blanked so `a < b` or "<div>" literals aren't parsed as tags
    out = out.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:])\/\/[^\n]*/g, (m, p) => p + blank(m.slice(p.length)));
    out = out.replace(/`(?:\\[\s\S]|[^`\\])*`/g, blank);
  }
  if (kind === 'vue') {
    const t = out.match(/<template\b[^>]*>[\s\S]*<\/template>/i);
    if (t) out = blank(out.slice(0, t.index)) + t[0] + blank(out.slice(t.index + t[0].length));
  }
  return out;
}

function readAttrs(s, i, kind) {
  // returns { attrs, end, selfClosing }
  const attrs = [];
  const n = s.length;
  while (i < n) {
    while (i < n && /\s/.test(s[i])) i++;
    if (s[i] === '>') return { attrs, end: i + 1, selfClosing: false };
    if (s[i] === '/' && s[i + 1] === '>') return { attrs, end: i + 2, selfClosing: true };
    if (s[i] === '{') { // JSX spread {...props}
      const j = matchBrace(s, i);
      attrs.push({ name: '{...}', value: s.slice(i, j), dynamic: true, spread: true });
      i = j; continue;
    }
    const m = /^[^\s=>\/"'{}]+/.exec(s.slice(i, i + 200));
    if (!m) { i++; continue; }
    const name = m[0]; i += name.length;
    while (i < n && /\s/.test(s[i])) i++;
    if (s[i] !== '=') { attrs.push({ name, value: true, dynamic: false }); continue; }
    i++;
    while (i < n && /\s/.test(s[i])) i++;
    let value, dynamic = false;
    if (s[i] === '"' || s[i] === "'") { const q = s[i]; const j = s.indexOf(q, i + 1); value = s.slice(i + 1, j < 0 ? n : j); i = j < 0 ? n : j + 1; }
    else if (s[i] === '{') { const j = matchBrace(s, i); value = s.slice(i + 1, j - 1).trim(); dynamic = true; i = j; }
    else { const mm = /^[^\s>]+/.exec(s.slice(i)); value = mm ? mm[0] : ''; i += value.length; }
    // Vue: :alt / v-bind:alt / @click / v-on:click are dynamic bindings
    if (kind === 'vue' && /^(:|v-bind:|@|v-on:|v-)/.test(name)) dynamic = true;
    // JSX string literal expressions: alt={"x"} → static string
    if (dynamic && /^(['"]).*\1$/.test(value)) { value = value.slice(1, -1); dynamic = false; }
    else if (dynamic && /^-?\d+(\.\d+)?$/.test(value)) dynamic = false; // tabIndex={2}
    else if (dynamic && /^(true|false)$/.test(value)) dynamic = false;
    attrs.push({ name, value, dynamic });
  }
  return { attrs, end: n, selfClosing: false };
}

function matchBrace(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '"' || c === "'" || c === '`') { const k = s.indexOf(c, j + 1); if (k < 0) return s.length; j = k; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return j + 1; }
  }
  return s.length;
}

function parse(src, kind) {
  kind = kind || 'html';
  const s = mask(src, kind);
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  const root = { tag: '#root', children: [], attrs: [], parent: null };
  const all = [];
  let cur = root, i = 0, textStart = 0;
  const pushText = (from, to) => {
    if (to <= from) return;
    const raw = s.slice(from, to);
    if (!raw.trim()) return;
    const dynamic = kind === 'jsx' ? /\{[\s\S]*\}/.test(raw) : kind === 'vue' ? /\{\{[\s\S]*\}\}/.test(raw) : false;
    let text = raw;
    if (kind === 'jsx') text = text.replace(/\{\s*['"`]([^'"`]*)['"`]\s*\}/g, '$1').replace(/\{[\s\S]*?\}/g, ' ');
    if (kind === 'vue') text = text.replace(/\{\{[\s\S]*?\}\}/g, ' ');
    cur.children.push({ tag: '#text', text: text.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(), dynamic, parent: cur });
  };
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    // JSX expressions in text: skip balanced braces so `<` inside {a < b} is ignored
    if (kind === 'jsx') {
      const br = s.indexOf('{', i);
      if (br >= 0 && br < lt) {
        const end = matchBrace(s, br);
        // nested JSX inside expressions ({cond && <img .../>}) — parse the inside too by not skipping if it contains '<' followed by a letter
        if (!/<[A-Za-z]/.test(s.slice(br, end))) {
          pushText(i, br);
          const inner = s.slice(br + 1, end - 1).trim();
          // {'literal'} is static text; comments {/* */} are nothing; anything else is dynamic content
          const lit = /^(['"`])([^'"`]*)\1$/.exec(inner);
          if (lit) cur.children.push({ tag: '#text', text: lit[2], dynamic: false, parent: cur });
          else if (inner && !/^\s*$/.test(inner)) cur.children.push({ tag: '#text', text: '', dynamic: true, parent: cur });
          i = end; textStart = end; continue;
        }
        // mark parent as having dynamic content
        pushText(i, br);
        cur.children.push({ tag: '#text', text: '', dynamic: true, parent: cur });
        i = br + 1; continue;
      }
    }
    const close = /^<\/\s*([A-Za-z][\w.:-]*)?\s*>/.exec(s.slice(lt, lt + 120));
    if (close) {
      pushText(i, lt);
      const name = (close[1] || '').toLowerCase();
      // pop to matching tag (forgiving)
      let n = cur; while (n && n !== root && n.tag !== name && n.rawTag !== close[1]) n = n.parent;
      if (n && n !== root) { n.endOffset = lt + close[0].length; cur = n.parent; }
      i = lt + close[0].length; continue;
    }
    const open = /^<([A-Za-z][\w.:-]*)/.exec(s.slice(lt, lt + 120));
    if (!open) {
      if (s[lt + 1] === '>') { i = lt + 2; continue; } // JSX fragment <>
      i = lt + 1; continue;
    }
    pushText(i, lt);
    const rawTag = open[1];
    const r = readAttrs(s, lt + open[0].length, kind);
    const node = {
      tag: /^[A-Z]/.test(rawTag) || rawTag.includes('.') ? rawTag : rawTag.toLowerCase(), rawTag,
      component: /^[A-Z]/.test(rawTag) || rawTag.includes('.') || rawTag.includes('-'),
      attrs: r.attrs, children: [], parent: cur, offset: lt, ...lineCol(src, lt, lineStarts),
      source: src.slice(lt, Math.min(r.end, lt + 300)).split('\n')[0]
    };
    cur.children.push(node); all.push(node);
    if (!r.selfClosing && !VOID.has(node.tag)) cur = node;
    i = r.end;
  }
  pushText(i, s.length);
  return { root, elements: all, kind };
}

// ---- helpers used by rules
function attr(el, ...names) {
  for (const n of names) {
    const a = el.attrs.find((x) => x.name === n || x.name.toLowerCase() === n.toLowerCase());
    if (a) return a;
  }
  return null;
}
function hasAttr(el, ...names) { return !!attr(el, ...names); }
function hasSpread(el) { return el.attrs.some((a) => a.spread || a.name === 'v-bind'); }
function textOf(el) {
  let t = '', dyn = false, other = false;
  const comps = [];
  (function walk(n) {
    for (const c of n.children) {
      if (c.tag === '#text') { t += ' ' + c.text; if (c.dynamic) { dyn = true; other = true; } }
      else if (c.component) { dyn = true; comps.push(c.rawTag || c.tag); }
      else if (c.tag === 'img') { const a = attr(c, 'alt', ':alt', 'v-bind:alt'); if (a) { if (a.dynamic) { dyn = true; other = true; } else t += ' ' + a.value; } }
      else if (c.tag === 'svg') { const a = attr(c, 'aria-label'); const ti = c.children.find((x) => x.tag === 'title'); if (a) t += ' ' + a.value; else if (ti) walk(ti); }
      else {
        const al = attr(c, 'aria-label', ':aria-label');
        if (al) { if (al.dynamic) { dyn = true; other = true; } else t += ' ' + al.value; }
        else if (!hasAttr(c, 'aria-hidden') || attr(c, 'aria-hidden').value === 'false') walk(c);
      }
    }
  })(el);
  const text = t.replace(/\s+/g, ' ').trim();
  // Only icon-like components (XIcon, HeartSvg, …) and nothing else: they almost never render text.
  const iconOnly = !text && !other && comps.length > 0 && comps.every((n) => /(icon|svg|glyph)$/i.test(String(n)));
  return { text, dynamic: dyn, iconOnly, components: comps };
}
function ancestors(el) { const out = []; let p = el.parent; while (p && p.tag !== '#root') { out.push(p); p = p.parent; } return out; }

module.exports = { parse, attr, hasAttr, hasSpread, textOf, ancestors, VOID };
