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

- [ ] Before publishing, the owner confirms that 0.7.2 includes #42 (`vt serve`). A published
      version can't be replaced. The command below targets `fb356e8` (#42), because #42
      merged after the version bump (`445b5a4`) and added its entries to the 0.7.2 section
      of `CHANGELOG.md`. To ship only #40, change `--target` to
      `445b5a49d831fd793d194cdec66dfc4e4d645db3` and `?ref=` to `445b5a4`, and move the #42
      entries on `main` to a later version.

As targeted, 0.7.2 ships #42 (`vt serve`, `[backend] type = "http"`, `vt import` / `vt export`, the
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

If the npm publish fails, see [[npm Trusted Publishing from GitHub Actions]].

Not urgent for sayag, bioform-vault or second-brain: none of them sets
`embedding_endpoint` or `embedding_api_key_env`. The secret fix matters most for
strangers who run `vt` in repos they cloned.
