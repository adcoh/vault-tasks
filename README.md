# vault-tasks

**A backlog your AI agent can _operate_ — not just read.**

`vault-tasks` (`vt`) is a Markdown-file task manager for solo devs building with AI agents — [Claude Code](https://docs.anthropic.com/en/docs/claude-code), Codex, Cursor, Hermes, anything that runs a shell. Tasks are plain Markdown with YAML frontmatter: they live in your repo or Obsidian vault, version-control with git, and read cleanly to humans and LLMs alike. No database, no API key, no MCP server, no cloud. Zero runtime dependencies.

Your agent runs `vt new`, `vt list`, `vt lint` directly — so "triage my backlog" actually *does* something.

Every feature here exists because I hit a wall using it on real work and filed an issue against this repo. The issue tracker is a changelog of my own mistakes — go read it. — *Adam*

## Build in public

Dogfooded across real projects (400+ tasks tracked, ~190 closed); every release written by use, not a spec.

- **The story:** _"I didn't build the Agent-Ready Vault Kit. My agent did."_ — article _(coming)_
- **Done-for-you setup:** the **[Agent-Ready Vault Kit](https://agentvaultkit.gumroad.com/l/iueeo)** wraps `vt` + an opinionated Obsidian vault (PARA + zettelkasten, agent-neutral `.agent/` substrate, agent skills, a Hermes profile starter). **Pay what you want — including free.** `vt` and the Kit are both free; tip if it's useful. _(launching soon)_

## Support

`vt` is free and MIT, and stays that way. If it saves you time, you can back its development via [GitHub Sponsors](https://github.com/sponsors/adcoh) — sponsors get early access to new features and a spot on the backers list. _(sponsor tiers coming)_

## Install

```bash
npm install -g vault-tasks
```

Or use without installing:

```bash
npx vault-tasks <command>
```

Requires Node.js >= 20.

### Python projects (pip / uv)

If your project's lockfile is Python-based and you'd rather pin vault-tasks alongside your other dev dependencies:

```bash
pip install vault-tasks
# or
uv add --dev vault-tasks
```

The pip wheel is small (~100 KB) and bundles the same compiled JS that ships on npm. It still requires `node` (>= 20) on `PATH` — the wheel does not vendor a Node.js runtime.

## Quick start

```bash
# Initialize in your repo/vault root
vt init

# Create a task
vt new "Fix login redirect bug" --priority high --tags auth,bug

# See what's open
vt list

# Start working on it
vt start 1

# Mark it done (auto-archives by default)
vt done 1
```

`vt init` creates a `.vault-tasks.toml` config and a `backlog/` directory. Tasks are markdown files with ULID prefixes (e.g., `01HYX3KQPD7NG8RRGSSFQ9XNHY-fix-login-redirect-bug.md`). Sequential numeric IDs (`0001-...`) are also supported via config.

## Commands

| Command | Description |
|---|---|
| `vt new <title>` | Create a task. Options: `--priority`, `--tags`, `--source`, `--commit`, `--parent <id>`, `--blocked-by <id,id>` |
| `vt list` | List open tasks. Options: `--status`, `--priority`, `--tag`, `--all`, `--parent <id>` (children, in creation order), `--frontier <id>` (see [Sub-tasks](#sub-tasks-and-blocking)), `--json` |
| `vt search <keyword>` | Search titles, tags and body text, BM25-ranked. `--all` includes archived. `--mode bm25\|keyword\|semantic\|hybrid` (default `bm25`; `keyword` = exact substring); `--like <id>` finds similar tasks; `--limit N` caps results. See [Semantic search](#semantic-search) |
| `vt show <id>` | Print full task file, then its children and blockers with their status. `--json` for skills |
| `vt start <id>` | Set status to `in-progress` |
| `vt done <id>` | Set status to `done` (auto-archives) |
| `vt edit <id>` | Update fields: `--status`, `--priority`, `--tags`, `--parent <id>`, `--add-blocked-by <id,id>`, `--remove-blocked-by <id,id>` |
| `vt claim <id>` | Set `assignee` (`--as <name>`, default the OS user) and status `in-progress`; refuses a task someone else claimed |
| `vt stale` | List open tasks older than 14 days. `--days` to customize |
| `vt archive` | Move all completed tasks to the archive directory |
| `vt tags` | List all tags and their counts |
| `vt lint` | Audit the vault: broken wikilinks, orphan evergreens, stale refs, drift, task links (`tasks`). `--only`, `--scope`, `--json`, `--quiet`, `--no-suggestions` |
| `vt init` | Initialize config and backlog directory |
| `vt install-skills` | Install Claude Code skills and rules. `--install`, `--list`, `--update` |

Task lookup (`<id>`) accepts a ULID prefix (e.g., `vt done 01HYX`), a numeric ID for sequential vaults (e.g., `vt done 1`), or a substring match against the filename (e.g., `vt done login`).

## Task format

Each task is a markdown file with YAML frontmatter:

```markdown
---
title: "Fix login redirect bug"
status: open
priority: high
tags:
  - auth
  - bug
created: 2026-04-02
source: "[[2026-04-02 Session Log]]"
---

# Fix login redirect bug

After OAuth callback, users are redirected to `/` instead of the page they came from.
```

- **Status**: `open`, `in-progress`, `done`, `wont-do`
- **Priority**: `high`, `medium`, `low`
- **Tags**: freeform, filterable via `vt list --tag`
- **Source**: where the task was noticed (supports `[[wikilinks]]`)

- **Parent** (optional): `parent: <id>` makes this task a child of that one (a map, an epic)
- **Blocked by** (optional): `blocked_by: [<id>, ...]` — tasks that must close first
- **Assignee** (optional): `assignee: <name>`, set by `vt claim`

Extra frontmatter fields (e.g. `due`) are preserved through all operations.

## Sub-tasks and blocking

With `[id] strategy = "sequential"` (with the default ULIDs, pass the id `vt new` prints):

```bash
vt new "Ship billing" --tags map                   # 0001, the map
vt new "Schema" --parent 1                         # 0002
vt new "API" --parent 1 --blocked-by 2             # 0003
vt list --frontier 1 --json                        # → [0002]
vt claim 2 --as agent-a                            # assignee + in-progress
vt done 2                                          # archived → 0003 joins the frontier
```

**Frontier rule.** `vt list --frontier <id>` lists the children of `<id>` that
have status `open`, no `assignee`, and whose every `blocked_by` task is closed:
status `done`/`wont-do` (your `archive_statuses`) or filed in the archive. A
blocker id that names no task keeps its child blocked.

Ids are stored canonically (`0042`, or the full ULID) and resolve across the
backlog and its archive. `vt lint --only tasks` reports a `parent` or
`blocked_by` id that names no task, a blocking cycle, and an open child of a
closed parent.

## Configuration

`vt init` creates `.vault-tasks.toml` at your vault root:

```toml
[paths]
backlog_dir = "backlog"           # where task files live
archive_dir = "archive"           # relative to backlog_dir
# journal_dir = "journal"         # build logs and session notes
# projects_dir = "projects"       # project folders with CONTEXT.md
# evergreen_dir = "evergreen"     # evergreen/zettelkasten notes

[task]
# statuses = ["open", "in-progress", "done", "wont-do"]
# priorities = ["high", "medium", "low"]
# default_priority = "medium"
# default_status = "open"
# archive_statuses = ["done", "wont-do"]
# auto_archive = true

[id]
# strategy = "ulid"               # "ulid" | "sequential" | "timestamp"
# pad_width = 4                   # zero-pad width (only used with sequential)

[slugify]
# max_length = 60
```

The config file is discovered by walking up from the current directory, so it works from any subdirectory.

## Shared backlog (`vt serve`)

By default tasks are markdown files in your checkout, and their state changes
travel with git. When several machines or agents work on one backlog, that
means one agent's claim isn't visible to another until it merges. `vt serve`
holds the backlog in one place instead; every client sees the same state, and
`vt claim` is atomic: of two agents claiming one task, exactly one wins.

```mermaid
flowchart LR
  A[vt on laptop] -->|HTTPS + token| S[vt serve]
  B[vt in a cloud agent] -->|HTTPS + token| S
  S --> F[(backlog/*.md on the server)]
  F -. vt export .-> G[git snapshot]
```

On the server (any machine with Node, in a vault with the default `fs` backend):

```bash
export VT_SERVER_TOKEN=$(openssl rand -hex 32)
vt serve --port 8787                 # binds 127.0.0.1; --host 0.0.0.0 to expose
```

`vt serve` speaks plain HTTP. To reach it from other machines, put TLS in
front: a tunnel (Cloudflare Tunnel, Tailscale Funnel, ngrok), a reverse proxy,
or a platform that terminates HTTPS (Fly.io, Render). Clients refuse plain
`http://` except to localhost.

On each client:

```toml
[backend]
type = "http"
url = "https://tasks.example.com"
```

```bash
export VT_SERVER_TOKEN=...                       # the server's token
export VT_SERVER_TRUSTED_HOSTS=tasks.example.com # hosts vt may send it to
```

The token and the trusted hosts come only from your environment, never from
`.vault-tasks.toml`: a cloned repo controls that file, so it must not be able
to send your token anywhere. Every command works as before; the server checks
statuses, priorities and refs against its own config.

- `vt import` sends local task files the server doesn't have, as-is (ids and
  links survive). It never overwrites, and refuses a file whose id another
  server task already holds (renumber it first). Use it once to move a
  backlog in.
- `vt export` writes the server's tasks into the local `backlog/` and
  `archive/` for a git snapshot. It overwrites a local file only if git holds
  its current text, so an uncommitted local edit stops it instead of being
  lost. Local files the server lacks are listed, not deleted.
- With `type = "http"`: `vt new --commit` is refused (there is no local file
  to commit), and `vt stale` reads activity from the server's git history.
  If the server dies mid-write, that task's `.md.lock` file (or a
  `backlog/.id-<id>.lock`) stays behind on the server; the next write's error
  names it, so delete it there.

## Claude Code skills

vault-tasks ships with skill templates that teach Claude Code how to work with your task backlog:

```bash
vt install-skills --install
```

This installs into `.claude/skills/` and `.claude/rules/`:

| Skill | What it does |
|---|---|
| `/brief` | Pre-session briefing: open tasks, last session context, stale threads |
| `/build-log` | End-of-session log: what was built, learned, decided. Extracts tasks |
| `/weekly-review` | Consolidates journal entries, creates evergreen notes, triages backlog |
| `/task` | Quick task creation/management from within a session |
| `/lint` | Vault health check: broken wikilinks, orphans, stale refs, convention drift |

Skills reference configurable vault paths (`journal_dir`, `projects_dir`, `evergreen_dir`) which are substituted from your `.vault-tasks.toml` at install time. Customize any skill by creating a `SKILL.local.md` next to the installed `SKILL.md` -- local files are never overwritten.

An [Obsidian Bases](https://obsidian.md/blog/bases/) dashboard (`backlog.base`) is also installed for visual task management.

## Library API

vault-tasks also exports a programmatic API:

```typescript
import { loadConfig, TaskStore } from "vault-tasks";

const config = loadConfig();
const store = new TaskStore(config);

// Create
const task = store.create({ title: "My task", priority: "high", tags: ["api"] });

// Query
const all = store.loadAll();
const results = store.search("login");
const stale = store.stale(14);
const tags = store.allTags();

// Sub-tasks and blocking
const child = store.create({ title: "Step", parent: task.id, blockedBy: [] });
const ready = store.frontier(task.id); // open, unblocked, unclaimed children
store.claim(child.id, "agent-a");

// Update
store.update(task.id, { status: "done", priority: "low", tags: ["api", "shipped"] });
const blocker = store.create({ title: "Prereq" });
store.update(child.id, { addBlockedBy: [blocker.id] });
store.update(child.id, { removeBlockedBy: [blocker.id] });
store.archiveCompleted();
```

### Your own backend (issue trackers and other stores)

`TaskStore` runs every query (ref lookup, children, frontier, search, tags)
over a `TaskBackend`, which only stores tasks and makes each write atomic. To
keep tasks in another tracker, implement the seven methods in
[`src/backend.ts`](src/backend.ts) and pass it in:

```typescript
import { loadConfig, TaskStore, type TaskBackend } from "vault-tasks";

class MyTrackerBackend implements TaskBackend {
  /* list, isArchived, raw, create, update, claim, archive (+ optional activeSlugs) */
}
const store = new TaskStore(loadConfig(), new MyTrackerBackend());
```

The CLI picks only the shipped backends (`fs`, `http`) from config: loading
code named in a repo's `.vault-tasks.toml` would run that repo's code on every
`vt` call.

### Exports

- `TaskStore` -- all CRUD operations, over any `TaskBackend`
- `FileTaskBackend` / `HttpTaskBackend` -- the shipped backends (markdown
  files; a `vt serve` server); `createVtServer` -- the server itself
- `loadConfig` / `findConfigFile` -- config discovery and parsing
- `parseFrontmatter` / `writeFrontmatter` -- YAML frontmatter utilities
- `slugify` -- title to kebab-case filename
- `lintVault` -- run all lint checks; returns a `LintReport`
- Lower-level lint primitives: `buildIndex`, `resolveTarget`,
  `collectWikilinks`, `findBrokenLinks`, `findOrphanEvergreens`,
  `findStaleReferences`, `findEvergreenDrift`, `findTaskLinkIssues`, `attachSuggestions`
- Types: `Task`, `CreateTaskOpts`, `UpdateFields`, `TaskBackend`, `Config`, `LintReport`, `LintOptions`,
  `WikiLink`, `VaultFile`, `BrokenEntry`, `Suggestion`, `SearchHit`,
  `SearchMode`, `SearchOptions`

### Ranked search (`vault-tasks/search`)

A separate, zero-dependency subpath export provides BM25-ranked search and
task-to-task similarity. Imported only when needed -- the core `vault-tasks`
entry point is unaffected.

```typescript
import { TaskStore, loadConfig } from "vault-tasks";
import { searchTasks, similarTasks, BM25Index, VectorIndex, tokenize } from "vault-tasks/search";

const store = new TaskStore(loadConfig());

// Free-text query, ranked by BM25
const hits = await searchTasks(store, "auth callback", { mode: "bm25", limit: 10 });

// Vector similarity (uses the configured embedding engine)
const semantic = await searchTasks(store, "login flow", { mode: "semantic" });

// Tasks similar to a given task
const target = store.findIncludingArchive("0042");
const related = await similarTasks(store, target, { mode: "hybrid" });
```

Available modes:

| Mode | Ranking | Needs an engine? |
|---|---|---|
| `keyword` (library default) | substring match across title, body, AND tags; priority-sorted | no |
| `bm25` (`vt search` default) | BM25 relevance, title-weighted | no |
| `semantic` | cosine similarity over embeddings | yes |
| `hybrid` | `bm25` + `semantic` fused with Reciprocal Rank Fusion | yes |

## Semantic search

`semantic` and `hybrid` modes rank tasks by meaning rather than shared words.
They need an **embedding engine** to turn text into vectors; `keyword` and
`bm25` never do and stay fully offline.

**Local-first by default — no data leaves your machine, no API key.**
vault-tasks talks to a local [Ollama](https://ollama.com) server:

```bash
ollama serve                      # start the local server
ollama pull nomic-embed-text      # pull the default model (768 dims)
vt search "auth redirect" --mode semantic
vt search --like 0042 --mode hybrid
```

Vectors are cached at `<vault>/.vault-tasks/embeddings.json`, so only new or
changed tasks are re-embedded on later runs. (Add that path to `.gitignore` if
you don't want to commit it.)

Configure the engine under `[search]` in `.vault-tasks.toml`:

```toml
[search]
embedding_provider = "ollama"          # ollama | lmstudio | llamacpp | openai-compatible
                                       # | transformers | openai | voyage | gemini
embedding_model = "nomic-embed-text"   # also: mxbai-embed-large (1024d), all-minilm (384d)
# embedding_endpoint = ""              # override server URL; empty = provider default
```

- **Other local servers**: set `embedding_provider` to `lmstudio` or `llamacpp`
  (OpenAI-compatible `/v1/embeddings`); the default endpoints are
  `http://localhost:1234` and `http://localhost:8080`.
- **In-process, no server**: install the optional package next to `vt` and
  switch provider. Global `vt`: `npm i -g @huggingface/transformers@^3`; project
  `vt`: `npm i @huggingface/transformers@^3`; `npx`:
  `npx -p vault-tasks -p @huggingface/transformers@^3 vt …`. Then set
  `embedding_provider = "transformers"` with `embedding_model` set to a Hugging
  Face repo id. It's an optional peer dependency, so `npm i vault-tasks`
  installs nothing else. (The pip wheel can't load it; use a server provider.)
- **Cloud (opt-in)**: `embedding_provider = "openai"` (or `voyage`/`gemini`).
  The API **key** is read from an environment variable you name via
  `embedding_api_key_env` — it is never stored in config or on disk. vt
  sends the key only to the provider's own host or to `localhost`; for any
  other `embedding_endpoint`, list its host in the `VT_EMBEDDING_TRUSTED_HOSTS`
  environment variable (comma-separated). A committed `.vault-tasks.toml` can
  name both the endpoint and the env var, so this keeps a cloned repo from
  sending your secrets elsewhere.

## License

MIT
