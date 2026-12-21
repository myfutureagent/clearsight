# clearsight-ci — accessibility checks for CI/CD

Catches WCAG 2.2 problems in pull requests before they ship. It runs on Node 18+ with **zero dependencies**. Playwright is optional and only needed to audit live URLs.

```bash
node bin/clearsight-ci.js src                         # scan HTML/JSX/TSX/Vue/Svelte source
node bin/clearsight-ci.js --url https://staging.example.com   # audit a live page (needs Playwright)
node bin/clearsight-ci.js src --format sarif,junit,markdown --out-dir reports
```

## Outputs
| `--format` | Use it for |
|---|---|
| `console` (default) | Human-readable output in logs |
| `sarif` | **GitHub code scanning**: inline annotations on PRs via `github/codeql-action/upload-sarif` |
| `github` | Inline PR annotations through workflow commands, with no code-scanning setup needed |
| `junit` | Test-report widgets in GitLab, Bitbucket, Jenkins, Azure DevOps and CircleCI |
| `markdown` | PR comments and `$GITHUB_STEP_SUMMARY` (`--summary`). Links each issue to the line on GitHub |
| `codeclimate` | **GitLab Code Quality** in the Merge Request widget |
| `json` | Dashboards and your own tooling |

## Gate and exit codes
- `0` passes, `1` means the accessibility gate failed, and `2` means a usage or config error.
- `--fail-on error|warning|none` sets which severities fail the build. `--max-issues N` sets how many are allowed.
- **Baseline:** run `--baseline .clearsight-baseline.json --update-baseline` once to accept today's issues. After that, only **new** issues fail the build. Fingerprints survive code being moved around, and the report counts issues fixed since the baseline.
- A URL that fails to load fails the build, unless you set `"allowPageErrors": true`.
- To silence a single line, put `<!-- clearsight-disable-next-line img-alt -->` or `{/* clearsight-disable-next-line */}` above it.

## Config: `.clearsightrc.json`, or `"clearsight"` in package.json
See `examples/clearsightrc.example.json`. You can set the level (AA or AAA), include and ignore globs, per-rule severity or `"off"`, failOn, maxIssues, baseline, urls and allowPageErrors.

## Rules for source files (`--list-rules`)
img-alt, img-alt-quality, change-of-context-on-input (3.2.2: a field that navigates or submits on change), click-events-have-key-events, tabindex-positive, label, control-has-name, link-text-vague, html-lang, document-title, heading-order, empty-heading, media-autoplay, aria-hidden-focus, frame-title, inline-contrast (CSS `style=""` and JSX `style={{}}`).

Live-URL mode uses the same engine as the Clearsight browser extension. It adds real rendered contrast, target size, non-text contrast, landmarks, focus order and more.

## CI templates (`examples/`)
- `github/accessibility.yml`: SARIF upload, inline annotations, step summary, a PR comment that updates itself, an artifact, and the gate.
- `gitlab/.gitlab-ci.yml`: Code Quality plus JUnit in the MR widget, and an optional live-URL job using the Playwright image.
- `bitbucket/bitbucket-pipelines.yml`: JUnit in `test-reports/`.
- `pre-commit/pre-commit`: a git hook that scans staged files only. There's also `.pre-commit-hooks.yaml` for pre-commit.com.

Copy this folder into your repo at `tools/clearsight-ci`, which is what the templates expect. Alternatively, publish it to npm and use `npx clearsight-ci`.

## Tests
`npm test`. To include the live-URL tests: `NODE_PATH=<dir with playwright> npm test`.

## Limits
- Static scanning reads source code, not the rendered result. It skips values computed at runtime (it never guesses) and custom components, apart from Next.js `<Image>`. Use `--url` against a preview deployment for the full rendered check.
- Contrast in source files is only checked when both colours are set inline on the same element. Stylesheet colours are checked in live-URL mode.
