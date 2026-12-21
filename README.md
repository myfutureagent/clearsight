# Clearsight

Accessibility toolkit: a Figma plugin, a browser extension and a CI/CD check.

This repository holds the Clearsight website (`site/`) and runs **clearsight-ci** on every pull request (`.github/workflows/accessibility.yml`):

- Inline annotations on changed files (GitHub code scanning via SARIF)
- A summary on the workflow run, and a comment on the pull request
- The check fails when a pull request adds new accessibility errors

Run it locally:

```bash
node tools/clearsight-ci/bin/clearsight-ci.js site
```
