'use strict';
const crypto = require('node:crypto');

const LEVEL = { error: 'error', warning: 'warning', note: 'note' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const SC = { '1.1.1': 'Non-text Content', '1.3.1': 'Info and Relationships', '1.4.2': 'Audio Control', '1.4.3': 'Contrast (Minimum)', '1.4.6': 'Contrast (Enhanced)', '1.4.11': 'Non-text Contrast', '2.1.1': 'Keyboard', '2.4.2': 'Page Titled', '2.4.3': 'Focus Order', '2.4.4': 'Link Purpose (In Context)', '2.4.6': 'Headings and Labels', '2.5.5': 'Target Size (Enhanced)', '2.5.8': 'Target Size (Minimum)', '3.1.1': 'Language of Page', '3.2.2': 'On Input', '3.3.2': 'Labels or Instructions', '4.1.2': 'Name, Role, Value' };
const loc = (i) => (i.url ? i.url + (i.selector ? ' › ' + i.selector : '') : i.relPath + ':' + i.line + ':' + i.column);

// ---------------------------------------------------------------- console
function consoleFormat(res, { color = process.stdout.isTTY } = {}) {
  const c = (code, s) => (color ? '\x1b[' + code + 'm' + s + '\x1b[0m' : s);
  const out = [];
  let last = '';
  res.issues.forEach((i) => {
    const where = i.url || i.relPath;
    if (where !== last) { out.push('', c('4', where)); last = where; }
    const sev = i.severity === 'error' ? c('31', 'error  ') : i.severity === 'warning' ? c('33', 'warning') : c('36', 'note   ');
    out.push('  ' + c('2', (i.url ? (i.selector || '').slice(0, 40) : i.line + ':' + i.column).padEnd(i.url ? 40 : 8)) + ' ' + sev + ' ' + i.message + '  ' + c('2', i.ruleId + ' · WCAG ' + i.wcag) + (i.baselineState === 'unchanged' ? c('2', ' (baseline)') : ''));
  });
  const s = res.summary;
  out.push('');
  out.push(c('1', (s.failed ? '✖ ' : '✔ ') + s.total + ' accessibility issue' + (s.total === 1 ? '' : 's')) + ' (' + s.errors + ' errors, ' + s.warnings + ' warnings) in ' + s.files + ' file' + (s.files === 1 ? '' : 's') + (s.pages ? ' and ' + s.pages + ' page' + (s.pages === 1 ? '' : 's') : '') + ' · WCAG 2.2 ' + s.level);
  if (s.new !== null) out.push('  Baseline: ' + s.new + ' new, ' + s.fixedSinceBaseline + ' fixed since baseline');
  if (s.pageErrors) out.push(c('31', '  ' + s.pageErrors + ' page(s) could not be loaded'));
  out.push(s.failed ? c('31', '  Failing: ' + s.counted + ' counted issue(s) > allowed ' + s.threshold + ' (failOn: ' + s.failOn + ')' + (s.pageErrors ? ' or page load errors' : '')) : c('32', '  Passing (failOn: ' + s.failOn + ', allowed: ' + s.threshold + ')'));
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- JSON
function jsonFormat(res) {
  return JSON.stringify({ tool: res.tool, summary: res.summary, files: res.files, pages: res.pages,
    issues: res.issues.map((i) => ({ ruleId: i.ruleId, severity: i.severity, wcag: i.wcag, wcagLevel: i.wcagLevel, message: i.message, file: i.url ? undefined : i.relPath, url: i.url, line: i.url ? undefined : i.line, column: i.url ? undefined : i.column, selector: i.selector, snippet: i.snippet, fingerprint: i.fingerprint, baselineState: i.baselineState, data: i.data, helpUri: i.helpUri })) }, null, 2) + '\n';
}

// ---------------------------------------------------------------- SARIF 2.1.0
function sarifFormat(res) {
  const ruleIds = [...new Set(res.rules.map((r) => r.id).concat(res.issues.map((i) => i.ruleId)))];
  const meta = Object.fromEntries(res.rules.map((r) => [r.id, r]));
  res.issues.forEach((i) => { if (!meta[i.ruleId]) meta[i.ruleId] = { id: i.ruleId, title: i.title || i.ruleId, wcag: i.wcag, level: i.wcagLevel, severity: i.severity }; });
  const rules = ruleIds.map((id) => {
    const r = meta[id];
    return {
      id, name: id.replace(/(^|-)(\w)/g, (m, d, ch) => ch.toUpperCase()),
      shortDescription: { text: r.title || id },
      fullDescription: { text: (r.title || id) + ' (WCAG ' + r.wcag + ', Level ' + r.level + ')' },
      helpUri: res.issues.find((i) => i.ruleId === id)?.helpUri || 'https://www.w3.org/WAI/WCAG22/quickref/',
      help: { text: 'See WCAG 2.2 success criterion ' + r.wcag + '.', markdown: '[WCAG 2.2 · ' + r.wcag + '](' + (res.issues.find((i) => i.ruleId === id)?.helpUri || 'https://www.w3.org/WAI/WCAG22/quickref/') + ')' },
      defaultConfiguration: { level: LEVEL[r.severity === 'warn' ? 'warning' : r.severity] || 'warning' },
      properties: { tags: ['accessibility', 'a11y', 'wcag22', 'wcag' + String(r.wcag).replace(/\./g, ''), 'level-' + String(r.level).toLowerCase()], precision: 'high', 'problem.severity': r.severity === 'error' ? 'error' : 'warning' }
    };
  });
  const results = res.issues.map((i) => {
    const r = {
      ruleId: i.ruleId, ruleIndex: ruleIds.indexOf(i.ruleId), level: LEVEL[i.severity] || 'warning',
      message: { text: i.message + ' (WCAG ' + i.wcag + ')' },
      locations: [i.url ? {
        physicalLocation: { artifactLocation: { uri: i.url }, region: { startLine: 1, startColumn: 1 } },
        logicalLocations: i.selector ? [{ fullyQualifiedName: i.selector, kind: 'element' }] : undefined
      } : {
        physicalLocation: { artifactLocation: { uri: i.relPath, uriBaseId: '%SRCROOT%' }, region: { startLine: i.line, startColumn: i.column, snippet: { text: i.snippet || '' } } }
      }],
      partialFingerprints: { 'clearsight/v1': i.fingerprint },
      properties: { wcag: i.wcag, wcagLevel: i.wcagLevel }
    };
    if (i.baselineState) r.baselineState = i.baselineState;
    return r;
  });
  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'Clearsight', semanticVersion: res.tool.version, version: res.tool.version, informationUri: 'https://www.w3.org/WAI/WCAG22/quickref/', rules } },
      originalUriBaseIds: { '%SRCROOT%': { uri: 'file://' + res.cwd.replace(/\\/g, '/').replace(/\/?$/, '/') } },
      results,
      invocations: [{ executionSuccessful: true, endTimeUtc: new Date().toISOString() }],
      properties: { summary: res.summary }
    }]
  }, null, 2) + '\n';
}

// ---------------------------------------------------------------- JUnit XML
function junitFormat(res) {
  const groups = new Map();
  res.files.forEach((f) => groups.set(f, []));
  (res.pages || []).forEach((p) => groups.set(p.url, []));
  res.issues.forEach((i) => { const k = i.url || i.relPath; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  const suites = [...groups.entries()].map(([name, list]) => {
    const failing = list.filter((i) => i.severity === 'error' && i.baselineState !== 'unchanged');
    const cases = list.length ? list.map((i) => {
      const nm = esc(i.ruleId + ' @ ' + (i.url ? i.selector : 'L' + i.line + ':' + i.column));
      const isFail = i.severity === 'error' && i.baselineState !== 'unchanged';
      const body = esc(i.message + '\nWCAG ' + i.wcag + ' (' + i.wcagLevel + ')\n' + loc(i) + '\n' + (i.snippet || '') + '\n' + (i.helpUri || ''));
      return '    <testcase classname="' + esc('clearsight.' + i.ruleId) + '" name="' + nm + '" file="' + esc(i.url || i.relPath) + '"' + (i.url ? '' : ' line="' + i.line + '"') + '>' +
        (isFail ? '\n      <failure type="' + esc(i.ruleId) + '" message="' + esc(i.message) + '">' + body + '</failure>\n    ' : '\n      <system-out>' + esc('[' + i.severity + (i.baselineState === 'unchanged' ? ', baseline' : '') + '] ') + body + '</system-out>\n    ') + '</testcase>';
    }).join('\n') : '    <testcase classname="clearsight" name="' + esc(name) + ' has no accessibility issues" file="' + esc(name) + '"/>';
    return '  <testsuite name="' + esc(name) + '" tests="' + Math.max(1, list.length) + '" failures="' + failing.length + '" errors="0" skipped="0">\n' + cases + '\n  </testsuite>';
  });
  const tests = [...groups.values()].reduce((n, l) => n + Math.max(1, l.length), 0);
  const failures = res.issues.filter((i) => i.severity === 'error' && i.baselineState !== 'unchanged').length;
  return '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="Clearsight accessibility (WCAG 2.2 ' + res.summary.level + ')" tests="' + tests + '" failures="' + failures + '" errors="0">\n' + suites.join('\n') + '\n</testsuites>\n';
}

// ---------------------------------------------------------------- Markdown (PR comment / step summary)
function markdownFormat(res, env = process.env) {
  const s = res.summary;
  const blob = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_SHA ? env.GITHUB_SERVER_URL + '/' + env.GITHUB_REPOSITORY + '/blob/' + env.GITHUB_SHA + '/' : null;
  const link = (i) => i.url ? '[' + i.url + '](' + i.url + ') `' + (i.selector || '') + '`' : blob ? '[`' + i.relPath + ':' + i.line + '`](' + blob + i.relPath + '#L' + i.line + ')' : '`' + i.relPath + ':' + i.line + '`';
  const icon = s.failed ? '❌' : s.total ? '⚠️' : '✅';
  const out = ['<!-- clearsight-report -->', '## ' + icon + ' Clearsight accessibility report', '',
    '**' + s.total + '** issue' + (s.total === 1 ? '' : 's') + ' · **' + s.errors + '** errors · **' + s.warnings + '** warnings · WCAG 2.2 **' + s.level + '** · ' + s.files + ' files' + (s.pages ? ' · ' + s.pages + ' pages' : '')];
  if (s.new !== null) out.push('', '🆕 **' + s.new + '** new since baseline · ✅ **' + s.fixedSinceBaseline + '** fixed');
  out.push('', s.failed ? '> **Build failed:** ' + s.counted + ' counted issue(s), ' + s.threshold + ' allowed (`failOn: ' + s.failOn + '`).' : '> Build passes accessibility gate (`failOn: ' + s.failOn + '`, allowed: ' + s.threshold + ').');
  if (res.issues.length) {
    const by = {};
    res.issues.forEach((i) => { const k = i.wcag; (by[k] = by[k] || { title: SC[k] || i.title, level: i.wcagLevel, e: 0, w: 0 }); i.severity === 'error' ? by[k].e++ : by[k].w++; });
    out.push('', '### By WCAG criterion', '', '| Criterion | Level | Errors | Warnings |', '|---|---|---:|---:|');
    Object.keys(by).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).forEach((k) => out.push('| ' + k + ' ' + by[k].title + ' | ' + by[k].level + ' | ' + by[k].e + ' | ' + by[k].w + ' |'));
    const top = res.issues.filter((i) => i.baselineState !== 'unchanged').slice(0, 50);
    out.push('', '### Issues' + (res.issues.length > top.length ? ' (first ' + top.length + ')' : ''), '', '| | Where | Rule | Problem |', '|---|---|---|---|');
    top.forEach((i) => out.push('| ' + (i.severity === 'error' ? '🔴' : i.severity === 'warning' ? '🟠' : '🔵') + (i.baselineState === 'new' ? ' 🆕' : '') + ' | ' + link(i) + ' | `' + i.ruleId + '` | ' + i.message.replace(/\|/g, '\\|') + ' |'));
  }
  out.push('', '<sub>Generated by clearsight-ci ' + res.tool.version + '</sub>', '');
  return out.join('\n');
}

// ---------------------------------------------------------------- GitLab Code Quality (CodeClimate JSON)
function codeclimateFormat(res) {
  return JSON.stringify(res.issues.filter((i) => !i.url).map((i) => ({
    type: 'issue', check_name: i.ruleId, description: i.message + ' (WCAG ' + i.wcag + ')', categories: ['Accessibility'],
    severity: i.severity === 'error' ? 'major' : i.severity === 'warning' ? 'minor' : 'info',
    fingerprint: crypto.createHash('md5').update(i.fingerprint).digest('hex'),
    location: { path: i.relPath, lines: { begin: i.line } }
  })), null, 2) + '\n';
}

// ---------------------------------------------------------------- GitHub workflow commands (inline PR annotations without SARIF upload)
function githubFormat(res) {
  const e = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const p = (s) => e(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  return res.issues.filter((i) => i.baselineState !== 'unchanged').map((i) => {
    const cmd = i.severity === 'error' ? 'error' : i.severity === 'warning' ? 'warning' : 'notice';
    return i.url ? '::' + cmd + ' title=' + p('Clearsight ' + i.ruleId + ' (WCAG ' + i.wcag + ')') + '::' + e(i.url + ' ' + (i.selector || '') + ': ' + i.message)
      : '::' + cmd + ' file=' + p(i.relPath) + ',line=' + i.line + ',col=' + i.column + ',title=' + p('Clearsight ' + i.ruleId + ' (WCAG ' + i.wcag + ')') + '::' + e(i.message);
  }).join('\n') + (res.issues.length ? '\n' : '');
}

const FORMATTERS = { console: consoleFormat, json: jsonFormat, sarif: sarifFormat, junit: junitFormat, markdown: markdownFormat, codeclimate: codeclimateFormat, github: githubFormat };
const EXT = { json: 'clearsight.json', sarif: 'clearsight.sarif', junit: 'clearsight-junit.xml', markdown: 'clearsight.md', codeclimate: 'gl-code-quality-report.json', github: 'clearsight-github.txt', console: 'clearsight.txt' };
module.exports = { FORMATTERS, EXT };
