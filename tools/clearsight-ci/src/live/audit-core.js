/* Clearsight audit engine — runs against a live DOM (browser extension content script,
 * or injected by clearsight-ci into Playwright pages). No dependencies.
 * Exposes globalThis.ClearsightAudit = { run, color, accessibleName, focusOrder }.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- colour maths
  function parseColor(str) {
    if (!str) return null;
    str = String(str).trim().toLowerCase();
    if (str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    var m = str.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
    if (m) {
      var a = m[4] === undefined ? 1 : (m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
      return { r: +m[1] / 255, g: +m[2] / 255, b: +m[3] / 255, a: a };
    }
    m = str.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) h = h.split('').map(function (c) { return c + c; }).join('');
      return { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255,
        a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    }
    m = str.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/);
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
    return null; // oklch(), lab() etc. → caller treats as unknown
  }
  function blend(top, bottom) {
    var a = top.a === undefined ? 1 : top.a;
    return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
  }
  function lin(v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function luminance(c) { return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b); }
  function contrast(a, b) { var l1 = luminance(a), l2 = luminance(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }
  function toHex(c) {
    function h(v) { var s = Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16); return s.length < 2 ? '0' + s : s; }
    return ('#' + h(c.r) + h(c.g) + h(c.b)).toUpperCase();
  }
  // APCA-W3 0.0.98G (Lc), informational
  function apca(txt, bg) {
    function y(c) { var Y = 0.2126729 * Math.pow(c.r, 2.4) + 0.7151522 * Math.pow(c.g, 2.4) + 0.072175 * Math.pow(c.b, 2.4); return Y < 0.022 ? Y + Math.pow(0.022 - Y, 1.414) : Y; }
    var Yt = y(txt), Yb = y(bg); if (Math.abs(Yb - Yt) < 0.0005) return 0;
    var out; if (Yb > Yt) { var s = (Math.pow(Yb, 0.56) - Math.pow(Yt, 0.57)) * 1.14; out = s < 0.1 ? 0 : s - 0.027; }
    else { var s2 = (Math.pow(Yb, 0.65) - Math.pow(Yt, 0.62)) * 1.14; out = s2 > -0.1 ? 0 : s2 + 0.027; }
    return out * 100;
  }
  function isLarge(px, weight) { return px >= 24 || (px >= 18.66 && weight >= 700); }

  // ---------------------------------------------------------------- DOM helpers
  var INTERACTIVE_ROLES = ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'slider', 'spinbutton', 'textbox', 'combobox', 'searchbox', 'treeitem'];
  var VAGUE = /^(click here|here|read more|more|learn more|link|this link|go|details|more info|continue|tap here|press here|see more|info)[.!…]*$/i;

  function isHidden(el, win) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest && el.closest('[hidden],[aria-hidden="true"]')) return true;
    var cs = win.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0 && cs.overflow !== 'visible') return true;
    // clipped "visually hidden" text is still read by screen readers; treat as not visible for contrast only
    return false;
  }
  function visuallyHidden(el, win) {
    var cs = win.getComputedStyle(el), r = el.getBoundingClientRect();
    if (r.width <= 1 && r.height <= 1) return true;
    if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(50%)') return true;
    var op = 1, n = el;
    while (n && n.nodeType === 1) { op *= parseFloat(win.getComputedStyle(n).opacity || '1'); n = n.parentElement; }
    return op < 0.05;
  }
  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && el.ownerDocument.querySelectorAll('#' + el.id).length === 1) return '#' + el.id;
    var parts = [];
    while (el && el.nodeType === 1 && parts.length < 6) {
      var tag = el.tagName.toLowerCase();
      if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) { parts.unshift(tag + '#' + el.id); break; }
      var sib = el, i = 1; while ((sib = sib.previousElementSibling)) if (sib.tagName === el.tagName) i++;
      var same = el.parentElement ? Array.prototype.filter.call(el.parentElement.children, function (c) { return c.tagName === el.tagName; }).length : 1;
      parts.unshift(same > 1 ? tag + ':nth-of-type(' + i + ')' : tag);
      if (tag === 'body' || tag === 'html') break;
      el = el.parentElement;
    }
    return parts.join(' > ');
  }
  function snippet(el) {
    var h = el.outerHTML || '';
    var open = h.slice(0, h.indexOf('>') + 1);
    return (open.length > 160 ? open.slice(0, 157) + '…' : open);
  }

  // Accessible name (pragmatic subset of accname 1.2)
  function accessibleName(el, doc) {
    doc = doc || el.ownerDocument;
    if (!el) return '';
    var lb = el.getAttribute('aria-labelledby');
    if (lb) {
      var t = lb.split(/\s+/).map(function (id) { var x = doc.getElementById(id); return x ? textAlt(x, doc) : ''; }).join(' ').trim();
      if (t) return t;
    }
    var al = (el.getAttribute('aria-label') || '').trim();
    if (al) return al;
    var tag = el.tagName.toLowerCase();
    if (tag === 'img' || (tag === 'input' && el.type === 'image') || tag === 'area') return (el.getAttribute('alt') || '').trim();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      var lbl = labelText(el, doc); if (lbl) return lbl;
      if (tag === 'input' && /^(submit|reset|button)$/.test(el.type)) return (el.value || (el.type === 'submit' ? 'Submit' : el.type === 'reset' ? 'Reset' : '')).trim();
      return (el.getAttribute('title') || '').trim();
    }
    if (tag === 'svg') { var tt = el.querySelector('title'); if (tt) return tt.textContent.trim(); }
    var txt = textAlt(el, doc);
    if (txt) return txt;
    return (el.getAttribute('title') || '').trim();
  }
  function textAlt(el, doc) {
    var out = '';
    el.childNodes.forEach(function (n) {
      if (n.nodeType === 3) out += n.textContent;
      else if (n.nodeType === 1) {
        if (n.getAttribute('aria-hidden') === 'true' || n.hidden) return;
        var t = n.tagName.toLowerCase();
        if (t === 'img') out += ' ' + (n.getAttribute('alt') || '');
        else if (t === 'svg') { var al = n.getAttribute('aria-label'), ti = n.querySelector('title'); out += ' ' + (al || (ti ? ti.textContent : '')); }
        else if (n.getAttribute('aria-label')) out += ' ' + n.getAttribute('aria-label');
        else if (t !== 'script' && t !== 'style' && t !== 'template') out += ' ' + textAlt(n, doc);
      }
    });
    return out.replace(/\s+/g, ' ').trim();
  }
  function labelText(el, doc) {
    var out = [];
    if (el.labels && el.labels.length) Array.prototype.forEach.call(el.labels, function (l) { out.push(textAlt(l, doc)); });
    else if (el.id) doc.querySelectorAll('label[for="' + (root.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]').forEach(function (l) { out.push(textAlt(l, doc)); });
    var wrap = el.closest('label'); if (wrap && out.length === 0) out.push(textAlt(wrap, doc));
    return out.join(' ').replace(/\s+/g, ' ').trim();
  }

  function isFocusable(el, win) {
    if (el.disabled) return false;
    var tag = el.tagName.toLowerCase();
    var ti = el.getAttribute('tabindex');
    if (ti !== null && parseInt(ti, 10) < 0) return false;
    if (ti !== null) return true;
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href');
    if (/^(button|select|textarea|iframe|summary)$/.test(tag)) return true;
    if (tag === 'input') return el.type !== 'hidden';
    if (/^(audio|video)$/.test(tag)) return el.hasAttribute('controls');
    if (el.isContentEditable) return true;
    return false;
  }
  function isInteractive(el) {
    var tag = el.tagName.toLowerCase(), role = (el.getAttribute('role') || '').toLowerCase();
    if (INTERACTIVE_ROLES.indexOf(role) !== -1) return true;
    if (tag === 'a') return el.hasAttribute('href');
    if (tag === 'input') return el.type !== 'hidden';
    if (/^(button|select|textarea|summary)$/.test(tag)) return true;
    if (el.hasAttribute('onclick')) return true;
    var ti = el.getAttribute('tabindex'); return ti !== null && parseInt(ti, 10) >= 0;
  }

  // Background behind an element: composite ancestors until opaque.
  function backgroundOf(el, win) {
    var layers = [], n = el, manual = null;
    while (n && n.nodeType === 1) {
      var cs = win.getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        manual = /gradient/.test(cs.backgroundImage) ? 'gradient' : 'image';
        if (manual === 'gradient') {
          var stops = (cs.backgroundImage.match(/rgba?\([^)]+\)|#[0-9a-f]{3,8}/gi) || []).map(parseColor).filter(Boolean);
          if (stops.length) {
            var under = backgroundOf(n.parentElement, win);
            var base = under.colors && under.colors.length ? under.colors[0] : { r: 1, g: 1, b: 1, a: 1 };
            var cols = stops.map(function (s) { return blend(s, base); });
            var bc0 = parseColor(cs.backgroundColor);
            return { colors: compose(layers, cols), manual: null, gradient: true, source: n, under: bc0 };
          }
        }
        if (manual === 'image') return { colors: [], manual: 'image', source: n };
      }
      var bc = parseColor(cs.backgroundColor);
      if (bc && bc.a > 0) {
        layers.push(bc);
        if (bc.a >= 0.999) return { colors: compose(layers.slice(0, -1), [bc]), manual: null, source: n };
      }
      n = n.parentElement;
    }
    // canvas default
    return { colors: compose(layers, [{ r: 1, g: 1, b: 1, a: 1 }]), manual: null, source: null };
  }
  function compose(layers, bases) {
    return bases.map(function (b) { var c = b; for (var i = layers.length - 1; i >= 0; i--) c = blend(layers[i], c); return { r: c.r, g: c.g, b: c.b, a: 1 }; });
  }
  function opacityChain(el, win) { var o = 1, n = el; while (n && n.nodeType === 1) { o *= parseFloat(win.getComputedStyle(n).opacity || '1'); n = n.parentElement; } return o; }

  // Tab order: positive tabindex ascending, then DOM order.
  function focusOrder(doc, win) {
    var all = Array.prototype.filter.call(doc.querySelectorAll('a[href],area[href],button,input,select,textarea,iframe,summary,audio[controls],video[controls],[tabindex],[contenteditable=""],[contenteditable="true"]'),
      function (el) { return isFocusable(el, win) && !isHidden(el, win); });
    var pos = all.filter(function (e) { return parseInt(e.getAttribute('tabindex'), 10) > 0; })
      .sort(function (a, b) { return parseInt(a.getAttribute('tabindex'), 10) - parseInt(b.getAttribute('tabindex'), 10); });
    var rest = all.filter(function (e) { return !(parseInt(e.getAttribute('tabindex'), 10) > 0); });
    return pos.concat(rest);
  }

  // ---------------------------------------------------------------- rules
  var WCAG = {
    'color-contrast': { sc: '1.4.3', name: 'Contrast (Minimum)', level: 'AA' },
    'color-contrast-enhanced': { sc: '1.4.6', name: 'Contrast (Enhanced)', level: 'AAA' },
    'contrast-manual': { sc: '1.4.3', name: 'Contrast (Minimum)', level: 'AA' },
    'non-text-contrast': { sc: '1.4.11', name: 'Non-text Contrast', level: 'AA' },
    'target-size': { sc: '2.5.8', name: 'Target Size (Minimum)', level: 'AA' },
    'target-size-enhanced': { sc: '2.5.5', name: 'Target Size (Enhanced)', level: 'AAA' },
    'image-alt': { sc: '1.1.1', name: 'Non-text Content', level: 'A' },
    'image-alt-quality': { sc: '1.1.1', name: 'Non-text Content', level: 'A' },
    'link-name': { sc: '2.4.4', name: 'Link Purpose (In Context)', level: 'A' },
    'button-name': { sc: '4.1.2', name: 'Name, Role, Value', level: 'A' },
    'link-text-vague': { sc: '2.4.4', name: 'Link Purpose (In Context)', level: 'A' },
    'heading-order': { sc: '1.3.1', name: 'Info and Relationships', level: 'A' },
    'page-has-h1': { sc: '1.3.1', name: 'Info and Relationships', level: 'A' },
    'empty-heading': { sc: '2.4.6', name: 'Headings and Labels', level: 'AA' },
    'landmark-main': { sc: '1.3.1', name: 'Info and Relationships', level: 'A' },
    'label': { sc: '4.1.2', name: 'Name, Role, Value', level: 'A' },
    'label-placeholder-only': { sc: '3.3.2', name: 'Labels or Instructions', level: 'A' },
    'html-lang': { sc: '3.1.1', name: 'Language of Page', level: 'A' },
    'document-title': { sc: '2.4.2', name: 'Page Titled', level: 'A' },
    'tabindex-positive': { sc: '2.4.3', name: 'Focus Order', level: 'A' },
    'aria-hidden-focus': { sc: '4.1.2', name: 'Name, Role, Value', level: 'A' },
    'role-not-focusable': { sc: '2.1.1', name: 'Keyboard', level: 'A' },
    'frame-title': { sc: '4.1.2', name: 'Name, Role, Value', level: 'A' },
    'media-autoplay': { sc: '1.4.2', name: 'Audio Control', level: 'A' },
    'change-of-context-on-input': { sc: '3.2.2', name: 'On Input', level: 'A' }
  };

  // 3.2.2: handler code that navigates or submits as soon as a value changes.
  var NAVIGATES = /(^|[^.\w])(window\.|document\.|top\.|self\.)?location(\.href)?\s*=(?!=)|location\.(assign|replace)\s*\(|window\.open\s*\(|\.submit\s*\(\s*\)|\.requestSubmit\s*\(/;
  function onInputNavigates(el) {
    var h = (el.getAttribute('onchange') || '') + ' ' + (el.getAttribute('oninput') || '') + ' ' + (el.getAttribute('onclick') && /^(radio|checkbox)$/i.test(el.type || '') ? el.getAttribute('onclick') : '');
    return NAVIGATES.test(h);
  }
  function hasGoButton(el) {
    var GO = 'button:not([type="reset"]), input[type="submit"], input[type="button"], input[type="image"]';
    var form = el.closest('form');
    if (form) return !!form.querySelector(GO);
    var box = el.parentElement;
    if (!box || /^(body|html|main)$/i.test(box.tagName)) return false;
    return !!box.querySelector(GO);
  }

  function run(opts) {
    opts = opts || {};
    var doc = opts.document || root.document, win = opts.window || root;
    var level = opts.level === 'AAA' ? 'AAA' : 'AA';
    var minTarget = opts.minTarget || (level === 'AAA' ? 44 : 24);
    var issues = [], elements = [], stats = { checked: 0, passed: 0, textChecked: 0 };
    var seen = typeof Set !== 'undefined' ? new Set() : null;

    function add(rule, el, severity, message, extra) {
      var key = rule + '|' + (el ? selectorFor(el) : 'document');
      if (seen) { if (seen.has(key)) return; seen.add(key); }
      var w = WCAG[rule] || {};
      var rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      var item = {
        index: issues.length, rule: rule, wcag: w.sc || '', wcagName: w.name || '', wcagLevel: w.level || '',
        severity: severity, message: message,
        selector: el ? selectorFor(el) : 'html', snippet: el ? snippet(el) : '',
        rect: rect ? { x: rect.left + win.scrollX, y: rect.top + win.scrollY, w: rect.width, h: rect.height } : null
      };
      if (extra) for (var k in extra) item[k] = extra[k];
      issues.push(item); elements.push(el || doc.documentElement);
    }
    function pass() { stats.passed++; }

    // Document-level
    var html = doc.documentElement;
    var lang = (html.getAttribute('lang') || '').trim();
    if (!lang) add('html-lang', html, 'error', 'The <html> element has no lang attribute, so screen readers may use the wrong voice.');
    else if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(lang)) add('html-lang', html, 'error', 'lang="' + lang + '" is not a valid language code.');
    else pass();
    if (!(doc.title || '').trim()) add('document-title', html, 'error', 'The page has no <title>.'); else pass();

    // Text contrast
    var tw = doc.createTreeWalker(doc.body || doc.documentElement, 4 /* SHOW_TEXT */, null);
    var textEls = [], tn;
    while ((tn = tw.nextNode())) {
      if (!tn.textContent.trim()) continue;
      var p = tn.parentElement; if (!p || textEls.indexOf(p) !== -1) continue;
      if (/^(script|style|noscript|template|option)$/i.test(p.tagName)) continue;
      textEls.push(p);
    }
    textEls.forEach(function (el) {
      if (isHidden(el, win) || visuallyHidden(el, win)) return;
      var cs = win.getComputedStyle(el);
      var fg = parseColor(cs.color); if (!fg) return;
      stats.textChecked++; stats.checked++;
      var px = parseFloat(cs.fontSize), wt = parseInt(cs.fontWeight, 10) || 400, large = isLarge(px, wt);
      var need = large ? 3 : 4.5, needAAA = large ? 4.5 : 7;
      var bg = backgroundOf(el, win);
      if (bg.manual === 'image') { add('contrast-manual', el, 'warn', 'Text sits on a background image — check contrast manually (WCAG needs ' + need + ':1).', { fg: toHex(fg) }); return; }
      if (!bg.colors.length) return;
      var op = opacityChain(el, win);
      var worst = null;
      bg.colors.forEach(function (b) {
        var f = blend({ r: fg.r, g: fg.g, b: fg.b, a: fg.a * op }, b), r = contrast(f, b);
        if (!worst || r < worst.ratio) worst = { ratio: r, fg: f, bg: b };
      });
      var extra = { fg: toHex(worst.fg), bg: toHex(worst.bg), ratio: Math.round(worst.ratio * 100) / 100, required: need, fontSize: px, fontWeight: wt, apca: Math.round(apca(worst.fg, worst.bg) * 10) / 10 };
      if (worst.ratio < need) add('color-contrast', el, 'error', 'Contrast ' + worst.ratio.toFixed(2) + ':1 is below ' + need + ':1 for ' + (large ? 'large' : 'normal') + ' text' + (bg.gradient ? ' (worst point of the gradient)' : '') + '.', extra);
      else if (level === 'AAA' && worst.ratio < needAAA) { extra.required = needAAA; add('color-contrast-enhanced', el, 'error', 'Contrast ' + worst.ratio.toFixed(2) + ':1 is below the AAA requirement of ' + needAAA + ':1.', extra); }
      else pass();
    });

    // Interactive elements: names, targets, non-text contrast, focus
    var inter = Array.prototype.filter.call(doc.querySelectorAll('a, button, input, select, textarea, summary, [role], [onclick], [tabindex]'), function (el) { return isInteractive(el) && !isHidden(el, win); });
    inter.forEach(function (el) {
      var tag = el.tagName.toLowerCase(), role = (el.getAttribute('role') || '').toLowerCase();
      stats.checked++;
      var name = accessibleName(el, doc);
      if ((tag === 'a' && el.hasAttribute('href')) || role === 'link') {
        if (!name) add('link-name', el, 'error', 'Link has no accessible name (no text, aria-label or image alt).');
        else if (VAGUE.test(name)) add('link-text-vague', el, 'warn', '“' + name + '” doesn’t say where the link goes.', { name: name });
        else pass();
      } else if (tag === 'button' || role === 'button' || (tag === 'input' && /^(submit|reset|button|image)$/.test(el.type))) {
        if (!name) add('button-name', el, 'error', 'Button has no accessible name — screen readers will just say “button”.');
        else pass();
      } else if (/^(input|select|textarea)$/.test(tag) && !/^(hidden|submit|reset|button|image)$/.test(el.type)) {
        var lbl = labelText(el, doc) || (el.getAttribute('aria-label') || '').trim() || (el.getAttribute('aria-labelledby') ? accessibleName(el, doc) : '') || (el.getAttribute('title') || '').trim();
        if (!lbl) {
          if (el.getAttribute('placeholder')) add('label-placeholder-only', el, 'error', 'Field only has placeholder text (“' + el.getAttribute('placeholder') + '”) — placeholders disappear and aren’t a reliable label.');
          else add('label', el, 'error', 'Form field has no label.');
        } else pass();
        if (onInputNavigates(el) && !hasGoButton(el)) {
          add('change-of-context-on-input', el, 'error', (tag === 'select' ? 'Choosing an option' : 'Changing this field') + ' navigates or submits immediately — keyboard and screen-reader users can be thrown to a new page. Add a Go button or move the action to a button (WCAG 3.2.2).');
        }
      }

      // Target size (2.5.8 exceptions: inline links in text, browser-default controls are not exempt here)
      var r = el.getBoundingClientRect();
      var csI = win.getComputedStyle(el);
      var inlineInText = tag === 'a' && csI.display === 'inline' && el.parentElement && (el.parentElement.textContent.trim().length > name.length + 10);
      if (!inlineInText && r.width > 0 && r.height > 0) {
        if (r.width < minTarget || r.height < minTarget) {
          var spacingOk = level === 'AA' && hasSpacing(el, r, doc, win, 24);
          if (!spacingOk) add(level === 'AAA' ? 'target-size-enhanced' : 'target-size', el, r.width < 24 || r.height < 24 ? 'error' : 'warn',
            'Target is ' + Math.round(r.width) + '×' + Math.round(r.height) + 'px — needs at least ' + minTarget + '×' + minTarget + 'px' + (level === 'AA' ? ' (or 24px spacing)' : '') + '.', { size: [Math.round(r.width), Math.round(r.height)] });
          else pass();
        } else pass();
      }

      // Non-text contrast: field borders
      if (/^(input|select|textarea)$/.test(tag) && !/^(hidden|submit|reset|button|image|checkbox|radio|range|color|file)$/.test(el.type)) {
        var bw = parseFloat(csI.borderBottomWidth) || 0, bcol = parseColor(csI.borderBottomColor);
        var own = parseColor(csI.backgroundColor);
        var around = backgroundOf(el.parentElement || el, win);
        if (around.colors.length) {
          var outside = around.colors[0];
          var fieldBg = own && own.a > 0 ? blend(own, outside) : outside;
          var bRatio = bw > 0 && bcol && bcol.a > 0 ? contrast(blend(bcol, outside), outside) : 0;
          var fRatio = contrast(fieldBg, outside);
          if (Math.max(bRatio, fRatio) < 3) add('non-text-contrast', el, 'error', 'Field boundary contrast is ' + Math.max(bRatio, fRatio).toFixed(2) + ':1 — the edge of the field needs 3:1 against its surroundings.', { ratio: Math.round(Math.max(bRatio, fRatio) * 100) / 100 });
          else pass();
        }
      }

      // Focus problems
      var ti = el.getAttribute('tabindex');
      if (ti !== null && parseInt(ti, 10) > 0) add('tabindex-positive', el, 'warn', 'tabindex="' + ti + '" forces this element out of the natural tab order.');
      if (role && INTERACTIVE_ROLES.indexOf(role) !== -1 && !isFocusable(el, win) && !/^(a|button|input|select|textarea)$/.test(tag)) add('role-not-focusable', el, 'error', 'role="' + role + '" on a <' + tag + '> that can’t be reached with the keyboard — add tabindex="0" and key handlers, or use a real <button>.');
      if (tag !== 'a' && tag !== 'button' && el.hasAttribute('onclick') && !role) add('role-not-focusable', el, 'error', '<' + tag + '> has a click handler but no role or keyboard access.');
    });

    // Focusable inside aria-hidden
    Array.prototype.forEach.call(doc.querySelectorAll('[aria-hidden="true"]'), function (h) {
      Array.prototype.forEach.call(h.querySelectorAll('a[href],button,input,select,textarea,[tabindex]'), function (f) {
        if (isFocusable(f, win)) add('aria-hidden-focus', f, 'error', 'Focusable element inside aria-hidden="true" — keyboard users reach something screen readers can’t see.');
      });
    });

    // Icons (svg) inside controls: non-text contrast
    Array.prototype.forEach.call(doc.querySelectorAll('button svg, a svg, [role="button"] svg'), function (svg) {
      if (isHidden(svg, win)) return;
      var cs = win.getComputedStyle(svg);
      var col = parseColor(cs.fill && cs.fill !== 'none' ? cs.fill : cs.stroke);
      if (!col || col.a === 0) return;
      var b = backgroundOf(svg, win); if (!b.colors.length) return;
      stats.checked++;
      var r2 = contrast(blend(col, b.colors[0]), b.colors[0]);
      if (r2 < 3) add('non-text-contrast', svg, 'error', 'Icon contrast ' + r2.toFixed(2) + ':1 — icons that convey meaning need 3:1.', { ratio: Math.round(r2 * 100) / 100, fg: toHex(col), bg: toHex(b.colors[0]) });
      else pass();
    });

    // Images
    Array.prototype.forEach.call(doc.querySelectorAll('img, [role="img"], input[type="image"], area'), function (img) {
      if (isHidden(img, win)) return;
      stats.checked++;
      var tag = img.tagName.toLowerCase();
      if (tag === 'img' && !img.hasAttribute('alt') && !img.getAttribute('aria-label') && !img.getAttribute('aria-labelledby') && img.getAttribute('role') !== 'presentation' && img.getAttribute('role') !== 'none') {
        add('image-alt', img, 'error', 'Image has no alt attribute. Add alt text, or alt="" if it’s decorative.', { src: (img.getAttribute('src') || '').slice(0, 120) });
        return;
      }
      if (tag !== 'img' && !accessibleName(img, doc)) { add('image-alt', img, 'error', (tag === 'area' ? '<area>' : 'role="img"') + ' element has no text alternative.'); return; }
      var alt = (img.getAttribute('alt') || '').trim();
      var probs = altProblems(alt, img.getAttribute('src') || '');
      if (probs.length) add('image-alt-quality', img, 'warn', 'Alt text “' + alt.slice(0, 60) + '”: ' + probs.join('; ') + '.', { alt: alt });
      else pass();
    });

    // Headings
    var hs = Array.prototype.filter.call(doc.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]'), function (h) { return !isHidden(h, win); });
    var h1s = 0, prev = 0;
    hs.forEach(function (h) {
      var lvl = h.getAttribute('role') === 'heading' ? parseInt(h.getAttribute('aria-level') || '2', 10) : parseInt(h.tagName[1], 10);
      if (lvl === 1) h1s++;
      if (!accessibleName(h, doc)) add('empty-heading', h, 'error', 'Heading is empty.');
      if (prev && lvl > prev + 1) add('heading-order', h, 'warn', 'Heading jumps from h' + prev + ' to h' + lvl + ' — skipped level' + (lvl - prev > 2 ? 's' : '') + '.', { from: prev, to: lvl });
      else stats.passed++;
      prev = lvl;
    });
    if (h1s === 0) add('page-has-h1', html, 'warn', 'The page has no <h1>.');
    else if (h1s > 1) add('page-has-h1', html, 'info', 'The page has ' + h1s + ' <h1> elements — usually one main heading is clearer.');

    // Landmarks
    var mains = doc.querySelectorAll('main, [role="main"]');
    if (!mains.length) add('landmark-main', html, 'warn', 'No <main> landmark — screen reader users can’t jump to the main content.');
    else if (mains.length > 1) add('landmark-main', mains[1], 'warn', 'More than one <main> landmark.');
    var landmarks = {
      header: doc.querySelectorAll('header, [role="banner"]').length,
      nav: doc.querySelectorAll('nav, [role="navigation"]').length,
      main: mains.length,
      aside: doc.querySelectorAll('aside, [role="complementary"]').length,
      footer: doc.querySelectorAll('footer, [role="contentinfo"]').length,
      search: doc.querySelectorAll('search, [role="search"]').length
    };

    // Frames & media
    Array.prototype.forEach.call(doc.querySelectorAll('iframe'), function (f) {
      if (isHidden(f, win)) return;
      if (!(f.getAttribute('title') || f.getAttribute('aria-label') || '').trim()) add('frame-title', f, 'error', '<iframe> has no title describing its content.');
    });
    Array.prototype.forEach.call(doc.querySelectorAll('video[autoplay], audio[autoplay]'), function (m) {
      if (m.tagName.toLowerCase() === 'audio' || !m.muted && !m.hasAttribute('muted')) add('media-autoplay', m, 'error', 'Media plays sound automatically — give users a way to pause or mute it (or start muted).');
    });

    // Focus order list for overlay
    var order = focusOrder(doc, win).map(function (el, i) {
      var r = el.getBoundingClientRect();
      return { n: i + 1, selector: selectorFor(el), name: accessibleName(el, doc).slice(0, 80), tabindex: el.getAttribute('tabindex'), rect: { x: r.left + win.scrollX, y: r.top + win.scrollY, w: r.width, h: r.height } };
    });

    return {
      url: String(doc.location ? doc.location.href : ''), title: doc.title, level: level, minTarget: minTarget, timestamp: new Date().toISOString(),
      issues: issues, stats: stats, landmarks: landmarks, focusOrder: order,
      _elements: elements
    };
  }

  function hasSpacing(el, r, doc, win, need) {
    // 2.5.8 spacing exception: a 24px circle centred on the target doesn't overlap other targets' circles.
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var others = doc.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"]');
    for (var i = 0; i < others.length; i++) {
      var o = others[i]; if (o === el || o.contains(el) || el.contains(o)) continue;
      var q = o.getBoundingClientRect(); if (!q.width) continue;
      var ox = q.left + q.width / 2, oy = q.top + q.height / 2;
      if (Math.hypot(cx - ox, cy - oy) < need) return false;
    }
    return true;
  }

  function altProblems(alt, src) {
    var out = [];
    if (/^(an? )?(image|picture|photo|photograph|graphic|icon) (of|showing)\b/i.test(alt)) out.push('don’t start with “image of”');
    if (/\.(png|jpe?g|gif|svg|webp|avif|heic)$/i.test(alt) || /^(img|dsc|image|screenshot|pxl)[-_ ]?\d+/i.test(alt)) out.push('looks like a file name');
    if (src && alt && src.split('/').pop().split('?')[0].replace(/\.\w+$/, '').toLowerCase() === alt.toLowerCase()) out.push('same as the file name');
    if (alt.length > 150) out.push('long (' + alt.length + ' characters)');
    if (/^(image|picture|photo|graphic|logo|icon|banner|spacer)$/i.test(alt)) out.push('too generic');
    return out;
  }

  var api = {
    run: run, focusOrder: focusOrder, accessibleName: accessibleName, altProblems: altProblems, WCAG: WCAG,
    color: { parse: parseColor, blend: blend, contrast: contrast, luminance: luminance, toHex: toHex, apca: apca, isLarge: isLarge }
  };
  root.ClearsightAudit = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
