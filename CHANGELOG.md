# Changelog

All notable changes to this project will be documented here.

## Unreleased

### Added

- **`vt serve` and `[backend] type = "http"`: one shared backlog for many
  machines and agents.** `vt serve` holds a vault's tasks behind a bearer
  token (`$VT_SERVER_TOKEN`); clients set `[backend] type = "http"` and a
  `url`, and every command works against the server. A claim is atomic across
  clients. `vt import` moves a local backlog in, `vt export` writes a git
  snapshot back. Stdlib only, no new dependency. The token is sent only to
  localhost or a host in `$VT_SERVER_TRUSTED_HOSTS`.
- **`TaskBackend`: plug in another task store.** `TaskStore` now runs every
  query over a seven-method backend interface, exported with the shipped
  `FileTaskBackend` and `HttpTaskBackend`; `new TaskStore(config, backend)`
  takes your own (an issue tracker, a database).

### Changed

- `vt new` and `vt import` reserve a task id with `backlog/.id-<id>.lock` while
  they check it is free and write the file, so two processes can't create two
  tasks with one id.
- `loadRecent` picks the most recently *created* tasks by id. It sorted full
  paths, so with `includeArchived` archived tasks always counted as newest.

### Security

- **API keys go only to trusted hosts.** A committed `.vault-tasks.toml`
  controls both `embedding_endpoint` and `embedding_api_key_env`, so a cloned
  repo could make `vt search --mode semantic` send any environment variable
  (e.g. `GITHUB_TOKEN`) to its own server. vt now sends a key only to the
  provider's default host or to loopback; any other host must be listed in
  `VT_EMBEDDING_TRUSTED_HOSTS`, which only your environment can set.
- **`[__proto__]` in `.vault-tasks.toml` no longer reaches
  `Object.prototype`.** It could switch on flags for every command (e.g.
  `commit = true` made each `vt new` run `git commit`). Section and key names
  `__proto__`, `constructor` and `prototype` are ignored.

### Fixed

- A counter file whose `nextId` isn't a positive integer created
  `0NaN-<slug>.md`, which no command could see. It is now ignored and the next
  id comes from the files on disk.
- `strategy = "timestamp"`: two tasks created in the same second got the same
  id. `vt new` now waits for the next second when the id is taken.
- `--` ends the flags, so `vt new -- "-5 degrees fix"` works.

## 0.7.1

### Fixed

- **`npm i vault-tasks` no longer installs `@huggingface/transformers`.** It
  was an `optionalDependency`, which npm installs by default, so every
  consumer pulled in `sharp`, `tar` and `onnxruntime-node`, and with them
  known vulnerabilities that dependency scanners flag. It is now an optional
  peer dependency, installed only when a project adds it
  (`npm i -g @huggingface/transformers@^3` next to a global `vt`, or without
  `-g` in a project). `embedding_provider = "transformers"`
  works as before once it is installed; without it, `vt search --mode
  semantic` says what to install.

## 0.7.0

### Added

- **Sub-tasks, blocking links and a frontier query** (#35). Optional
  frontmatter fields `parent`, `blocked_by` and `assignee`; files without them
  are unchanged and nothing is written for them when empty.
  - `vt new --parent <id> --blocked-by <id,id>`; `vt edit --parent`,
    `--add-blocked-by`, `--remove-blocked-by`. Ids resolve across the backlog
    and archive and are stored canonically.
  - `vt claim <id> [--as <name>]` sets `assignee` and `in-progress`, and
    refuses a task someone else claimed.
  - `vt list --parent <id>` (children, creation order) and
    `vt list --frontier <id>` (open, unclaimed children whose blockers are all
    closed or archived).
  - `vt show` lists children and blockers; `--json` on `list` and `show`.
  - `vt lint` gains a `tasks` check: unknown ids, blocking cycles, open
    children of a closed parent. The `SUMMARY:` line ends with `tasks:N`.
  - Library: `TaskStore#children`, `#frontier`, `#claim`, `#links`,
    `#isClosed`; `Task` gains `parent`, `blockedBy`, `assignee`.
- `vt show` now prints an archived task instead of refusing (it is read-only).
- Task writes (`update`, `claim`, `vt archive`) take an exclusive `<task>.md.lock`, so
  concurrent agents can't overwrite each other; a writer that finds it held fails with
  a retry message.

### Changed

- **`vt search` defaults to BM25.** Recall@5 on the paraphrase eval
  (`evals/retrieval/`): keyword 0.0, BM25 0.868. BM25 is offline and needs no
  setup; `semantic`/`hybrid` (1.0 / 0.972) stay opt-in via `--mode` because they
  need an embedding engine. Substring matching is still `--mode keyword`.
  `--like <id>` no longer needs `--mode`. The library's `searchTasks()` default
  is unchanged (`keyword`).

### Fixed

- **Frontmatter round trip** (found by the new seeded property test,
  `src/tests/roundtrip.property.test.ts`):
  - an empty-string list item (`tags: [""]`) was written as a bare `  - ` and
    read back as the scalar `"-"`;
  - a value containing U+2028/U+2029 failed the key regex and the whole key
    was silently dropped on the next save;
  - leading/trailing tab, NBSP, BOM or other `String#trim` whitespace was
    stripped (only plain spaces forced quoting);
  - a trailing `\r` in a value was lost (`\r` is now quoted and escaped);
  - a double-converted `\r\r\n` line ending lost one `\r` per save instead of
    normalising once.
- **Windows: config path containment.** A `[paths]` dir on another drive
  (`D:/x`) or a UNC share passed the "must be inside the vault root" check,
  because `relative()` returns an absolute path there instead of `..`. A dir
  literally named `..notes` was wrongly rejected on every OS.
- **Windows: skill placeholders.** `vt install-skills` substituted
  `{{backlog_dir}}` etc. with backslash paths; they are now `/`-separated.
- **Windows: `npm test`.** The test glob was not expanded by `cmd.exe` and
  Node 20 does not glob `--test` args; tests now run via `scripts/run-tests.mjs`.

### Added

- **Retrieval eval** (`npm run eval:retrieval`): 53 labelled paraphrase
  queries over a 60-task synthetic fixture vault, reporting recall@1/@5 and
  MRR per search mode. Baseline: BM25 recall@5 0.868, in-process MiniLM
  semantic 1.000. CI fails if BM25 recall@5 drops more than 0.02 below
  `evals/retrieval/baseline.json`.

### Changed

- CI runs build and tests on `ubuntu-latest`, `windows-latest` and
  `macos-latest` (Node 20 and 22).

## 0.6.0

### Added

- **Semantic & hybrid search.** `vt search --mode semantic` ranks tasks by
  embedding cosine similarity; `vt search --mode hybrid` fuses BM25 and
  semantic rankings with Reciprocal Rank Fusion. Both work with the positional
  keyword and with `--like <id>`. `keyword` and `bm25` stay fully offline.
- **Local-first embeddings, no API key.** The default engine talks to a local
  [Ollama](https://ollama.com) server (`nomic-embed-text`); no task text leaves
  the machine. `mxbai-embed-large` and `all-minilm` are documented presets, and
  any model string is accepted. Configure under `[search]` in
  `.vault-tasks.toml`.
- **Pluggable providers.** `ollama` (default), `lmstudio`/`llamacpp`/
  `openai-compatible` (local OpenAI-shaped servers), opt-in cloud (`openai`,
  `voyage`, `gemini`), and an opt-in **in-process** engine
  (`transformers`) backed by the `@huggingface/transformers`
  `optionalDependency` — loaded via dynamic `import()` only when selected, so a
  default install still pulls zero runtime dependencies.
- **On-disk embedding cache** at `<vault>/.vault-tasks/embeddings.json`: only
  new or changed tasks are re-embedded; a provider/model change invalidates it.
- **Library exports**: `VectorIndex`, `EmbedCache`, `createEmbedder`,
  `Embedder`, `EMBEDDING_PROVIDERS`, and the `semantic`/`hybrid` `SearchMode`s.
- **`collectLinks`** collects wikilinks and markdown links together, each
  tagged with a new `kind: "wiki" | "md"` field on `WikiLink`. `mdLinkTarget`
  is exported for callers that need the href → target conversion alone.
  `collectWikilinks` keeps its exact previous contract as a wikilink-only view.

  The human report still renders every broken target in `[[target]]` form.
  That is deliberate: downstream gates parse that shape, and the resolution key
  is identical either way.

### Fixed

- **`vt lint` now resolves inline markdown links**, not just wikilinks. A
  `[text](./note.md)` link previously went uncollected, which meant broken
  markdown links were never reported *and* a note whose only inbound link was
  a markdown link was falsely reported as an ORPHAN (or a STALE reference).
  The gate that exists to catch link rot was reporting green on exactly the
  breakage it guards. Matters now that tools which write markdown links —
  OpenKnowledge among them — are editing wikilink-convention vaults.

  External URLs, protocol-relative hrefs, bare anchors, non-`.md` targets, and
  paths that climb out of the vault root are all ignored. Targets percent-decode,
  drop their `#anchor`, and resolve relative to the source file's directory, so
  they feed the existing resolver unchanged. Verified against a 430-file vault:
  one genuinely broken relative link surfaced that every prior run had missed.

### Security

- Cloud API keys are read only from a named environment variable
  (`embedding_api_key_env`); the key value is never stored in config or written
  to disk. The embedding cache validates every vector (finite numbers, expected
  dimensions) on load — no unsafe casts on disk or wire data — and writes
  atomically inside the vault root.

## 0.5.1

### Fixed (CI / release plumbing only — no user-facing code changes)

- **npm publish via Trusted Publishing.** v0.5.0 was published successfully
  to PyPI but never made it to npm: the legacy `NPM_TOKEN`-based publish job
  hit `npm error 404 - PUT https://registry.npmjs.org/vault-tasks` (npm's
  catch-all for invalid bearer auth on writes). The publish workflow now
  drops `NODE_AUTH_TOKEN` and uses npm Trusted Publishing — the same
  OIDC token GitHub already mints for provenance also authenticates the
  publisher, mirroring the PyPI Trusted Publishing path. No more
  long-lived secret to rotate. ([#18](https://github.com/adcoh/vault-tasks/pull/18))
- **Build artifact retention bumped 1 → 7 days.** Recovering from a
  failed publish via "Re-run failed jobs" >24 hours later used to fail
  on artifact download because the build's tarball had expired. Seven
  days gives a reasonable recovery window without bloating storage.

### Notes

- 0.5.1 is functionally identical to 0.5.0 for library and CLI users. The
  npm `latest` tag will jump 0.4.0 → 0.5.1 (the 0.5.0 entry was never
  published there). PyPI users see 0.4.0 → 0.5.0 → 0.5.1.

## 0.5.0

### Added

- **Optional BM25 ranked search.** New `vault-tasks/search` subpath export
  ships a zero-dependency, in-memory BM25 index alongside a Unicode-aware
  tokenizer (`tokenize`, `BM25Index`, `searchTasks`, `similarTasks`). The
  main `vault-tasks` import is unchanged — the BM25 code is parse-cost-free
  unless you reach for it.
- **`vt search --mode bm25`.** Ranks results by BM25 score across title
  (weighted), tags, and body. Falls back to legacy substring matching when
  `--mode` is omitted, so the default behavior is byte-identical to 0.4.x.
- **`vt search --like <id>`.** Finds tasks similar to a given task (works
  on archived tasks via the new read-only `TaskStore.findIncludingArchive`).
  Requires `--mode bm25`.
- **`vt search --limit N`.** Caps the result set across both keyword and
  bm25 modes. In keyword mode the cap is applied *after* the priority sort,
  so the highest-priority matches are always preserved.
- **`store.search()` now matches tags** as well as title and body, so the
  CLI's keyword scope agrees with the BM25 mode's scope. ([#15](https://github.com/adcoh/vault-tasks/pull/15))

### Fixed

- **Prototype-chain crash on hand-edited statuses.** A task with
  `status: constructor` (or `toString`, `__proto__`, `hasOwnProperty`)
  previously crashed every `vt list` / `vt search` with a `TypeError`
  because the `STATUS_DISPLAY` lookup fell through to an inherited
  prototype function. The lookup now uses `Object.hasOwn` and the fallback
  routes through display sanitization.
- **ANSI / control-character / newline injection via task fields.** A
  malicious title (e.g. `\x1b[31mPWNED\x1b[0m` or `real\n0099 ... FORGED`)
  used to recolor terminals or forge fake table rows. All task-field
  interpolations in `formatTaskTable`, `formatStaleTable`,
  `formatSearchHits`, and CLI error messages now strip C0/C1 control bytes
  and collapse `\r\n\t` to spaces.
- **Strict numeric validation for `--limit` and `--days`.** `parseInt`
  silently accepted trailing garbage (`5abc` → 5), fractional values
  (`2.5` → 2), and overflow (`99999999999999999999`). The new
  `parsePositiveIntFlag` requires a bare positive `Number.isSafeInteger`.
  The library `resolveLimit` is aligned via the same predicate.
- **`main().catch` no longer prints literal `undefined`.** Non-Error
  rejections (`throw 'string'`, `Promise.reject()`, plain-object throws)
  now surface a coerced diagnostic via a typed `errorMessage(err)` helper.
- **Unbounded memory on hostile task bodies.** A multi-megabyte task body
  could OOM every `vt search` invocation because the BM25 index was
  rebuilt per call with no document-size cap. The constructor now caps
  each document at 2 MB of source text and 100 k tokens. A 3 MB body
  indexes cleanly under a 512 MB Node heap.
- **Keyword-mode `--limit` no longer drops high-priority matches.** The
  CLI used to slice in filename order before sorting by priority, silently
  excluding higher-priority matches in later files. Sort-then-slice is
  now the order in both the CLI command and the library API.
- **Library / CLI default-mode alignment.** Both surfaces default to
  `keyword` mode; the library keyword path now priority-sorts and
  matches tags, mirroring the CLI exactly.
- **`SearchMode` type narrowed to `'keyword' | 'bm25'`.** The earlier
  `'semantic' | 'hybrid'` members were not implemented and threw at
  runtime; they now fail at compile time. An `assertExhaustive(x: never)`
  guards future mode additions.
- **Silent `--like` + positional discard.** `vt search auth --like 0042
  --mode bm25` previously dropped `auth` without warning. The combination
  is now rejected with an actionable error; empty `--like` values are
  also rejected up front.
- **Dead BM25 guards removed.** The unreachable `if (idf <= 0)` and
  `if (score > 0)` branches (the smoothed IDF is strictly positive) used
  to mask the contract; they would have silently dropped valid contributions
  if a future maintainer reverted to an unsmoothed formula.

## 0.4.0

### Added

- **pip / uv installation.** `vault-tasks` is now distributed as a Python
  wheel (`py3-none-any`, ~125 KB) alongside the existing npm package, so it
  can be pinned in `pyproject.toml` / `uv.lock` as a dev dependency. The
  wheel bundles the same compiled JS and templates as the npm build; a
  Python entry point locates `node` on PATH and execs the CLI. Errors
  with exit 127 and an actionable message if Node.js isn't installed.
  ([#8](https://github.com/adcoh/vault-tasks/pull/8))
- **`vt new` body content from CLI.** Three new input shapes for supplying
  a real markdown body at creation time instead of the auto-generated
  `# {title}` placeholder: `--body "text"` for inline strings,
  `--body-file <path>` to read from disk, and `--body -` to read from stdin.

### Fixed

- **Argument parsing crash on missing flag values.** `vt new T --priority`
  (and similar value-bearing flags supplied without a value) used to crash
  because the boolean fallback was passed into `.toLowerCase()`. Now
  errors cleanly with a helpful message.
- **Folded-scalar frontmatter values are no longer silently truncated.**
  A YAML plain-style scalar that wrapped across an indented continuation
  line (e.g. `title:` followed by `  recording session`) used to lose
  everything after the first line on parse — and any subsequent `vt edit`
  / `vt done` / `vt start` etc. would write the truncated value back to
  disk. Continuation lines are now joined onto the parent key with a
  single space, matching YAML's standard folding rule. ([#9](https://github.com/adcoh/vault-tasks/issues/9))
- **Extra frontmatter fields no longer drift to the top of the block on
  write.** Custom keys outside the known-keys set (e.g. `oncall_fix_kind`,
  bespoke Obsidian properties) are now emitted *after* the standard
  fields, eliminating diff noise on every save.
- **Zero-indent block-list items are no longer silently dropped.** Tag
  lists written at column 0 (`tags:\n- audio\n- voice-control`, the style
  Obsidian and the reproducer in #9 both use) used to fall through every
  regex branch in the parser and disappear, leaving `tags` as an empty
  array. A subsequent `vt done` / `vt edit --priority …` would then
  serialize the empty array back to disk, deleting the user's tags.
- **Hyphen-prefixed scalar continuations are no longer misparsed as
  list items.** A folded scalar whose continuation line starts with `-`
  (e.g. `title: Foo\n  - bar`) used to flip the string into a single-item
  array `["bar"]`, dropping the first line. The list-item branch is now
  guarded so it only fires when the current key is expecting a list.

## 0.3.0

### Added

- **`vt lint`** — read-only audit of an Obsidian-style vault. Detects
  broken wikilinks (with frequency aggregation and "did you mean?"
  suggestions), orphan evergreens, stale references, and convention drift
  on evergreens. Completes the Maintain pillar of the LLM-Wiki pattern
  alongside `vt new` (Compile) and `vt stale`/`vt archive`.

  Resolution is Obsidian-correct: case-insensitive,
  whitespace/hyphen/underscore/colon-agnostic, resolves against filename
  stem, full path, `title:` frontmatter, and `aliases:`. Path-form
  (`[[10-areas/foo/CONTEXT]]`) and partial-tail (`[[parenting/CONTEXT]]`)
  targets work. `|alias` and `#anchor` suffixes are stripped before
  resolution.

  CLI flags: `--only <check>`, `--scope <dir>`, `--json`, `--quiet`,
  `--no-suggestions`. Exit codes: `0` clean, `1` issues, `2` config/I-O
  error.

  Per-file opt-outs via flat frontmatter keys: `lint_orphan_ok`,
  `lint_stale_ok`, `lint_drift_ok`.

  Configurable in `.vault-tasks.toml` under `[lint]` and
  `[lint.evergreen_conventions]`.

- **`/lint` skill template** installed by `vt install-skills --install`.
  Wraps the CLI for a Claude Code conversation: presents findings,
  suggests next actions, never auto-edits.

- Library API: `lintVault`, `buildIndex`, `resolveTarget`,
  `collectWikilinks`, `findBrokenLinks`, `findOrphanEvergreens`,
  `findStaleReferences`, `findEvergreenDrift`, `attachSuggestions`,
  `computeLeverageFixes`, plus the `LintReport` / `LintOptions` /
  `WikiLink` / `VaultFile` types.

## 0.2.0

### Breaking — library API

- **`Task.id` type changed from `number` → `string`.** All ID strategies now
  return strings (sequential, timestamp, ULID). Library consumers iterating
  task IDs must drop arithmetic on `task.id` (`task.id + 1`,
  `Math.max(...tasks.map(t => t.id))` no longer behaves as expected).
  Use `parseInt(task.id, 10)` if you need numeric comparison on a sequential
  vault.

### Breaking — defaults (CLI)

- **Default ID strategy is now `ulid`** for new vaults. ULIDs are
  collision-proof, lexicographically sortable, and require no counter file.
- **Existing 0.1.x vaults are auto-detected as sequential** and will keep
  producing `NNNN-*.md` filenames. The detection runs whether or not a
  `.vault-tasks.toml` is present:
  - No config file + existing `NNNN-*.md` files → sequential (with inferred
    pad width).
  - Config file with no explicit `[id] strategy` + existing `NNNN-*.md` files
    → sequential (with inferred pad width).
  - Empty vault → ULID.
- **No data migration is performed.** Existing files are never renamed.
- **Switching strategies is non-destructive.** Setting `[id] strategy = "ulid"`
  in an existing sequential vault will keep all existing `NNNN-*` files
  readable, findable, and listable. New tasks will get ULID filenames; the
  vault becomes a mix. Lookup (`vt done 12`, `vt done 01HYX…`) handles both
  formats. The orphaned `.vault-tasks-counter.json` can be deleted by hand.

### Added

- Fuzzy duplicate detection on `vt new` via trigram Dice similarity.
  Configurable via `[task] dedupe_threshold` (0..1, default 0.5) and
  `[task] dedupe_scan_limit` (most-recent N tasks scanned, default 500).
  Suppress with `--no-dedupe`.
- ULID prefix lookup: `vt done 01HYX` matches by ID prefix (≥ 4 chars).
- `[id] strategy` is validated against the enum at config load time; typos
  produce an actionable error naming the config file path.
- Public exports: `generateUlid`, `isValidUlid`, `decodeTime`,
  `parseTaskIdFromFilename`.

### Fixed

- Boolean CLI flags now correctly handle `--flag=value` form
  (`--no-dedupe=true`, `--commit=false`). Previously the value was stored as
  a string and the boolean check silently fell through.
- `vt done 01` (or any short purely-digit identifier) on a ULID-only vault
  now reports "No task matching" instead of silently editing an arbitrary
  ULID task whose ID happens to start with `01`.
- Strict task-file recognition: files like `notes-about-x.md` or `README.md`
  in the backlog directory are no longer treated as tasks. ULIDs containing
  Crockford ambiguity characters (I/L/O) are rejected.
- Atomic `.gitignore` creation in `vt init` (no TOCTOU; never overwrites an
  existing `.gitignore`).
- Diacritic folding in similarity normalization. `"café résumé"` and
  `"cafe resume"` now compare as identical.
- ULID monotonic overflow no longer throws; bumps to next millisecond and
  reseeds. Clock rewind (NTP step-back) no longer regresses the ID stream.
- Ambiguous ID-match errors include next-step guidance (use more characters
  or full filename).

## 0.1.0

Initial release.
