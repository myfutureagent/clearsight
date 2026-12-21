'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parse } = require('./static/parser');
const { RULES, help } = require('./static/rules');

const VERSION = require('../package.json').version;
const DEFAULT_CONFIG = {
  level: 'AA',
  include: ['**/*.html', '**/*.htm', '**/*.jsx', '**/*.tsx', '**/*.vue', '**/*.svelte'],
  ignore: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.next/**', '**/coverage/**', '**/vendor/**'],
  rules: {},
  failOn: 'error',      // 'error' | 'warning' | 'none'
  maxIssues: 0,         // fail when counted issues > maxIssues
  baseline: null,       // path to a baseline file: only NEW issues fail the build
  urls: [],             // live pages to audit with Playwright
  allowPageErrors: false, // when false, a URL that fails to load fails the build
  minTarget: null
};

// ---------- config
function loadConfig(cwd, explicit) {
  const file = explicit ? path.resolve(cwd, explicit) : ['.clearsightrc.json', '.clearsightrc', 'clearsight.config.json'].map((f) => path.join(cwd, f)).find((f) => fs.existsSync(f));
  let user = {};
  if (file) {
    try { user = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw new Error('Could not read config ' + file + ': ' + e.message); }
  } else if (fs.existsSync(path.join(cwd, 'package.json'))) {
    try { user = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).clearsight || {}; } catch (e) { /* ignore */ }
  }
  const cfg = Object.assign({}, DEFAULT_CONFIG, user);
  cfg.rules = Object.assign({}, user.rules || {});
  cfg._file = file || null;
  if (!['AA', 'AAA'].includes(cfg.level)) throw new Error('config.level must be "AA" or "AAA"');
  if (!['error', 'warning', 'none'].includes(cfg.failOn)) throw new Error('config.failOn must be "error", "warning" or "none"');
  return cfg;
}

// ---------- globbing (zero-dependency subset: **, *, ?, {a,b})
function globToRegExp(g) {
  let re = '', i = 0;
  g = g.replace(/\\/g, '/');
  while (i < g.length) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { re += g[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += g[i + 2] === '/' ? 3 : 2; continue; }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { const j = g.indexOf('}', i); re += '(?:' + g.slice(i + 1, j).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|') + ')'; i = j; }
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
    i++;
  }
  return new RegExp('^' + re + '$');
}
function matchAny(rel, globs) { return globs.some((g) => globToRegExp(g).test(rel) || globToRegExp(g).test('./' + rel)); }

function collectFiles(cwd, targets, cfg) {
  const out = new Set();
  const walk = (abs) => {
    let st; try { st = fs.statSync(abs); } catch (e) { return; }
    const rel = path.relative(cwd, abs).split(path.sep).join('/');
    if (rel && matchAny(rel + (st.isDirectory() ? '/' : ''), cfg.ignore)) return;
    if (st.isDirectory()) {
      if (/(^|\/)(node_modules|\.git)$/.test(rel)) return;
      fs.readdirSync(abs).forEach((f) => walk(path.join(abs, f)));
    } else if (matchAny(rel, cfg.include)) out.add(abs);
  };
  (targets.length ? targets : ['.']).forEach((t) => {
    const abs = path.resolve(cwd, t);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) out.add(abs); else walk(abs);
  });
  return [...out].sort();
}

function kindOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.jsx' || ext === '.tsx' || ext === '.js' || ext === '.ts') return 'jsx';
  if (ext === '.vue' || ext === '.svelte') return 'vue';
  return 'html';
}

// ---------- static scan
function scanSource(src, file, cfg) {
  const kind = kindOf(file);
  const ast = parse(src, kind);
  const lines = src.split('\n');
  const ctx = { elements: ast.elements.filter((e) => !e.component || e.rawTag === 'Image' || e.rawTag === 'NextImage'), root: ast.root, kind, file, options: cfg };
  const issues = [];
  RULES.forEach((rule) => {
    const sev = cfg.rules[rule.id] === undefined ? rule.severity : cfg.rules[rule.id];
    if (sev === 'off' || sev === false) return;
    // inline disable comments: clearsight-disable-next-line rule-id
    rule.check(ctx).forEach((f) => {
      const prev = lines[f.el.line - 2] || '', same = lines[f.el.line - 1] || '';
      const dis = /clearsight-disable(?:-next-line)?\s*([\w-, ]*)/.exec(prev) || /clearsight-disable-line\s*([\w-, ]*)/.exec(same);
      if (dis && (!dis[1].trim() || dis[1].split(/[\s,]+/).includes(rule.id))) return;
      issues.push({
        ruleId: rule.id, severity: sev === 'warn' ? 'warning' : sev, message: f.message,
        wcag: rule.wcag, wcagLevel: rule.level, title: rule.title, helpUri: help(rule.wcag),
        file, line: f.el.line, column: f.el.column, snippet: (f.el.source || same || '').trim().slice(0, 200), data: f.data
      });
    });
  });
  return issues;
}

function fingerprint(i, cwd) {
  const rel = i.url || path.relative(cwd, i.file).split(path.sep).join('/');
  return crypto.createHash('sha1').update([i.ruleId, rel, (i.snippet || '').replace(/\s+/g, ' ')].join('|')).digest('hex').slice(0, 16);
}

// ---------- live scan (optional Playwright)
function defaultLoadPlaywright() {
  try { return require('playwright'); } catch (e) { return require('playwright-core'); }
}
async function scanUrls(urls, cfg, log, loadPlaywright) {
  if (!urls.length) return { issues: [], pages: [] };
  let pw;
  try { pw = (loadPlaywright || defaultLoadPlaywright)(); } catch (e) {
    {
      log('⚠  Skipping live URL scan: Playwright is not installed. Add it with `npm i -D playwright && npx playwright install chromium`.');
      return { issues: [], pages: [], skipped: true };
    }
  }
  const core = path.join(__dirname, 'live', 'audit-core.js');
  const browser = await pw.chromium.launch();
  const issues = [], pages = [];
  try {
    for (const url of urls) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        await page.goto(url, { waitUntil: 'load', timeout: 45000 });
        await page.addScriptTag({ path: core });
        const r = await page.evaluate((o) => { const x = window.ClearsightAudit.run(o); delete x._elements; return x; }, { level: cfg.level, minTarget: cfg.minTarget || undefined });
        pages.push({ url, title: r.title, landmarks: r.landmarks, focusStops: r.focusOrder.length, checked: r.stats.checked, passed: r.stats.passed });
        r.issues.forEach((i) => {
          const sev = cfg.rules[i.rule] === undefined ? (i.severity === 'warn' ? 'warning' : i.severity === 'info' ? 'note' : 'error') : cfg.rules[i.rule];
          if (sev === 'off' || sev === false) return;
          issues.push({ ruleId: i.rule, severity: sev === 'warn' ? 'warning' : sev, message: i.message, wcag: i.wcag, wcagLevel: i.wcagLevel, title: i.wcagName,
            helpUri: help(i.wcag), url, selector: i.selector, snippet: i.snippet, line: 1, column: 1, data: i.fg ? { fg: i.fg, bg: i.bg, ratio: i.ratio } : undefined });
        });
      } catch (e) {
        log('⚠  Could not audit ' + url + ': ' + e.message);
        pages.push({ url, error: e.message });
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
  return { issues, pages };
}

async function run(opts) {
  const cwd = opts.cwd || process.cwd();
  const log = opts.log || ((m) => process.stderr.write(m + '\n'));
  const cfg = loadConfig(cwd, opts.config);
  if (opts.level) cfg.level = opts.level;
  if (opts.failOn) cfg.failOn = opts.failOn;
  if (opts.maxIssues !== undefined) cfg.maxIssues = opts.maxIssues;
  if (opts.baseline) cfg.baseline = opts.baseline;
  const urls = (opts.urls && opts.urls.length ? opts.urls : cfg.urls) || [];

  const files = opts.skipFiles ? [] : collectFiles(cwd, opts.targets || [], cfg);
  let issues = [];
  files.forEach((f) => { issues = issues.concat(scanSource(fs.readFileSync(f, 'utf8'), f, cfg)); });
  const live = await scanUrls(urls, cfg, log, opts.loadPlaywright);
  issues = issues.concat(live.issues);
  issues.forEach((i) => { i.fingerprint = fingerprint(i, cwd); i.relPath = i.url || path.relative(cwd, i.file).split(path.sep).join('/'); });

  // baseline
  let baselineSet = null;
  const blPath = cfg.baseline ? path.resolve(cwd, cfg.baseline) : null;
  if (blPath && fs.existsSync(blPath) && !opts.updateBaseline) {
    try { baselineSet = new Set(JSON.parse(fs.readFileSync(blPath, 'utf8')).fingerprints || []); } catch (e) { throw new Error('Baseline file is not valid JSON: ' + blPath); }
    issues.forEach((i) => { i.baselineState = baselineSet.has(i.fingerprint) ? 'unchanged' : 'new'; });
  }
  if (opts.updateBaseline) {
    const target = blPath || path.join(cwd, '.clearsight-baseline.json');
    fs.writeFileSync(target, JSON.stringify({ tool: 'clearsight-ci', version: VERSION, created: new Date().toISOString(), count: issues.length, fingerprints: [...new Set(issues.map((i) => i.fingerprint))].sort() }, null, 2) + '\n');
    log('✔  Baseline written to ' + path.relative(cwd, target) + ' (' + issues.length + ' issues accepted).');
  }

  const counted = issues.filter((i) => (!baselineSet || i.baselineState === 'new') &&
    (cfg.failOn === 'error' ? i.severity === 'error' : cfg.failOn === 'warning' ? (i.severity === 'error' || i.severity === 'warning') : false));
  const fixed = baselineSet ? [...baselineSet].filter((fp) => !issues.some((i) => i.fingerprint === fp)).length : 0;
  const pageErrors = (live.pages || []).filter((p) => p.error).length;
  const failed = !opts.updateBaseline && ((cfg.failOn !== 'none' && counted.length > (cfg.maxIssues || 0)) || (pageErrors > 0 && !cfg.allowPageErrors));

  issues.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : a.line - b.line || a.column - b.column));
  return {
    tool: { name: 'clearsight-ci', version: VERSION }, cwd, config: cfg, files: files.map((f) => path.relative(cwd, f).split(path.sep).join('/')),
    pages: live.pages, liveSkipped: !!live.skipped, issues,
    summary: {
      files: files.length, pages: live.pages.length, total: issues.length,
      errors: issues.filter((i) => i.severity === 'error').length, warnings: issues.filter((i) => i.severity === 'warning').length, notes: issues.filter((i) => i.severity === 'note').length,
      new: baselineSet ? issues.filter((i) => i.baselineState === 'new').length : null, fixedSinceBaseline: baselineSet ? fixed : null,
      counted: counted.length, threshold: cfg.maxIssues || 0, failOn: cfg.failOn, level: cfg.level, pageErrors, failed
    },
    rules: RULES
  };
}

module.exports = { run, scanSource, loadConfig, collectFiles, globToRegExp, fingerprint, RULES, VERSION, DEFAULT_CONFIG };
