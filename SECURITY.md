# Security Policy

## Reporting a vulnerability

Please report security issues **privately** via
[GitHub private vulnerability reporting](https://github.com/edrayel/opencode-shared-browser/security/advisories/new)
("Report a vulnerability" on the Security tab). Do not open a public issue,
and do not paste credentials, cookies, tokens, or profile contents into any
report — describe the failure mode instead.

You can expect: acknowledgement within a few days, a fix or a mitigation plan
in the next release, and credit in the release notes unless you prefer to
remain anonymous.

## Supported versions

Only the latest release tag (and `main`) receive security fixes. There is no
backport branch; pin a tag if you need reproducibility.

| Version | Supported |
|---|---|
| `main` / latest tag | ✅ |
| Older tags | ❌ |

## Threat model (read this before trusting the guard)

This project exists to let several opencode instances share **one Chrome
holding real sign-ins**. That profile, its cookies, and its storage are a
single shared bucket for every attached instance — every instance can act as
you. Use a dedicated Chrome profile, never your daily one.

The browser-guard plugin is a **tool-call filter, not a sandbox**:

- It denies `browser_close`, last-tab and foreign-tab closes, obvious
  close spellings in `browser_run_code_unsafe` / `browser_evaluate`, and
  shell commands that stop/kill the shared Chrome.
- Determined in-page JavaScript or an indirect shell command can still find
  another route. That is a known, documented residual risk — reports of
  *new* bypass spellings are welcome via the private channel above.
- Sessions run with `--pure` (plugins disabled) skip the guard entirely,
  though the wrapper's `--shared-browser-context` flag still makes
  Playwright itself refuse `browser_close` there.
- The guard only sees calls made through opencode/kilo tool hooks. It does
  not (and cannot) stop you, the OS user, from closing the window, killing
  the process, or reading the profile from disk.

If your threat model requires hard isolation between instances, do not share
one browser — run separate profiles/browsers per instance instead.
