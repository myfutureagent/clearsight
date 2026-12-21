'use strict';
const { attr, hasAttr, hasSpread, textOf, ancestors } = require('./parser');
const color = require('../color');

const NON_INTERACTIVE = new Set(['div', 'span', 'li', 'p', 'img', 'section', 'article', 'td', 'tr', 'ul', 'ol', 'label', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'footer', 'main', 'nav', 'aside', 'figure', 'i', 'b', 'strong', 'em', 'svg', 'path']);
const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'slider', 'spinbutton', 'textbox', 'combobox', 'searchbox', 'treeitem']);
const VAGUE = /^(click here|here|read more|more|learn more|link|this link|go|details|more info|continue|tap here|press here|see more|info)[.!…]*$/i;
const CLICK = ['onClick', 'onclick', '@click', 'v-on:click', '(click)'];
const KEY = ['onKeyDown', 'onKeyUp', 'onKeyPress', 'onkeydown', 'onkeyup', 'onkeypress', '@keydown', '@keyup', '@keypress', 'v-on:keydown', 'v-on:keyup', '(keydown)', '(keyup)'];
const help = (sc) => {
  const slugs = { '1.1.1': 'non-text-content', '1.3.1': 'info-and-relationships', '1.4.2': 'audio-control', '1.4.3': 'contrast-minimum', '1.4.6': 'contrast-enhanced', '2.1.1': 'keyboard', '2.4.3': 'focus-order', '2.4.4': 'link-purpose-in-context', '2.4.6': 'headings-and-labels', '3.1.1': 'language-of-page', '3.3.2': 'labels-or-instructions', '4.1.2': 'name-role-value', '2.4.2': 'page-titled', '3.2.2': 'on-input' };
  return 'https://www.w3.org/WAI/WCAG22/Understanding/' + (slugs[sc] || '') + '.html';
};

const CHANGE = ['onchange', 'onChange', 'oninput', 'onInput', '@change', 'v-on:change', '@input', 'v-on:input', '(change)', '(input)', '(ngModelChange)'];
const NAVIGATES = /(^|[^.\w])(window\.|document\.|top\.|self\.)?location(\.href)?\s*=(?!=)|location\.(assign|replace)\s*\(|window\.open\s*\(|\.submit\s*\(\s*\)|\.requestSubmit\s*\(/;
function descendants(el) { const out = []; (function walk(n) { (n.children || []).forEach((c) => { if (c.tag && c.tag !== '#text') { out.push(c); walk(c); } }); })(el); return out; }
function isGoButton(e) {
  if (e.tag === 'button') return ((attr(e, 'type') || {}).value || 'submit') !== 'reset';
  return e.tag === 'input' && /^(submit|button|image)$/i.test(String((attr(e, 'type') || {}).value || ''));
}

function val(el, ...names) { const a = attr(el, ...names); return a ? (a.dynamic ? { dynamic: true } : { value: a.value === true ? '' : String(a.value) }) : null; }
function isImgLike(el) { return el.tag === 'img' || el.rawTag === 'Image' || el.rawTag === 'NextImage'; }

const RULES = [
  {
    id: 'img-alt', wcag: '1.1.1', level: 'A', severity: 'error',
    title: 'Images must have alternative text',
    check(ctx) {
      return ctx.elements.filter(isImgLike).filter((el) => !hasSpread(el) && !hasAttr(el, 'alt', ':alt', 'v-bind:alt', 'aria-label', 'aria-labelledby') && !['presentation', 'none'].includes((val(el, 'role') || {}).value))
        .map((el) => ({ el, message: '<' + el.rawTag + '> has no alt attribute. Describe the image, or use alt="" if it is decorative.' }));
    }
  },
  {
    id: 'img-alt-quality', wcag: '1.1.1', level: 'A', severity: 'warning',
    title: 'Alt text should describe the image',
    check(ctx) {
      const out = [];
      ctx.elements.filter(isImgLike).forEach((el) => {
        const a = val(el, 'alt'); if (!a || a.dynamic || !a.value) return;
        const p = [];
        if (/^(an? )?(image|picture|photo|photograph|graphic|icon) (of|showing)\b/i.test(a.value)) p.push('don’t start with “image of”');
        if (/\.(png|jpe?g|gif|svg|webp|avif)$/i.test(a.value) || /^(img|dsc|image|screenshot)[-_ ]?\d+/i.test(a.value)) p.push('looks like a file name');
        if (/^(image|picture|photo|graphic|logo|icon|banner|spacer)$/i.test(a.value)) p.push('too generic');
        if (a.value.length > 150) p.push('longer than 150 characters');
        if (p.length) out.push({ el, message: 'Alt text “' + a.value.slice(0, 60) + '”: ' + p.join('; ') + '.' });
      });
      return out;
    }
  },
  {
    id: 'click-events-have-key-events', wcag: '2.1.1', level: 'A', severity: 'error',
    title: 'Click handlers on non-interactive elements need a role and keyboard support',
    check(ctx) {
      return ctx.elements.filter((el) => NON_INTERACTIVE.has(el.tag) && hasAttr(el, ...CLICK)).filter((el) => {
        const role = (val(el, 'role') || {}).value;
        const hasKey = hasAttr(el, ...KEY);
        const ti = val(el, 'tabIndex', 'tabindex', ':tabindex');
        return !(role && INTERACTIVE_ROLES.has(role) && hasKey && ti);
      }).map((el) => {
        const role = (val(el, 'role') || {}).value;
        const missing = [];
        if (!role || !INTERACTIVE_ROLES.has(role)) missing.push('a role (or use <button>)');
        if (!hasAttr(el, ...KEY)) missing.push('a keyboard handler');
        if (!val(el, 'tabIndex', 'tabindex', ':tabindex')) missing.push('tabIndex={0}');
        return { el, message: '<' + el.tag + '> has a click handler but is missing ' + missing.join(', ') + '. Keyboard and screen-reader users can’t use it.' };
      });
    }
  },
  {
    id: 'tabindex-positive', wcag: '2.4.3', level: 'A', severity: 'warning',
    title: 'Avoid positive tabindex',
    check(ctx) {
      return ctx.elements.map((el) => ({ el, v: val(el, 'tabIndex', 'tabindex') })).filter((x) => x.v && !x.v.dynamic && parseInt(x.v.value, 10) > 0)
        .map(({ el, v }) => ({ el, message: 'tabindex="' + v.value + '" pulls this element out of the natural tab order.' }));
    }
  },
  {
    id: 'label', wcag: '4.1.2', level: 'A', severity: 'error',
    title: 'Form fields need a label',
    check(ctx) {
      const forIds = new Set(ctx.elements.filter((e) => e.tag === 'label').map((e) => (val(e, 'for', 'htmlFor') || {}).value).filter(Boolean));
      return ctx.elements.filter((el) => ['input', 'select', 'textarea'].includes(el.tag)).filter((el) => {
        const type = ((val(el, 'type') || {}).value || 'text').toLowerCase();
        if (['hidden', 'submit', 'reset', 'button', 'image'].includes(type)) return false;
        if (hasSpread(el) || hasAttr(el, 'aria-label', 'aria-labelledby', ':aria-label', 'title')) return false;
        const id = (val(el, 'id') || {}).value;
        if (id && forIds.has(id)) return false;
        if (ancestors(el).some((a) => a.tag === 'label')) return false;
        if (val(el, 'id') && val(el, 'id').dynamic) return false;
        return true;
      }).map((el) => {
        const ph = val(el, 'placeholder');
        return { el, message: ph && !ph.dynamic ? 'Field only has placeholder text (“' + ph.value + '”) — add a <label> or aria-label.' : '<' + el.tag + '> has no label.' };
      });
    }
  },
  {
    id: 'control-has-name', wcag: '4.1.2', level: 'A', severity: 'error',
    title: 'Buttons and links need an accessible name',
    check(ctx) {
      return ctx.elements.filter((el) => el.tag === 'button' || (el.tag === 'a' && hasAttr(el, 'href', ':href', 'to'))).filter((el) => {
        if (hasSpread(el) || hasAttr(el, 'aria-label', 'aria-labelledby', ':aria-label', 'title', 'v-html', 'dangerouslySetInnerHTML', 'v-text')) return false;
        const t = textOf(el); return (!t.text && !t.dynamic) || t.iconOnly;
      }).map((el) => {
        const t = textOf(el);
        return { el, message: t.iconOnly
          ? '<' + el.tag + '> only contains <' + t.components.join(' />, <') + ' /> — icon components render no text, so add aria-label.'
          : '<' + el.tag + '> has no text or aria-label — screen readers will announce just “' + (el.tag === 'a' ? 'link' : 'button') + '”.' };
      });
    }
  },
  {
    id: 'link-text-vague', wcag: '2.4.4', level: 'A', severity: 'warning',
    title: 'Link text should describe the destination',
    check(ctx) {
      return ctx.elements.filter((el) => el.tag === 'a' && !hasAttr(el, 'aria-label', 'aria-labelledby')).map((el) => ({ el, t: textOf(el) }))
        .filter((x) => !x.t.dynamic && VAGUE.test(x.t.text)).map(({ el, t }) => ({ el, message: '“' + t.text + '” doesn’t say where the link goes.' }));
    }
  },
  {
    id: 'change-of-context-on-input', wcag: '3.2.2', level: 'A', severity: 'error',
    title: 'Changing a field must not navigate or submit by itself',
    check(ctx) {
      return ctx.elements.filter((el) => ['select', 'input', 'textarea'].includes(el.tag)).filter((el) => {
        const type = String(((val(el, 'type') || {}).value) || '').toLowerCase();
        if (/^(hidden|submit|reset|button|image)$/.test(type)) return false;
        const h = el.attrs.filter((a) => CHANGE.includes(a.name)).map((a) => String(a.value)).join(' ');
        if (!h || !NAVIGATES.test(h)) return false;
        // A Go/submit button in the same form (or the same small container) makes the change deliberate.
        const form = ancestors(el).find((a) => a.tag === 'form');
        const boxes = form ? [form] : [el.parent].filter((b) => b && b.tag !== '#root' && !/^(body|html|main)$/.test(b.tag));
        return !boxes.some((b) => descendants(b).some(isGoButton));
      }).map((el) => ({ el, message: (el.tag === 'select' ? 'Choosing an option' : 'Changing this field') + ' navigates or submits immediately — keyboard and screen-reader users can be thrown to a new page. Add a Go button or move the action to a button (WCAG 3.2.2).' }));
    }
  },
  {
    id: 'html-lang', wcag: '3.1.1', level: 'A', severity: 'error',
    title: '<html> needs a lang attribute',
    check(ctx) {
      return ctx.elements.filter((el) => el.tag === 'html' && !hasAttr(el, 'lang', ':lang')).map((el) => ({ el, message: '<html> has no lang attribute.' }));
    }
  },
  {
    id: 'document-title', wcag: '2.4.2', level: 'A', severity: 'error',
    title: 'Pages need a <title>',
    check(ctx) {
      const head = ctx.elements.find((e) => e.tag === 'head');
      if (!head) return [];
      const t = ctx.elements.find((e) => e.tag === 'title');
      return !t || !textOf(t).text && !textOf(t).dynamic ? [{ el: head, message: 'The document has no <title>.' }] : [];
    }
  },
  {
    id: 'heading-order', wcag: '1.3.1', level: 'A', severity: 'warning',
    title: 'Heading levels should not skip',
    check(ctx) {
      const out = []; let prev = 0;
      ctx.elements.filter((e) => /^h[1-6]$/.test(e.tag)).forEach((el) => {
        const lvl = +el.tag[1];
        if (prev && lvl > prev + 1) out.push({ el, message: 'Heading jumps from h' + prev + ' to h' + lvl + '.' });
        prev = lvl;
      });
      return out;
    }
  },
  {
    id: 'empty-heading', wcag: '2.4.6', level: 'AA', severity: 'error',
    title: 'Headings must have text',
    check(ctx) {
      return ctx.elements.filter((e) => /^h[1-6]$/.test(e.tag) && !hasAttr(e, 'aria-label', 'v-html', 'dangerouslySetInnerHTML', 'v-text')).filter((e) => { const t = textOf(e); return !t.text && !t.dynamic; })
        .map((el) => ({ el, message: '<' + el.tag + '> is empty.' }));
    }
  },
  {
    id: 'media-autoplay', wcag: '1.4.2', level: 'A', severity: 'error',
    title: 'Media must not autoplay with sound',
    check(ctx) {
      return ctx.elements.filter((e) => (e.tag === 'video' || e.tag === 'audio') && hasAttr(e, 'autoplay', 'autoPlay'))
        .filter((e) => e.tag === 'audio' || !hasAttr(e, 'muted'))
        .map((el) => ({ el, message: '<' + el.tag + '> autoplays' + (el.tag === 'video' ? ' without muted' : '') + ' — users need to be able to stop the sound.' }));
    }
  },
  {
    id: 'aria-hidden-focus', wcag: '4.1.2', level: 'A', severity: 'error',
    title: 'aria-hidden content must not be focusable',
    check(ctx) {
      return ctx.elements.filter((e) => (e.tag === 'a' && hasAttr(e, 'href')) || ['button', 'input', 'select', 'textarea'].includes(e.tag) || (val(e, 'tabIndex', 'tabindex') && (val(e, 'tabIndex', 'tabindex').value || '0') !== '-1'))
        .filter((e) => [e].concat(ancestors(e)).some((a) => { const v = val(a, 'aria-hidden'); return v && (v.value === 'true' || v.value === ''); }))
        .filter((e) => !(val(e, 'tabIndex', 'tabindex') || {}).value || (val(e, 'tabIndex', 'tabindex').value !== '-1'))
        .map((el) => ({ el, message: 'Focusable <' + el.tag + '> is inside aria-hidden="true".' }));
    }
  },
  {
    id: 'frame-title', wcag: '4.1.2', level: 'A', severity: 'error',
    title: 'iframes need a title',
    check(ctx) { return ctx.elements.filter((e) => e.tag === 'iframe' && !hasAttr(e, 'title', ':title', 'aria-label') && !hasSpread(e)).map((el) => ({ el, message: '<iframe> has no title.' })); }
  },
  {
    id: 'inline-contrast', wcag: '1.4.3', level: 'AA', severity: 'error',
    title: 'Inline colour pairs must meet contrast',
    check(ctx) {
      const out = [];
      ctx.elements.forEach((el) => {
        const st = inlineStyle(el); if (!st) return;
        const fg = color.parse(st.color);
        const bg = color.parse(st.background || st.backgroundColor || st['background-color']);
        if (!fg || !bg || bg.a < 1) return;
        const flat = color.blend(fg, bg);
        const r = color.contrast(flat, bg);
        const px = parseFloat(st.fontSize || st['font-size']) || 16, wt = parseInt(st.fontWeight || st['font-weight'], 10) || (/bold/.test(st.fontWeight || st['font-weight'] || '') ? 700 : 400);
        const large = color.isLarge(px, wt);
        const need = ctx.options.level === 'AAA' ? (large ? 4.5 : 7) : (large ? 3 : 4.5);
        if (r < need) out.push({ el, message: 'Text ' + color.toHex(flat) + ' on ' + color.toHex(bg) + ' is ' + r.toFixed(2) + ':1 — needs ' + need + ':1' + (ctx.options.level === 'AAA' ? ' (AAA)' : '') + '.', data: { ratio: +r.toFixed(2), fg: color.toHex(flat), bg: color.toHex(bg) } });
      });
      return out;
    }
  }
];

function inlineStyle(el) {
  const a = attr(el, 'style'); if (!a) return null;
  const v = String(a.value);
  if (!a.dynamic) {
    const o = {}; v.split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); });
    if (o.background && !color.parse(o.background)) { const m = o.background.match(/#[0-9a-f]{3,8}|rgba?\([^)]*\)/i); o.background = m ? m[0] : ''; }
    return o;
  }
  // JSX style={{ color: '#fff', backgroundColor: '#eee' }}
  if (!/^\{[\s\S]*\}$/.test(v)) return null;
  const o = {}; const re = /([A-Za-z-]+)\s*:\s*(['"])([^'"]*)\2/g; let m;
  while ((m = re.exec(v))) o[m[1]] = m[3];
  const num = /(fontSize|fontWeight)\s*:\s*(\d+)/g; while ((m = num.exec(v))) o[m[1]] = m[2];
  return o;
}

module.exports = { RULES, help };
