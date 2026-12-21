'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanSource, run, globToRegExp, loadConfig, DEFAULT_CONFIG, RULES } = require('../src');
const { FORMATTERS } = require('../src/formatters');
const { main } = require('../bin/clearsight-ci');
const color = require('../src/color');
const { validateSarif } = require('./sarif-validate');

const FIX = path.join(__dirname, 'fixtures');
const cfg = (o) => Object.assign({}, DEFAULT_CONFIG, { rules: {} }, o || {});
const scan = (src, file = 'x.html', o) => scanSource(src, file, cfg(o));
const ids = (issues) => issues.map((i) => i.ruleId);

function tmpProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csci-'));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
  return dir;
}
function io(cwd, env = {}) {
  let out = '', err = '';
  return { cwd, env, stdout: { write: (s) => { out += s; }, isTTY: false }, stderr: { write: (s) => { err += s; } }, get out() { return out; }, get err() { return err; } };
}

describe('rules', () => {
  test('change-of-context-on-input (3.2.2): navigating/submitting on change is flagged; UI-only handlers and Go buttons pass', () => {
    const r = (src, f) => ids(scan(src, f)).filter((x) => x === 'change-of-context-on-input');
    // W3C "before" demo pattern
    assert.equal(r('<select aria-label="Quick menu" onchange="location.href = this.value;"><option>a</option></select>').length, 1);
    assert.equal(r('<select aria-label="m" onChange={(e) => window.location.href = e.target.value}></select>', 'x.jsx').length, 1);
    assert.equal(r('<label>Paid <input type="radio" onchange="this.form.submit()"></label>').length, 1);
    assert.equal(r('<template><select aria-label="m" @change="window.open(url)"></select></template>', 'x.vue').length, 1);
    assert.equal(r('<select aria-label="m" onchange="location.assign(this.value)"></select>').length, 1);
    assert.equal(r('<select aria-label="m" onchange="setFilter(this.value)"></select>').length, 0, 'UI-only update');
    assert.equal(r('<select aria-label="m" onchange="if (location.href == x) y()"></select>').length, 0, 'comparison, not navigation');
    assert.equal(r('<form><select aria-label="m" onchange="location.href=this.value"></select><button>Go</button></form>').length, 0, 'Go button present');
    assert.equal(r('<div><select aria-label="m" onchange="location.href=this.value"></select><input type="submit" value="Go"></div>').length, 0, 'submit in same container');
    assert.equal(r('<select aria-label="m" onChange={handleChange}></select>', 'x.jsx').length, 0, 'named handler: unknown, not guessed');
    assert.equal(r('<input type="submit" onclick="this.form.submit()">').length, 0, 'buttons are exempt');
    const issue = scan('<select aria-label="m" onchange="location.href=this.value"></select>')[0];
    assert.equal(issue.wcag, '3.2.2'); assert.equal(issue.severity, 'error'); assert.match(issue.message, /Go button/);
  });

  test('img-alt: missing alt (html, jsx, vue, next/image); alt="" and dynamic alt pass', () => {
    assert.deepEqual(ids(scan('<img src="a.png">')), ['img-alt']);
    assert.deepEqual(ids(scan('<img src="a.png" alt="">')), []);
    assert.deepEqual(ids(scan('<img src={a} alt={b} />', 'x.jsx')), []);
    assert.deepEqual(ids(scan('<img src={a} {...p} />', 'x.jsx')), [], 'spread may carry alt');
    assert.deepEqual(ids(scan('<template><img :src="a" :alt="b"></template>', 'x.vue')), []);
    assert.deepEqual(ids(scan('<Image src="/l.svg" width={1} height={1} />', 'x.tsx')), ['img-alt']);
    assert.deepEqual(ids(scan('<img src="a.png" role="presentation">')), []);
  });
  test('img-alt-quality: filename, "image of", generic', () => {
    assert.equal(scan('<img alt="IMG_1234.jpg" src="x">')[0].ruleId, 'img-alt-quality');
    assert.match(scan('<img alt="Picture of a cat" src="x">')[0].message, /image of/);
    assert.match(scan('<img alt="logo" src="x">')[0].message, /generic/);
    assert.deepEqual(scan('<img alt="Two cats asleep on a sofa" src="x">'), []);
  });
  test('click-events-have-key-events: div/span with click handler', () => {
    assert.deepEqual(ids(scan('<div onclick="x()">Go</div>')), ['click-events-have-key-events']);
    assert.deepEqual(ids(scan('<div onClick={go}>Go</div>', 'x.jsx')), ['click-events-have-key-events']);
    assert.deepEqual(ids(scan('<template><span @click="go">Go</span></template>', 'x.vue')), ['click-events-have-key-events']);
    assert.deepEqual(ids(scan('<div role="button" tabIndex={0} onClick={go} onKeyDown={k}>Go</div>', 'x.jsx')), []);
    assert.deepEqual(ids(scan('<button onClick={go}>Go</button>', 'x.jsx')), []);
  });
  test('tabindex-positive', () => {
    assert.deepEqual(ids(scan('<span tabindex="3">x</span>')), ['tabindex-positive']);
    assert.deepEqual(ids(scan('<span tabIndex={2}>x</span>', 'x.jsx')), ['tabindex-positive']);
    assert.deepEqual(ids(scan('<span tabindex="0">x</span><span tabindex="-1">y</span>')), []);
  });
  test('label: placeholder-only, unlabelled, for/htmlFor, wrapping label, aria-label, hidden', () => {
    assert.match(scan('<input placeholder="Email">')[0].message, /placeholder/);
    assert.deepEqual(ids(scan('<select></select>')), ['label']);
    assert.deepEqual(ids(scan('<label for="a">A</label><input id="a">')), []);
    assert.deepEqual(ids(scan('<label htmlFor="a">A</label><input id="a" />', 'x.jsx')), []);
    assert.deepEqual(ids(scan('<label>A <input></label>')), []);
    assert.deepEqual(ids(scan('<input aria-label="Search">')), []);
    assert.deepEqual(ids(scan('<input type="hidden"><input type="submit">')), []);
  });
  test('control-has-name: empty buttons/links; dynamic & aria-label pass', () => {
    assert.deepEqual(ids(scan('<button></button><a href="/x"></a>')), ['control-has-name', 'control-has-name']);
    assert.deepEqual(ids(scan('<button>{t("save")}</button>', 'x.jsx')), []);
    assert.deepEqual(ids(scan('<button>{"Save"}</button>', 'x.jsx')), []);
    assert.deepEqual(ids(scan('<a href="/p" aria-label="Profile"><Icon /></a>', 'x.jsx')), []);
    assert.deepEqual(ids(scan('<a href="/p"><img src="p.png" alt="Profile"></a>')), []);
    assert.deepEqual(ids(scan('<button><svg aria-hidden="true"></svg></button>')), ['control-has-name']);
    assert.deepEqual(ids(scan('<template><button>{{ label }}</button></template>', 'x.vue')), []);
  });
  test('link-text-vague', () => {
    assert.deepEqual(ids(scan('<a href="/m">Read more</a><a href="/n">click here</a>')), ['link-text-vague', 'link-text-vague']);
    assert.deepEqual(ids(scan('<a href="/m">Read more about pricing</a>')), []);
  });
  test('html-lang and document-title', () => {
    assert.deepEqual(ids(scan('<html><head><title>T</title></head></html>')), ['html-lang']);
    assert.deepEqual(ids(scan('<html lang="en"><head></head></html>')), ['document-title']);
    assert.deepEqual(ids(scan('<html lang="en"><head><title>Home</title></head></html>')), []);
  });
  test('heading-order and empty-heading', () => {
    assert.deepEqual(ids(scan('<h1>A</h1><h3>B</h3>')), ['heading-order']);
    assert.deepEqual(ids(scan('<h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2>')), []);
    assert.deepEqual(ids(scan('<h2></h2>')), ['empty-heading']);
    assert.deepEqual(ids(scan('<h2>{title}</h2>', 'x.jsx')), []);
  });
  test('media-autoplay', () => {
    assert.deepEqual(ids(scan('<video autoplay src="a"></video><audio autoplay src="b"></audio>')), ['media-autoplay', 'media-autoplay']);
    assert.deepEqual(ids(scan('<video autoplay muted src="a"></video>')), []);
  });
  test('aria-hidden-focus and frame-title', () => {
    assert.deepEqual(ids(scan('<div aria-hidden="true"><a href="/x">x</a></div>')), ['aria-hidden-focus']);
    assert.deepEqual(ids(scan('<div aria-hidden="true"><a href="/x" tabindex="-1">x</a></div>')), []);
    assert.deepEqual(ids(scan('<iframe src="/m"></iframe>')), ['frame-title']);
    assert.deepEqual(ids(scan('<iframe src="/m" title="Map"></iframe>')), []);
  });
  test('inline-contrast: CSS strings and JSX style objects, large text, AAA', () => {
    const r = scan('<p style="color:#aaa;background:#fff">x</p>');
    assert.equal(r[0].ruleId, 'inline-contrast'); assert.equal(r[0].data.ratio, 2.32);
    assert.equal(scan("<p style={{ color: '#999999', backgroundColor: '#ffffff' }}>x</p>", 'x.jsx')[0].data.ratio, 2.85);
    assert.deepEqual(scan('<p style="color:#767676;background:#ffffff">x</p>'), [], '4.54 passes AA');
    assert.equal(scan('<p style="color:#767676;background:#ffffff">x</p>', 'x.html', { level: 'AAA' }).length, 1, 'fails AAA');
    assert.deepEqual(scan('<p style="color:#949494;background:#ffffff;font-size:24px">x</p>'), [], 'large text 3:1');
    assert.deepEqual(scan('<p style="color:white;background-color:black">x</p>'), [], 'named colours');
  });
  test('parser ignores comments, scripts, template strings, comparisons and generics', () => {
    assert.deepEqual(scan('<!-- <img src=x> --><script>if(a<b){x("<img src=y>")}</script>'), []);
    assert.deepEqual(scan('const T = <T,>(a: T) => a; if (x < y) {}; const s = `<img src=z>`;', 'x.tsx'), []);
    assert.deepEqual(scan('{/* <img src="x" /> */}', 'x.jsx'), []);
    assert.deepEqual(ids(scan('{items.map((i) => <img key={i} src={i} />)}', 'x.jsx')), ['img-alt'], 'JSX inside expressions is parsed');
    const r = scan('<p>\n\n  <img src="x">\n</p>');
    assert.equal(r[0].line, 3); assert.equal(r[0].column, 3);
  });
  test('inline disable comments', () => {
    assert.deepEqual(scan('<!-- clearsight-disable-next-line img-alt -->\n<img src="x">'), []);
    assert.deepEqual(scan('{/* clearsight-disable-next-line */}\n<img src="x" />', 'x.jsx'), []);
    assert.equal(scan('<!-- clearsight-disable-next-line label -->\n<img src="x">').length, 1, 'only the named rule');
  });
  test('rule severities configurable and rules can be turned off', () => {
    assert.equal(scan('<img src="x">', 'x.html', { rules: { 'img-alt': 'warning' } })[0].severity, 'warning');
    assert.deepEqual(scan('<img src="x">', 'x.html', { rules: { 'img-alt': 'off' } }), []);
  });
  test('every rule has metadata and at least one test above', () => {
    const src = fs.readFileSync(__filename, 'utf8');
    RULES.forEach((r) => { assert.ok(r.wcag && r.level && r.title && r.severity, r.id); assert.ok(src.includes(r.id), 'rule tested: ' + r.id); });
  });
});

describe('colour', () => {
  test('WCAG reference values', () => {
    const p = color.parse;
    assert.equal(color.contrast(p('#000'), p('#fff')).toFixed(2), '21.00');
    assert.equal(color.contrast(p('#767676'), p('#fff')).toFixed(2), '4.54');
    assert.equal(color.toHex(color.blend(p('rgba(0,0,0,.5)'), p('#fff'))), '#808080');
  });
});

describe('globbing & config', () => {
  test('glob subset', () => {
    assert.ok(globToRegExp('**/*.{jsx,tsx}').test('src/a/b.tsx'));
    assert.ok(globToRegExp('**/*.html').test('index.html'));
    assert.ok(globToRegExp('**/node_modules/**').test('a/node_modules/x/y.html'));
    assert.ok(!globToRegExp('src/*.vue').test('src/a/b.vue'));
  });
  test('config file, package.json field and validation', () => {
    const d1 = tmpProject({ '.clearsightrc.json': JSON.stringify({ level: 'AAA', rules: { 'img-alt': 'off' } }) });
    assert.equal(loadConfig(d1).level, 'AAA');
    const d2 = tmpProject({ 'package.json': JSON.stringify({ clearsight: { failOn: 'warning' } }) });
    assert.equal(loadConfig(d2).failOn, 'warning');
    const d3 = tmpProject({ '.clearsightrc.json': '{"level":"A"}' });
    assert.throws(() => loadConfig(d3), /AA/);
  });
  test('ignore globs skip folders', async () => {
    const d = tmpProject({ 'src/a.html': '<img src=x>', 'dist/b.html': '<img src=y>', 'node_modules/c/d.html': '<img src=z>', 'legacy/e.html': '<img src=w>', '.clearsightrc.json': JSON.stringify({ ignore: ['legacy/**', '**/dist/**'] }) });
    const r = await run({ cwd: d, log: () => {} });
    assert.deepEqual(r.files, ['src/a.html']);
  });
});

describe('gate, baseline and exit codes', () => {
  test('exit 1 on errors, 0 when clean, 2 on bad usage', async () => {
    const bad = io(path.join(FIX, 'bad'));
    assert.equal(await main([], bad), 1);
    assert.match(bad.out, /accessibility issues/);
    assert.equal(await main([], io(path.join(FIX, 'clean'))), 0);
    assert.equal(await main(['--format', 'pdf'], io(FIX)), 2);
    assert.equal(await main(['--level', 'A'], io(FIX)), 2);
  });
  test('failOn warning / none and maxIssues threshold', async () => {
    const d = tmpProject({ 'a.html': '<html lang="en"><head><title>T</title></head><body><a href="/x">Read more</a></body></html>' });
    assert.equal(await main([], io(d)), 0, 'warnings only → pass by default');
    assert.equal(await main(['--fail-on', 'warning'], io(d)), 1);
    assert.equal(await main(['--fail-on', 'warning', '--max-issues', '1'], io(d)), 0);
    const e = tmpProject({ 'a.html': '<img src=x>' });
    assert.equal(await main(['--fail-on', 'none'], io(e)), 0);
  });
  test('baseline: accept existing issues, fail only on new ones, report fixed', async () => {
    const d = tmpProject({ 'a.html': '<html lang="en"><head><title>T</title></head><body><img src="old.png">\n</body></html>' });
    assert.equal(await main(['--baseline', '.cs-baseline.json', '--update-baseline'], io(d)), 0);
    const bl = JSON.parse(fs.readFileSync(path.join(d, '.cs-baseline.json'), 'utf8'));
    assert.equal(bl.fingerprints.length, 1);
    assert.equal(await main(['--baseline', '.cs-baseline.json'], io(d)), 0, 'unchanged issue passes');
    // shift lines: fingerprint must survive line moves
    fs.writeFileSync(path.join(d, 'a.html'), '<html lang="en"><head><title>T</title></head><body>\n\n\n<img src="old.png">\n</body></html>');
    assert.equal(await main(['--baseline', '.cs-baseline.json'], io(d)), 0, 'moving code does not create a new issue');
    fs.appendFileSync(path.join(d, 'a.html'), '<img src="new.png">');
    const t = io(d);
    assert.equal(await main(['--baseline', '.cs-baseline.json', '--format', 'json'], t), 1, 'new issue fails');
    const j = JSON.parse(t.out);
    assert.deepEqual(j.issues.map((i) => i.baselineState).sort(), ['new', 'unchanged']);
    assert.equal(j.summary.new, 1);
    fs.writeFileSync(path.join(d, 'a.html'), '<html lang="en"><head><title>T</title></head><body></body></html>');
    const t2 = io(d); await main(['--baseline', '.cs-baseline.json', '--format', 'json'], t2);
    assert.equal(JSON.parse(t2.out).summary.fixedSinceBaseline, 1);
  });
});

describe('output formats', () => {
  let res;
  test('setup', async () => { res = await run({ cwd: path.join(FIX, 'bad'), log: () => {} }); assert.ok(res.issues.length > 20); });

  test('JSON', () => {
    const j = JSON.parse(FORMATTERS.json(res));
    assert.equal(j.issues.length, res.issues.length);
    assert.ok(j.issues.every((i) => i.ruleId && i.wcag && i.file && i.line && i.fingerprint));
    assert.equal(j.summary.errors + j.summary.warnings + j.summary.notes, j.summary.total);
  });

  test('SARIF 2.1.0 structure (GitHub code scanning requirements)', () => {
    const s = JSON.parse(FORMATTERS.sarif(res));
    validateSarif(s);
    const run0 = s.runs[0];
    assert.equal(run0.results.length, res.issues.length);
    const r0 = run0.results[0];
    assert.equal(run0.tool.driver.rules[r0.ruleIndex].id, r0.ruleId, 'ruleIndex points at the right rule');
    assert.ok(run0.tool.driver.rules.every((r) => r.properties.tags.includes('accessibility') && r.helpUri.startsWith('https://www.w3.org/')));
    assert.ok(run0.results.every((r) => !r.locations[0].physicalLocation.artifactLocation.uri.startsWith('/')), 'relative URIs');
  });

  test('JUnit XML', () => {
    const x = FORMATTERS.junit(res);
    assert.match(x, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<testsuites /);
    const failures = (x.match(/<failure /g) || []).length;
    assert.equal(failures, res.summary.errors);
    assert.equal((x.match(/<testsuite /g) || []).length, 3, 'one suite per file');
    assert.ok(!/[<>]\s*"/.test(x.replace(/<[^>]+>/g, '')), 'text content escaped');
    assert.equal((x.match(/<testcase /g) || []).length, (x.match(/<\/testcase>/g) || []).length + (x.match(/<testcase [^>]*\/>/g) || []).length);
    // well-formedness: every opened element closes
    const opens = (x.match(/<(testsuites|testsuite|failure|system-out)\b/g) || []).length;
    const closes = (x.match(/<\/(testsuites|testsuite|failure|system-out)>/g) || []).length;
    assert.equal(opens, closes);
  });

  test('Markdown with GitHub blob links and WCAG table', () => {
    const md = FORMATTERS.markdown(res, { GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'acme/shop', GITHUB_SHA: 'abc123' });
    assert.match(md, /^<!-- clearsight-report -->/);
    assert.match(md, /\| 1\.1\.1 Non-text Content \| A \| \d+ \| \d+ \|/);
    assert.match(md, /\[`Card\.jsx:7`\]\(https:\/\/github\.com\/acme\/shop\/blob\/abc123\/Card\.jsx#L7\)/);
    assert.match(FORMATTERS.markdown(res, {}), /`Card\.jsx:7`/);
  });

  test('GitLab Code Quality (CodeClimate)', () => {
    const c = JSON.parse(FORMATTERS.codeclimate(res));
    assert.equal(c.length, res.issues.length);
    assert.ok(c.every((i) => i.type === 'issue' && i.check_name && i.fingerprint.length === 32 && i.location.path && i.location.lines.begin >= 1 && ['major', 'minor', 'info'].includes(i.severity)));
  });

  test('GitHub workflow annotations', () => {
    const g = FORMATTERS.github(res).trim().split('\n');
    assert.equal(g.length, res.issues.length);
    assert.match(g[0], /^::(error|warning) file=Card\.jsx,line=\d+,col=\d+,title=Clearsight /);
  });

  test('console', () => {
    const c = FORMATTERS.console(res, { color: false });
    assert.match(c, /Card\.jsx\n {2}6:5 +error/);
    assert.match(c, /✖ \d+ accessibility issues/);
  });

  test('--out-dir writes every format; --summary appends to GITHUB_STEP_SUMMARY', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'csout-'));
    const summary = path.join(out, 'step-summary.md');
    const t = io(path.join(FIX, 'bad'), { GITHUB_STEP_SUMMARY: summary });
    await main(['--format', 'json,sarif,junit,markdown,codeclimate,github', '--out-dir', out, '--summary'], t);
    ['clearsight.json', 'clearsight.sarif', 'clearsight-junit.xml', 'clearsight.md', 'gl-code-quality-report.json', 'clearsight-github.txt'].forEach((f) => assert.ok(fs.statSync(path.join(out, f)).size > 100, f));
    assert.match(fs.readFileSync(summary, 'utf8'), /Clearsight accessibility report/);
  });
});


test('control-has-name: icon-only component buttons are flagged (QA false negative)', () => {
  const jsx = 'export const A = () => (<div>\n<button type="button"><XIcon /></button>\n<button aria-label="Close"><XIcon /></button>\n<button><Trans>Save</Trans></button>\n<a href="/c"><CartIcon /> {count}</a>\n</div>);';
  const r = scan(jsx, 'a.tsx').filter((i) => i.ruleId === 'control-has-name');
  assert.strictEqual(r.length, 1, 'only the unlabeled icon button: ' + JSON.stringify(r.map((x) => x.message)));
  assert.match(r[0].message, /XIcon/);
  const vue = '<template><button @click="f"><heart-icon /></button><button @click="f"><HeartIcon />{{ label }}</button></template>';
  const v = scan(vue, 'c.vue').filter((i) => i.ruleId === 'control-has-name');
  assert.strictEqual(v.length, 1, 'kebab-case icon component flagged; dynamic label not');
});
