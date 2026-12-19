import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isInsideRoot } from "./paths.js";

export const ID_STRATEGIES = ["sequential", "timestamp", "ulid"] as const;
export type IdStrategy = (typeof ID_STRATEGIES)[number];

/**
 * Embedding providers for semantic/hybrid search. Local-first: `ollama` is the
 * default and needs no API key. `lmstudio`/`llamacpp`/`openai-compatible` speak
 * the OpenAI `/v1/embeddings` shape against a local server. `transformers` runs
 * weights in-process via an OPTIONAL dependency (see search/embeddings.ts).
 * `openai`/`voyage`/`gemini` are opt-in cloud providers requiring an API key
 * read from an environment variable — never stored in config.
 */
export const EMBEDDING_PROVIDERS = [
  "ollama",
  "lmstudio",
  "llamacpp",
  "openai-compatible",
  "transformers",
  "openai",
  "voyage",
  "gemini",
] as const;
export type EmbeddingProvider = (typeof EMBEDDING_PROVIDERS)[number];

export interface SearchConfig {
  /** One of EMBEDDING_PROVIDERS. Default "ollama". */
  embeddingProvider: EmbeddingProvider;
  /** Model name/tag passed to the provider. Default "nomic-embed-text". */
  embeddingModel: string;
  /**
   * Expected vector dimensionality. When non-null, a vector of any other length
   * (cached or freshly computed) is rejected — catches a silent model swap that
   * would otherwise corrupt the cache. Auto-detected and left null by default.
   */
  embeddingDimensions: number | null;
  /**
   * Base URL of the embedding server. Empty string means "use the provider's
   * built-in default" (e.g. http://localhost:11434 for ollama).
   */
  embeddingEndpoint: string;
  /**
   * Name of the environment variable holding the API key. The key VALUE is read
   * from process.env at call time and is never persisted to config or disk.
   * Only consulted by cloud providers.
   */
  embeddingApiKeyEnv: string;
}

export interface LintEvergreenConventions {
  requireFrontmatter: boolean;
  requireTitleField: boolean;
  requireTagsField: boolean;
  requireRelatedSection: boolean;
  requireBodyWikilink: boolean;
}

export interface LintConfig {
  referenceDir: string;
  referenceExclude: string[];
  templateSourceDirs: string[];
  templateSourceFiles: string[];
  templatePatterns: string[];
  skipDirs: string[];
  evergreenConventions: LintEvergreenConventions;
  suggestionThreshold: number;
}

export interface Config {
  vaultRoot: string;
  backlogDir: string;
  archiveDir: string;
  journalDir: string;
  projectsDir: string;
  evergreenDir: string;
  statuses: string[];
  priorities: string[];
  defaultPriority: string;
  defaultStatus: string;
  archiveStatuses: string[];
  autoArchive: boolean;
  idStrategy: IdStrategy;
  padWidth: number;
  slugMaxLength: number;
  dedupeThreshold: number;
  dedupeScanLimit: number;
  project: {
    name: string;
    qualityCommand: string;
    testCommand: string;
    standardTags: string[];
  };
  lint: LintConfig;
  search: SearchConfig;
  /** Where tasks live; absent means `{ type: "fs" }`, the local backlog dir. */
  backend?: BackendConfig;
}

/** `[backend] type = "http"`: a `vt serve` server. Its token comes from `$VT_SERVER_TOKEN` at use. */
export interface HttpBackendConfig {
  type: "http";
  url: string;
}

export type BackendConfig = { type: "fs" } | HttpBackendConfig;

const DEFAULT_SEARCH: SearchConfig = {
  embeddingProvider: "ollama",
  embeddingModel: "nomic-embed-text",
  embeddingDimensions: null,
  embeddingEndpoint: "",
  embeddingApiKeyEnv: "",
};

export const DEFAULT_LINT_TEMPLATE_PATTERNS: readonly string[] = [
  "^YYYY",
  "^<",
  "^wikilinks?$",
  "^target$",
  "^note-name$",
  "^build-log-title$",
  "^filename",
  "^\\d{4}-task-slug$",
  "^Evergreen note title$",
  "^0001-task-slug$",
  "^0003-old-task$",
];

const DEFAULT_LINT: LintConfig = {
  referenceDir: "references",
  referenceExclude: ["tweets/"],
  templateSourceDirs: [".claude/skills/", ".claude/rules/"],
  templateSourceFiles: ["CLAUDE.md"],
  templatePatterns: [...DEFAULT_LINT_TEMPLATE_PATTERNS],
  skipDirs: [
    ".obsidian",
    "node_modules",
    ".git",
    "dist",
    "build",
    ".claude/worktrees",
    ".worktrees",
    ".venv",
  ],
  evergreenConventions: {
    requireFrontmatter: true,
    requireTitleField: true,
    requireTagsField: true,
    requireRelatedSection: true,
    requireBodyWikilink: true,
  },
  suggestionThreshold: 0.6,
};

const DEFAULTS: Config = {
  vaultRoot: process.cwd(),
  backlogDir: "backlog",
  archiveDir: "archive",
  journalDir: "journal",
  projectsDir: "projects",
  evergreenDir: "evergreen",
  statuses: ["open", "in-progress", "done", "wont-do"],
  priorities: ["high", "medium", "low"],
  defaultPriority: "medium",
  defaultStatus: "open",
  archiveStatuses: ["done", "wont-do"],
  autoArchive: true,
  idStrategy: "ulid",
  padWidth: 4,
  slugMaxLength: 60,
  dedupeThreshold: 0.5,
  dedupeScanLimit: 500,
  project: {
    name: "",
    qualityCommand: "",
    testCommand: "",
    standardTags: [],
  },
  lint: DEFAULT_LINT,
  search: DEFAULT_SEARCH,
};

const CONFIG_FILENAME = ".vault-tasks.toml";

/**
 * Walk up from `startDir` looking for `.vault-tasks.toml`.
 * Returns the path to the config file, or null if not found.
 */
export function findConfigFile(startDir: string = process.cwd()): string | null {
  let dir = resolve(startDir);

  while (true) {
    const candidate = join(dir, CONFIG_FILENAME);
    if (existsSync(candidate)) {
      return candidate;
    }

    const parent = dirname(dir);
    if (parent === dir) break; // reached filesystem root
    dir = parent;
  }

  return null;
}

/**
 * Minimal TOML parser for the subset we use.
 * Handles: string values, arrays of strings, nested tables via [section.subsection].
 *
 * Limitations:
 * - Does not handle escaped quotes within strings (e.g. "path with \"quotes\"").
 * - Multi-line arrays are not supported; arrays must be on a single line.
 * This is acceptable for a config file with a known, simple schema.
 */
function isReservedKey(name: string): boolean {
  return name === "__proto__" || name === "constructor" || name === "prototype";
}

export function parseToml(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let currentSection: Record<string, unknown> = result;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();

    // Skip empty lines and comments
    if (!line || line.startsWith("#")) continue;

    // Section header: [paths] or [project.tags]
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      const parts = sectionMatch[1].split(".");

      // A reserved name would reach Object.prototype and set flags on every
      // object in the process; route the section's keys nowhere.
      if (parts.some(isReservedKey)) {
        currentSection = {};
        continue;
      }
      let target = result;
      for (const part of parts) {
        if (!(part in target) || typeof target[part] !== "object" || Array.isArray(target[part])) {
          target[part] = {};
        }
        target = target[part] as Record<string, unknown>;
      }
      currentSection = target;
      continue;
    }

    // Key = value (strip inline comments: `key = "value" # comment`)
    const kvMatch = line.match(/^(\w[\w-]*)\s*=\s*(.+)$/);
    if (kvMatch) {
      const key = kvMatch[1];
      let rawValue = kvMatch[2].trim();

      // Strip inline comments
      // For quoted values: find closing quote, then strip comment after it
      if (rawValue.startsWith('"')) {
        const closeQuote = rawValue.indexOf('"', 1);
        if (closeQuote >= 0) {
          rawValue = rawValue.slice(0, closeQuote + 1).trim();
        }
      } else if (rawValue.startsWith("'")) {
        const closeQuote = rawValue.indexOf("'", 1);
        if (closeQuote >= 0) {
          rawValue = rawValue.slice(0, closeQuote + 1).trim();
        }
      } else if (rawValue.startsWith("[")) {
        // Array value: find the real closing bracket, ignoring trailing comments
        const closeBracket = rawValue.lastIndexOf("]");
        if (closeBracket < 0) {
          throw new Error(
            `Multi-line arrays are not supported. ` +
              `Key "${key}" has an opening "[" but no closing "]" on the same line. ` +
              `Please use single-line arrays, e.g.: ${key} = ["a", "b"]`
          );
        }
        rawValue = rawValue.slice(0, closeBracket + 1).trim();
      } else {
        const commentIdx = rawValue.indexOf("#");
        if (commentIdx >= 0) {
          rawValue = rawValue.slice(0, commentIdx).trim();
        }
      }
      let value: unknown = rawValue;

      // Array: ["a", "b", "c"] or []
      const arrayMatch = (value as string).match(/^\[(.*)\]$/);
      if (arrayMatch) {
        const inner = arrayMatch[1].trim();
        if (inner === "") {
          value = [];
        } else {
          value = inner.split(",").map((v) => v.trim().replace(/^["']|["']$/g, ""));
        }
      }
      // Boolean
      else if (value === "true") value = true;
      else if (value === "false") value = false;
      // Number
      else if (/^\d+$/.test(value as string)) value = parseInt(value as string, 10);
      // String (strip quotes)
      else value = (value as string).replace(/^["']|["']$/g, "");

      if (!isReservedKey(key)) currentSection[key] = value;
    }
  }

  return result;
}

/**
 * Probe a backlog dir for legacy sequential IDs. Returns the widest zero-padded
 * numeric prefix (pad width) if sequential-style files exist, else null.
 *
 * Used to keep existing 0.1.x vaults on the sequential strategy when no config
 * file is present, rather than silently mixing ULID files alongside NNNN files.
 */
function detectLegacySequentialWidth(backlogDir: string): number | null {
  if (!existsSync(backlogDir)) return null;
  let widest = 0;
  let found = false;
  for (const name of readdirSync(backlogDir)) {
    const m = name.match(/^(\d+)-.*\.md$/);
    if (!m) continue;
    found = true;
    if (m[1].length > widest) widest = m[1].length;
  }
  return found ? widest : null;
}

/**
 * Load configuration by finding and parsing `.vault-tasks.toml`,
 * merged with defaults.
 */
export function loadConfig(startDir?: string): Config {
  const configFile = findConfigFile(startDir);

  if (!configFile) {
    const vaultRoot = resolve(startDir ?? process.cwd());
    const backlogDir = resolve(vaultRoot, DEFAULTS.backlogDir);
    // Keep legacy vaults (upgraded from 0.1.x without a config) on sequential
    // so `vt new` keeps producing NNNN-* filenames instead of silently mixing
    // ULIDs with the user's existing numbered tasks.
    const legacyWidth = detectLegacySequentialWidth(backlogDir);
    return {
      ...DEFAULTS,
      vaultRoot,
      backlogDir,
      archiveDir: resolve(vaultRoot, DEFAULTS.backlogDir, DEFAULTS.archiveDir),
      journalDir: resolve(vaultRoot, DEFAULTS.journalDir),
      projectsDir: resolve(vaultRoot, DEFAULTS.projectsDir),
      evergreenDir: resolve(vaultRoot, DEFAULTS.evergreenDir),
      idStrategy: legacyWidth !== null ? "sequential" : DEFAULTS.idStrategy,
      padWidth: legacyWidth !== null ? Math.max(legacyWidth, DEFAULTS.padWidth) : DEFAULTS.padWidth,
      lint: {
        ...DEFAULT_LINT,
        referenceDir: resolve(vaultRoot, DEFAULT_LINT.referenceDir),
      },
      search: { ...DEFAULT_SEARCH },
    };
  }

  const raw = readFileSync(configFile, "utf-8");
  const parsed = parseToml(raw);
  const vaultRoot = dirname(configFile);

  const paths = (parsed["paths"] ?? {}) as Record<string, unknown>;
  const task = (parsed["task"] ?? {}) as Record<string, unknown>;
  const id = (parsed["id"] ?? {}) as Record<string, unknown>;
  const slug = (parsed["slugify"] ?? {}) as Record<string, unknown>;
  const project = (parsed["project"] ?? {}) as Record<string, unknown>;
  const projectTags = (project["tags"] ?? {}) as Record<string, unknown>;
  const lint = (parsed["lint"] ?? {}) as Record<string, unknown>;
  const lintConventions = (lint["evergreen_conventions"] ?? {}) as Record<string, unknown>;
  const search = (parsed["search"] ?? {}) as Record<string, unknown>;
  const backend = (parsed["backend"] ?? {}) as Record<string, unknown>;

  const backlogRel = (paths["backlog_dir"] as string) ?? DEFAULTS.backlogDir;
  const archiveRel = (paths["archive_dir"] as string) ?? DEFAULTS.archiveDir;
  const journalRel = (paths["journal_dir"] as string) ?? DEFAULTS.journalDir;
  const projectsRel = (paths["projects_dir"] as string) ?? DEFAULTS.projectsDir;
  const evergreenRel = (paths["evergreen_dir"] as string) ?? DEFAULTS.evergreenDir;

  const backlogDir = resolve(vaultRoot, backlogRel);
  const archiveDir = resolve(vaultRoot, backlogRel, archiveRel);
  const journalDir = resolve(vaultRoot, journalRel);
  const projectsDir = resolve(vaultRoot, projectsRel);
  const evergreenDir = resolve(vaultRoot, evergreenRel);

  // Path traversal validation: ensure directories stay inside vault root
  const pathChecks: [string, string][] = [
    [backlogDir, "backlog_dir"],
    [archiveDir, "archive_dir"],
    [journalDir, "journal_dir"],
    [projectsDir, "projects_dir"],
    [evergreenDir, "evergreen_dir"],
  ];
  for (const [absPath, name] of pathChecks) {
    if (!isInsideRoot(vaultRoot, absPath)) {
      throw new Error(`${name} must be inside the vault root`);
    }
  }

  const rawStrategy = id["strategy"];
  let idStrategy: IdStrategy;
  let inferredPadWidth: number | null = null;
  if (rawStrategy !== undefined) {
    if (
      typeof rawStrategy !== "string" ||
      !(ID_STRATEGIES as readonly string[]).includes(rawStrategy)
    ) {
      throw new Error(
        `Invalid [id] strategy: ${JSON.stringify(rawStrategy)}. ` +
          `Must be one of: ${ID_STRATEGIES.join(", ")}. ` +
          `Edit ${configFile} to fix.`
      );
    }
    idStrategy = rawStrategy as IdStrategy;
  } else {
    // No explicit strategy. Mirror the no-config-file branch: if existing
    // NNNN-*.md files are present, stay on sequential to avoid silently
    // mixing ULIDs into a vault that was running on 0.1.x defaults.
    const legacyWidth = detectLegacySequentialWidth(backlogDir);
    if (legacyWidth !== null) {
      idStrategy = "sequential";
      inferredPadWidth = legacyWidth;
    } else {
      idStrategy = DEFAULTS.idStrategy;
    }
  }

  const rawThreshold = task["dedupe_threshold"];
  let dedupeThreshold = DEFAULTS.dedupeThreshold;
  if (rawThreshold !== undefined) {
    const n = typeof rawThreshold === "number" ? rawThreshold : Number(rawThreshold);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      throw new Error(
        `Invalid [task] dedupe_threshold: ${JSON.stringify(rawThreshold)}. ` +
          `Must be a number between 0 and 1.`
      );
    }
    dedupeThreshold = n;
  }

  const rawScanLimit = task["dedupe_scan_limit"];
  let dedupeScanLimit = DEFAULTS.dedupeScanLimit;
  if (rawScanLimit !== undefined) {
    const n = typeof rawScanLimit === "number" ? rawScanLimit : Number(rawScanLimit);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(
        `Invalid [task] dedupe_scan_limit: ${JSON.stringify(rawScanLimit)}. ` +
          `Must be a non-negative integer.`
      );
    }
    dedupeScanLimit = n;
  }

  return {
    vaultRoot,
    backlogDir,
    archiveDir,
    journalDir,
    projectsDir,
    evergreenDir,
    statuses: (task["statuses"] as string[]) ?? DEFAULTS.statuses,
    priorities: (task["priorities"] as string[]) ?? DEFAULTS.priorities,
    defaultPriority: (task["default_priority"] as string) ?? DEFAULTS.defaultPriority,
    defaultStatus: (task["default_status"] as string) ?? DEFAULTS.defaultStatus,
    archiveStatuses: (task["archive_statuses"] as string[]) ?? DEFAULTS.archiveStatuses,
    autoArchive: (task["auto_archive"] as boolean) ?? DEFAULTS.autoArchive,
    idStrategy,
    padWidth:
      (id["pad_width"] as number) ??
      (inferredPadWidth !== null
        ? Math.max(inferredPadWidth, DEFAULTS.padWidth)
        : DEFAULTS.padWidth),
    slugMaxLength: (slug["max_length"] as number) ?? DEFAULTS.slugMaxLength,
    dedupeThreshold,
    dedupeScanLimit,
    project: {
      name: (project["name"] as string) ?? "",
      qualityCommand: (project["quality_command"] as string) ?? "",
      testCommand: (project["test_command"] as string) ?? "",
      standardTags: (projectTags["standard"] as string[]) ?? [],
    },
    lint: mergeLintConfig(vaultRoot, lint, lintConventions),
    search: mergeSearchConfig(search),
    backend: parseBackendConfig(backend),
  };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseBackendConfig(backend: Record<string, unknown>): BackendConfig {
  const type = backend["type"] ?? "fs";
  if (type === "fs") return { type: "fs" };
  if (type !== "http") {
    throw new Error(`Set [backend] type to "fs" or "http"; got ${JSON.stringify(type)}.`);
  }
  const rawUrl = backend["url"];
  let url: URL;
  try {
    url = new URL(String(rawUrl ?? ""));
  } catch {
    throw new Error(
      `Set [backend] url to the vt serve address (https://host:port); got ${JSON.stringify(rawUrl)}.`
    );
  }
  // The bearer token rides every request: plain http only where nothing else can read it.
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    throw new Error(
      `Use an https:// [backend] url (plain http is allowed only for localhost); got ${url.origin}.`
    );
  }
  return { type: "http", url: url.href.replace(/\/+$/, "") };
}

function mergeSearchConfig(search: Record<string, unknown>): SearchConfig {
  const rawProvider = search["embedding_provider"];
  let embeddingProvider = DEFAULT_SEARCH.embeddingProvider;
  if (rawProvider !== undefined) {
    if (
      typeof rawProvider !== "string" ||
      !(EMBEDDING_PROVIDERS as readonly string[]).includes(rawProvider)
    ) {
      throw new Error(
        `Invalid [search] embedding_provider: ${JSON.stringify(rawProvider)}. ` +
          `Must be one of: ${EMBEDDING_PROVIDERS.join(", ")}.`
      );
    }
    embeddingProvider = rawProvider as EmbeddingProvider;
  }

  const rawModel = search["embedding_model"];
  let embeddingModel = DEFAULT_SEARCH.embeddingModel;
  if (rawModel !== undefined) {
    if (typeof rawModel !== "string" || rawModel.trim() === "") {
      throw new Error(
        `Invalid [search] embedding_model: ${JSON.stringify(rawModel)}. Must be a non-empty string.`
      );
    }
    embeddingModel = rawModel;
  }

  const rawDimensions = search["embedding_dimensions"];
  let embeddingDimensions = DEFAULT_SEARCH.embeddingDimensions;
  if (rawDimensions !== undefined) {
    const n = typeof rawDimensions === "number" ? rawDimensions : Number(rawDimensions);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error(
        `Invalid [search] embedding_dimensions: ${JSON.stringify(rawDimensions)}. ` +
          `Must be a positive integer.`
      );
    }
    embeddingDimensions = n;
  }

  const rawEndpoint = search["embedding_endpoint"];
  let embeddingEndpoint = DEFAULT_SEARCH.embeddingEndpoint;
  if (rawEndpoint !== undefined) {
    if (typeof rawEndpoint !== "string") {
      throw new Error(
        `Invalid [search] embedding_endpoint: ${JSON.stringify(rawEndpoint)}. Must be a string URL.`
      );
    }
    // Strip a trailing slash so callers can append paths without doubling up.
    embeddingEndpoint = rawEndpoint.trim().replace(/\/+$/, "");
  }

  const rawKeyEnv = search["embedding_api_key_env"];
  let embeddingApiKeyEnv = DEFAULT_SEARCH.embeddingApiKeyEnv;
  if (rawKeyEnv !== undefined) {
    if (typeof rawKeyEnv !== "string") {
      throw new Error(
        `Invalid [search] embedding_api_key_env: ${JSON.stringify(rawKeyEnv)}. ` +
          `Must be the NAME of an environment variable (not the key itself).`
      );
    }
    embeddingApiKeyEnv = rawKeyEnv.trim();
  }

  return {
    embeddingProvider,
    embeddingModel,
    embeddingDimensions,
    embeddingEndpoint,
    embeddingApiKeyEnv,
  };
}

function asStringArray(value: unknown, fallback: string[]): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v));
  }
  return fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  return fallback;
}

function mergeLintConfig(
  vaultRoot: string,
  lint: Record<string, unknown>,
  conventions: Record<string, unknown>
): LintConfig {
  const rawThreshold = lint["suggestion_threshold"];
  let suggestionThreshold = DEFAULT_LINT.suggestionThreshold;
  if (rawThreshold !== undefined) {
    const n = typeof rawThreshold === "number" ? rawThreshold : Number(rawThreshold);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      throw new Error(
        `Invalid [lint] suggestion_threshold: ${JSON.stringify(rawThreshold)}. ` +
          `Must be a number between 0 and 1.`
      );
    }
    suggestionThreshold = n;
  }

  // referenceDir is the only filesystem path in the lint config — resolve it
  // to absolute so callers can use it directly without re-resolving against
  // CWD. The other arrays (templateSourceDirs, templateSourceFiles, skipDirs,
  // referenceExclude) are not paths: they are vault-relative patterns matched
  // against vault-relative posix strings during link collection and walking.
  // Making them absolute would break the matching, so they stay as configured.
  const referenceDirRaw = (lint["reference_dir"] as string) ?? DEFAULT_LINT.referenceDir;
  const referenceDir = resolve(vaultRoot, referenceDirRaw);
  if (!isInsideRoot(vaultRoot, referenceDir)) {
    throw new Error(`reference_dir must be inside the vault root`);
  }

  const templatePatterns = asStringArray(lint["template_patterns"], DEFAULT_LINT.templatePatterns);
  // Validate patterns at config-load time so a typo surfaces with a clear
  // message and a file:line pointer to the config, not a stack trace from
  // inside the link collector.
  templatePatterns.forEach((p, i) => {
    try {
      new RegExp(p);
    } catch (err) {
      throw new Error(
        `Invalid [lint] template_patterns[${i}]: ${JSON.stringify(p)}. ` +
          `${(err as Error).message}`
      );
    }
  });

  return {
    referenceDir,
    referenceExclude: asStringArray(lint["reference_exclude"], DEFAULT_LINT.referenceExclude),
    templateSourceDirs: asStringArray(
      lint["template_source_dirs"],
      DEFAULT_LINT.templateSourceDirs
    ),
    templateSourceFiles: asStringArray(
      lint["template_source_files"],
      DEFAULT_LINT.templateSourceFiles
    ),
    templatePatterns,
    skipDirs: asStringArray(lint["skip_dirs"], DEFAULT_LINT.skipDirs),
    evergreenConventions: {
      requireFrontmatter: asBool(
        conventions["require_frontmatter"],
        DEFAULT_LINT.evergreenConventions.requireFrontmatter
      ),
      requireTitleField: asBool(
        conventions["require_title_field"],
        DEFAULT_LINT.evergreenConventions.requireTitleField
      ),
      requireTagsField: asBool(
        conventions["require_tags_field"],
        DEFAULT_LINT.evergreenConventions.requireTagsField
      ),
      requireRelatedSection: asBool(
        conventions["require_related_section"],
        DEFAULT_LINT.evergreenConventions.requireRelatedSection
      ),
      requireBodyWikilink: asBool(
        conventions["require_body_wikilink"],
        DEFAULT_LINT.evergreenConventions.requireBodyWikilink
      ),
    },
    suggestionThreshold,
  };
}

/**
 * Generate a default `.vault-tasks.toml` with commented documentation.
 */
export function generateDefaultConfig(): string {
  return `# vault-tasks configuration
# Place this file at your vault/repo root.
# All paths are relative to this file's directory.
# Note: arrays must be on a single line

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
# dedupe_threshold = 0.5            # similarity 0..1 for duplicate warnings on vt new
# dedupe_scan_limit = 500           # most-recent N tasks scanned for duplicates (0 = unlimited)

[id]
# strategy = "ulid"               # "ulid" | "sequential" | "timestamp"
# pad_width = 4                   # zero-pad width (only used with sequential)

[slugify]
# max_length = 60

# [project]
# name = ""
# quality_command = ""
# test_command = ""

# [project.tags]
# standard = []

# [lint]
# reference_dir = "references"                                # flat reference notes
# reference_exclude = ["tweets/"]                             # path fragments excluded from stale-reference check
# template_source_dirs = [".claude/skills/", ".claude/rules/"] # docs that may contain placeholder wikilinks
# template_source_files = ["CLAUDE.md"]
# suggestion_threshold = 0.6                                  # min similarity for "did you mean?" hits

# [lint.evergreen_conventions]
# require_frontmatter = true
# require_title_field = true
# require_tags_field = true
# require_related_section = true
# require_body_wikilink = true

# [search]
# Semantic ("--mode semantic") and hybrid ("--mode hybrid") search need an
# embedding engine. Keyword and bm25 modes work with no config and no network.
#
# Local-first by default: vault-tasks talks to a local Ollama server and no task
# data ever leaves your machine. Start it with \`ollama serve\` and pull a model
# with \`ollama pull nomic-embed-text\`.
#
# embedding_provider = "ollama"   # ollama | lmstudio | llamacpp | openai-compatible
#                                 # | transformers | openai | voyage | gemini
# embedding_model = "nomic-embed-text"   # local presets:
#                                 #   nomic-embed-text   (768 dims, default)
#                                 #   mxbai-embed-large  (1024 dims)
#                                 #   all-minilm         (384 dims)
# embedding_endpoint = ""         # override server URL; empty = provider default
#                                 #   ollama   -> http://localhost:11434
#                                 #   lmstudio -> http://localhost:1234
#                                 #   llamacpp -> http://localhost:8080
# embedding_dimensions = 0        # pin expected vector size (0/unset = auto-detect)
#
# In-process engine (no server) — opt in by installing the optional package:
#   npm i -g @huggingface/transformers@^3   # optional peer; drop -g for a project-local vt
# embedding_provider = "transformers"
# embedding_model = "nomic-ai/nomic-embed-text-v1"   # a Hugging Face repo id
#
# Cloud providers (opt-in) — the API KEY is read from the named env var at run
# time and is NEVER stored here. Set only the variable's name:
# embedding_provider = "openai"
# embedding_api_key_env = "OPENAI_API_KEY"

# [backend]
# Where tasks live. "fs" (default): the markdown files under backlog_dir.
# "http": a shared \`vt serve\` server, so every machine and agent sees one
# state and claims are atomic. The token is read from $VT_SERVER_TOKEN at run
# time and is NEVER stored here. vt sends it only to localhost or to a host
# you list in $VT_SERVER_TRUSTED_HOSTS (comma-separated), since a cloned repo
# controls this file.
# type = "http"
# url = "https://tasks.example.com"   # https, or http://localhost
`;
}
