## What

<!-- One or two sentences: what changes and why. Link the issue it addresses. -->

## Why

<!-- The failure mode or drift being addressed. -->

## Verification

- [ ] `bash -n` + `shellcheck -S warning` clean on touched shell scripts
- [ ] `node --check bin/_osb-config.mjs` clean (if touched)
- [ ] Guard bundles: `bun build plugins/browser-guard.ts --target=bun --outfile=/dev/null`
- [ ] Browser suite run: `./test/run.sh` (note the pass count, or why it could not run)
- [ ] Docs updated if behaviour, config, or environment variables changed

## Notes for reviewers

<!-- Anything reviewers should look at first, or known residual risk. -->
