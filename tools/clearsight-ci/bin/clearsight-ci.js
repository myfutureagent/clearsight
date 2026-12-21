#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run, VERSION, RULES } = require('../src');
const { FORMATTERS, EXT } = require('../src/formatters');

const HELP = `clearsight-ci ${VERSION} — accessibility checks for CI/CD (WCAG 2.2)

Usage: clearsight-ci [paths...] [options]

  paths                      Files or folders to scan (default: current folder)
  --url <url>                Also audit a live page in headless Chromium (repeatable; needs Playwright)
  --format <list>            console,json,sarif,junit,markdown,codeclimate,github  (default: console)
  --out-dir <dir>            Write each format to a file in this folder (default: print)
  --output <file>            Write a single format to this file
  --level <AA|AAA>           Conformance level (default from config, else AA)
  --fail-on <error|warning|none>  Which severities fail the build (default: error)
  --max-issues <n>           Allowed number of failing issues before exit 1 (default: 0)
  --baseline <file>          Only NEW issues (not in this file) fail the build
  --update-baseline          Accept all current issues into the baseline file and exit 0
  --config <file>            Config file (default: .clearsightrc.json or package.json "clearsight")
  --summary                  Append the Markdown report to $GITHUB_STEP_SUMMARY when set
  --list-rules               Show all rules
  -q, --quiet                Only print the summary line
  -h, --help / -v, --version

Exit codes: 0 pass · 1 accessibility gate failed · 2 usage or runtime error
`;

function parseArgs(argv) {
  const o = { targets: [], urls: [], formats: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (i + 1 >= argv.length) throw new Error(a + ' needs a value'); return argv[++i]; };
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a === '--url') o.urls.push(next());
    else if (a === '--format' || a === '-f') o.formats.push(...next().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--out-dir') o.outDir = next();
    else if (a === '--output' || a === '-o') o.output = next();
    else if (a === '--level') o.level = next().toUpperCase();
    else if (a === '--fail-on') o.failOn = next();
    else if (a === '--max-issues') o.maxIssues = parseInt(next(), 10);
    else if (a === '--baseline') o.baseline = next();
    else if (a === '--update-baseline') o.updateBaseline = true;
    else if (a === '--config' || a === '-c') o.config = next();
    else if (a === '--summary') o.summary = true;
    else if (a === '--list-rules') o.listRules = true;
    else if (a === '-q' || a === '--quiet') o.quiet = true;
    else if (a.startsWith('-')) throw new Error('Unknown option ' + a);
    else o.targets.push(a);
  }
  if (o.level && !['AA', 'AAA'].includes(o.level)) throw new Error('--level must be AA or AAA');
  if (o.failOn && !['error', 'warning', 'none'].includes(o.failOn)) throw new Error('--fail-on must be error, warning or none');
  o.formats.forEach((f) => { if (!FORMATTERS[f]) throw new Error('Unknown format "' + f + '". Use: ' + Object.keys(FORMATTERS).join(', ')); });
  if (o.output && o.formats.length > 1) throw new Error('--output takes one format; use --out-dir for several');
  return o;
}

async function main(argv, io = { stdout: process.stdout, stderr: process.stderr, env: process.env, cwd: process.cwd() }) {
  let o;
  try { o = parseArgs(argv); } catch (e) { io.stderr.write('clearsight-ci: ' + e.message + '\n\n' + HELP); return 2; }
  if (o.help) { io.stdout.write(HELP); return 0; }
  if (o.version) { io.stdout.write(VERSION + '\n'); return 0; }
  if (o.listRules) { RULES.forEach((r) => io.stdout.write(r.id.padEnd(30) + ('WCAG ' + r.wcag + ' (' + r.level + ')').padEnd(18) + r.severity.padEnd(9) + r.title + '\n')); return 0; }
  let res;
  try {
    res = await run({ cwd: io.cwd, targets: o.targets, urls: o.urls, level: o.level, failOn: o.failOn, maxIssues: o.maxIssues, baseline: o.baseline, updateBaseline: o.updateBaseline, config: o.config, log: (m) => io.stderr.write(m + '\n') });
  } catch (e) { io.stderr.write('clearsight-ci: ' + e.message + '\n'); return 2; }

  const formats = o.formats.length ? o.formats : ['console'];
  if (o.outDir) fs.mkdirSync(path.resolve(io.cwd, o.outDir), { recursive: true });
  formats.forEach((f) => {
    const text = f === 'markdown' ? FORMATTERS.markdown(res, io.env) : f === 'console' ? FORMATTERS.console(res, { color: !!io.stdout.isTTY && !io.env.NO_COLOR }) : FORMATTERS[f](res);
    if (o.output) fs.writeFileSync(path.resolve(io.cwd, o.output), text);
    else if (o.outDir) fs.writeFileSync(path.resolve(io.cwd, o.outDir, EXT[f]), text);
    else if (!(o.quiet && f === 'console')) io.stdout.write(text);
  });
  if ((o.outDir || o.output) && !o.quiet) io.stdout.write(FORMATTERS.console(res, { color: !!io.stdout.isTTY && !io.env.NO_COLOR }));
  if (o.quiet) { const s = res.summary; io.stdout.write((s.failed ? 'FAIL' : 'PASS') + ' clearsight: ' + s.errors + ' errors, ' + s.warnings + ' warnings' + (s.new !== null ? ', ' + s.new + ' new' : '') + '\n'); }
  if ((o.summary || formats.includes('markdown')) && io.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(io.env.GITHUB_STEP_SUMMARY, FORMATTERS.markdown(res, io.env));
  return res.summary.failed ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
module.exports = { main, parseArgs };
