'use strict';
// Live-page mode: real headless Chromium via Playwright (skipped when Playwright isn't installed).
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { main } = require('../bin/clearsight-ci');
const { validateSarif } = require('./sarif-validate');
let hasPw = true; try { require.resolve('playwright'); } catch (e) { hasPw = false; }

test('audits a live URL and merges results into SARIF/JUnit/Markdown', { skip: !hasPw && 'playwright not installed' }, async () => {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'live.html'));
  const srv = http.createServer((q, r) => { r.writeHead(q.url === '/' ? 200 : 404, { 'content-type': 'text/html' }); r.end(q.url === '/' ? html : ''); }).listen(0);
  const url = 'http://127.0.0.1:' + srv.address().port + '/';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cslive-'));
  let out = '', err = '';
  const io = { cwd: dir, env: {}, stdout: { write: (s) => { out += s; }, isTTY: false }, stderr: { write: (s) => { err += s; } } };
  try {
    const code = await main(['--url', url, '--format', 'json,sarif,junit,markdown', '--out-dir', 'reports'], io);
    assert.equal(code, 1, 'violations fail the build');
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'reports/clearsight.json'), 'utf8'));
    const rules = new Set(j.issues.map((i) => i.ruleId));
    ['color-contrast', 'image-alt', 'link-name', 'button-name', 'target-size', 'label-placeholder-only', 'heading-order', 'html-lang', 'landmark-main', 'media-autoplay'].forEach((r) => assert.ok(rules.has(r), 'live rule ' + r));
    assert.ok(j.issues.every((i) => i.url === url && i.selector));
    assert.equal(j.pages[0].url, url);
    const sarif = JSON.parse(fs.readFileSync(path.join(dir, 'reports/clearsight.sarif'), 'utf8'));
    validateSarif(sarif);
    assert.ok(sarif.runs[0].results.some((r) => r.locations[0].logicalLocations), 'CSS selector carried as logical location');
    assert.match(fs.readFileSync(path.join(dir, 'reports/clearsight-junit.xml'), 'utf8'), new RegExp('<testsuite name="' + url.replace(/[.]/g, '\\.')));
    assert.match(fs.readFileSync(path.join(dir, 'reports/clearsight.md'), 'utf8'), /1\.4\.3 Contrast/);
    console.log('   live: ' + j.issues.length + ' issues across ' + rules.size + ' rules');
  } finally { srv.close(); }
});

test('graceful message when Playwright is missing', async () => {
  const { run } = require('../src/index.js');
  const logs = [];
  const r = await run({ cwd: os.tmpdir(), skipFiles: true, urls: ['http://example.invalid'], log: (m) => logs.push(m),
    loadPlaywright: () => { const e = new Error("Cannot find module 'playwright'"); e.code = 'MODULE_NOT_FOUND'; throw e; } });
  assert.ok(r.liveSkipped);
  assert.match(logs.join('\n'), /Playwright is not installed/);
  assert.equal(r.summary.failed, false, 'skipping live scan does not fail the build on its own');
});

test('a URL that fails to load fails the build (unless allowPageErrors)', { skip: !hasPw && 'playwright not installed' }, async () => {
  const { run } = require('../src/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cserr-'));
  const r = await run({ cwd: dir, skipFiles: true, urls: ['http://127.0.0.1:9/'], log: () => {} });
  assert.equal(r.summary.pageErrors, 1); assert.equal(r.summary.failed, true);
  fs.writeFileSync(path.join(dir, '.clearsightrc.json'), '{"allowPageErrors": true}');
  const r2 = await run({ cwd: dir, skipFiles: true, urls: ['http://127.0.0.1:9/'], log: () => {} });
  assert.equal(r2.summary.failed, false);
});
