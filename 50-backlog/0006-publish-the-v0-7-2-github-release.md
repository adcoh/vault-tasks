---
title: Publish the v0.7.2 GitHub release
status: open
priority: medium
tags:
  - release
  - security
created: 2026-12-20
source: "#41"
---
# Publish the v0.7.2 GitHub release

`main` is at 0.7.2 (`445b5a4`, merged in #41), but the GitHub release that triggers
`publish.yml` was never created, so npm and PyPI still serve 0.7.1. Cloud sessions
can't create releases, so this needs the owner's terminal or the GitHub UI.

Release `fb356e8` (#42), not the version-bump commit `445b5a4`: #42 merged after the bump
and added its entries to the 0.7.2 section of `CHANGELOG.md`.

0.7.2 ships #42 (`vt serve`, `[backend] type = "http"`, `vt import` / `vt export`, the
`TaskBackend` interface) and #40:

- API keys go only to the provider's host, loopback, or `VT_EMBEDDING_TRUSTED_HOSTS`.
  This stops a committed `.vault-tasks.toml` from sending a secret elsewhere during
  `vt search --mode semantic|hybrid`.
- `[__proto__]` in config is ignored (it could switch on flags such as auto-commit).
- A corrupt counter no longer creates an invisible `0NaN-…` task.
- Timestamp ids don't collide within one second.
- `--` ends the flags.

Run from any directory:

```zsh
gh release create v0.7.2 --repo adcoh/vault-tasks \
  --target fb356e8af05c7c2c5b95823d5164fabc2673bb34 --title v0.7.2 \
  --notes "$(gh api 'repos/adcoh/vault-tasks/contents/CHANGELOG.md?ref=fb356e8' \
      -H 'Accept: application/vnd.github.raw' \
    | awk '/^## 0.7.2/{f=1;next} /^## 0.7.1/{f=0} f')"
```

Then, before moving any pin, check both registries. `publish-npm` and `publish-pypi` are
independent jobs in `publish.yml`, so one can fail while the other succeeds:

- [ ] npm: `npm view vault-tasks version` prints `0.7.2`.
- [ ] PyPI: `curl -s https://pypi.org/pypi/vault-tasks/json | jq -r .info.version` prints
      `0.7.2`. If it still prints `0.7.1`, re-run the `publish-pypi` job in the release's
      Publish run and check again. second-brain installs `vt` from PyPI.
- [ ] Move the pins from 0.7.1 to 0.7.2 in bioform-vault (`.claude/settings.json`,
      `oncall-poll-inbox.yml`, `oncall-triage.yml`) and second-brain
      (`.claude/hooks/session-start.sh`). sayag uses `^0.7.1` and picks it up on its next
      lockfile refresh.

Not urgent for sayag, bioform-vault or second-brain: none of them sets
`embedding_endpoint` or `embedding_api_key_env`. The secret fix matters most for
strangers who run `vt` in repos they cloned.
