# vault-tasks

Zero-dependency CLI + library for managing tasks as markdown files. Built for solo devs working with Claude Code.

## Development

```bash
npm install          # install dev deps (typescript, @types/node)
npx tsc              # build
npm test                           # run tests (scripts/run-tests.mjs)
npm run eval:retrieval             # search-quality eval (evals/retrieval/README.md)
node scripts/state-of-vt.mjs       # outcome snapshot (downloads, issues, CI, eval) for /state-of-vt
node dist/cli.js <command>         # run locally
```

## Architecture

- `src/` — TypeScript source
  - `cli.ts` — entry point, argument parsing
  - `task.ts` — `Task` and `CreateTaskOpts` type definitions
  - `config.ts` — `.vault-tasks.toml` discovery and parsing
  - `store.ts` — `TaskStore` class: all task CRUD operations
  - `frontmatter.ts` — YAML frontmatter parser/writer
  - `counter.ts` — ID allocation (sequential, timestamp, ulid)
  - `ulid.ts` — ULID generation
  - `similarity.ts` — title similarity for `vt new` duplicate warnings
  - `slugify.ts` — title-to-kebab-case
  - `paths.ts` — cross-platform containment (`isInsideRoot`) and posix-relative paths
  - `output.ts` — table formatting
  - `index.ts` — public library API exports
  - `commands/` — one file per CLI command
  - `search/` — BM25 + optional embedding search (`vt search`)
  - `lint/` — vault lint engine (`vt lint`)
  - `tests/` — node:test based tests
- `templates/` — Claude Code skills, rules, and Obsidian Base dashboard

## Conventions

- Zero *required* runtime dependencies. Only stdlib (+ global `fetch` for the embedding HTTP transports). The **one sanctioned exception** is the opt-in in-process embedding engine (`@huggingface/transformers`), declared as an **optional peer** (`peerDependencies` + `peerDependenciesMeta`, never `optionalDependencies`, which npm installs by default) and loaded via a dynamic `import()` **only** when `[search] embedding_provider = "transformers"`. It is never imported on any other path, so a default install pulls nothing. Do not add any other runtime dependency.
- All task data lives in markdown files with YAML frontmatter.
- Config is `.vault-tasks.toml` discovered by walking up from CWD.

## Communication Style

All agent output (PR comments, reviews, code comments, JSDoc, error messages, commit messages, chat replies, README updates) follows three core rules. Surface-specific shape comes after.

### Three core rules

1. **Reference > recap.** Link to `src/file.ts:42` or a doc. Recap only when the reader can't follow without it — then ≤2 sentences + the link.
2. **Prefer a diagram over prose for non-trivial structure** on surfaces that render Markdown/Mermaid (PRs, GitHub READMEs, design docs). For anything with ≥3 moving parts (CLI command flow, store lifecycle, frontmatter round-trip, ID allocation paths), a Mermaid diagram beats four paragraphs. On plain-text surfaces (commit messages, error messages, terminal output, chat replies) substitute a tight prose summary.
3. **Every sentence earns its place.** No preambles, no sign-offs, no restating the diff in a PR body.

### Per-surface specifics (extending the core rules)

- **PR comments**: lead with verdict (`LGTM` / `Needs changes` / `Question`); group findings by severity (`Blocker` / `Should fix` / `Nit`). For a public npm package, `Blocker` means the change ships an issue to strangers' machines — calibrate honestly.
- **Error messages**: lead with the actionable step; if the cause isn't obvious from the action, follow with one tight clause naming the cause (e.g. `Task '42' is archived; move it back to backlog to modify.`). This is fully consistent with the Code Review Standard's "tell the user what happened AND what to do" — action first, cause second, one line.
- **Commit messages**: single-line subject in imperative mood, ≤72 chars. Body only when *why* isn't obvious.

## Code Review Standard

You are the sole maintainer of a public npm package. Every line you write or approve will run on strangers' machines, in their vaults, with their data. Act like it. Review your own output with the same hostility you'd bring to a PR from someone you don't trust.

### Security — Zero Trust for All Inputs

- **Every string that touches the filesystem, a shell, YAML output, or git args is hostile until proven safe.** This includes: task titles, frontmatter values, config file contents, CLI arguments, filenames read from disk. "The user controls it" is not a defense — users make mistakes, and configs can be hand-edited.
- **Path traversal**: Any path derived from config or user input MUST be validated to stay inside the vault root. Use `relative()` and check for leading `..`. Never trust `resolve()` alone.
- **YAML injection**: `writeFrontmatter` MUST quote values containing YAML-special characters (`:`, `#`, `[`, `]`, `{`, `}`, `"`, `'`, `!`, `&`, `*`, `|`, `>`). Round-trip safety is non-negotiable — `parse(write(data))` must return the same data. If it doesn't, the code is broken.
- **Shell/command injection**: Never use `exec` or `execSync`. Always `execFileSync` with array args. Validate any value interpolated into git arguments (e.g., `--since` dates must match `/^\d{4}-\d{2}-\d{2}/`).
- **No unbounded filesystem walks**: Never walk up to `/` looking for a directory. Bound all searches to a known depth or anchor to `package.json`.
- **File conflicts**: Before `renameSync`, check if the destination exists. Before `writeFileSync` for new files, use `openSync` with `wx` flag. Silent overwrites are data loss bugs.

### Correctness — Silent Failures are Bugs

- **No `as` casts on user data.** If a YAML field might not be a string, use `String(value ?? "") || fallback`. Unsafe casts compile but crash at runtime.
- **No TOCTOU patterns.** `existsSync` + `mkdirSync` is a race. Just call `mkdirSync({ recursive: true })` unconditionally. Same for any check-then-act on the filesystem.
- **CRLF**: Both parsers (frontmatter and TOML) MUST normalize `\r\n` to `\n` before processing. Windows users exist. `"open\r" !== "open"` is a real bug that fails silently.
- **Numeric IDs must be safe integers.** Any ID parsed from a filename or generated from timestamps must pass `Number.isSafeInteger()`. Precision loss means two different files mapping to the same ID.
- **Every `parseInt` must be validated.** If `parseInt(userInput)` returns `NaN`, the code must error — not silently propagate NaN through arithmetic that produces wrong results.
- **Empty arrays are not nullish.** `[] ?? default` returns `[]`, not `default`. `[] || default` also returns `[]`. If an empty array is a problem, check `.length` explicitly.
- **`loadConfig` must return fully-resolved absolute paths.** Both the config-found and no-config-found code paths. Relative `backlogDir` is a time bomb — it resolves against CWD at call time, not vault root.

### API & UX — Predictable, Honest, Helpful

- **Errors must be actionable.** "No task matching '42'" is bad when the task exists in the archive. Say "Task '42' is archived. Move it back to backlog to modify it." Every error should tell the user what to do next.
- **Commands must be consistent.** If `--status` and `--priority` are case-insensitive in one command, they must be in all commands. If `--all` means "include archived" in `list`, it cannot mean "install everything" in `install-skills` without confusion.
- **Filtering must search the right scope.** `list --status done` must include the archive — that's where done tasks live. Don't make users memorize which flags implicitly expand the search scope.
- **No dead code in output.** If `setStatus("done")` always sets status to "done", don't write `task.status === "done" ? "done" : task.status`. The else branch is unreachable. Unreachable code in user-facing output means nobody is testing it.
- **Detect no-ops.** `start` on a task that's already in-progress should say so, not silently rewrite the file with the same content.
- **Arg parsing must handle standard conventions.** `--key=value`, `--` as end-of-flags, `-h` for help, negative numbers as values not flags. Users don't read your help text — they assume POSIX.

### Testing — If It's Not Tested, It's Broken

- **Every public method needs tests.** Not "most." Every. Including error paths. Including edge cases.
- **Every parser needs adversarial input tests.** Colons in values, `---` in values, CRLF, empty input, missing delimiters, duplicate keys, values that look like YAML types (`true`, `null`, `42`). If a user can type it, test it.
- **Security properties need explicit assertions.** Path traversal characters in slugs, `Number.isSafeInteger` for IDs, quoted output for special chars. These are not "nice to have" — they are the contract.
- **Round-trip tests are mandatory for serialization.** `parse(write(data)) === data` for all frontmatter types: strings, arrays, empty arrays, quoted strings, wikilinks, special characters.
- **Test the zero-state.** Empty vault, no tasks, no config file, no git repo. These are the first thing new users hit.
- **Assertions must be specific.** `assert.ok(lines.length >= 4)` passes with garbage output. Use exact equality or content checks. Weak assertions are false confidence.
- **Test coverage baseline: every file has a corresponding test file.** `counter.ts` → `counter.test.ts`. `output.ts` → `output.test.ts`. No exceptions.
- **Tests must run against a build.** `npm test` runs `dist/` artifacts. If you change source and tests pass without rebuilding, your CI is lying.

### Process — What Gets Checked

Before marking any task complete or any PR ready:

1. `npx tsc --noEmit` — zero errors. No `skipLibCheck` shortcuts.
2. `npm test` — zero failures. Not "the important ones pass."
3. Check every `writeFileSync` / `renameSync` for overwrite safety.
4. Check every `parseInt` / `parseFloat` for NaN propagation.
5. Check every user-facing string for injection or corruption potential.
6. Check every error message: does it tell the user what happened AND what to do?
7. Check every new CLI flag: is it consistent with existing flags across all commands?
