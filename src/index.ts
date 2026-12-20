export type { Task, CreateTaskOpts } from "./task.js";
export type { Config, LintConfig, LintEvergreenConventions } from "./config.js";
export { TaskStore } from "./store.js";
export type { UpdateFields } from "./store.js";
export type { TaskBackend } from "./backend.js";
export { FileTaskBackend } from "./file-backend.js";
export { HttpTaskBackend } from "./http-backend.js";
export { createVtServer } from "./server.js";
export { loadConfig, findConfigFile } from "./config.js";
export { parseFrontmatter, writeFrontmatter } from "./frontmatter.js";
export { slugify } from "./slugify.js";
export { generateUlid, isValidUlid } from "./ulid.js";

export {
  lintVault,
  buildIndex,
  resolveTarget,
  stripTargetSuffixes,
  normKey,
  collectLinks,
  collectWikilinks,
  mdLinkTarget,
  readVaultFiles,
  isTemplatePlaceholder,
  findBrokenLinks,
  buildInboundMap,
  findOrphanEvergreens,
  findStaleReferences,
  findEvergreenDrift,
  findTaskLinkIssues,
  attachSuggestions,
  computeLeverageFixes,
  formatHumanReport,
  formatJsonReport,
  formatSummaryLine,
} from "./lint/index.js";

export type {
  LintReport,
  LintOptions,
  LinkKind,
  WikiLink,
  VaultFile,
  ResolutionIndex,
  Suggestion,
  BrokenEntry,
  LeverageFix,
  DriftEntry,
  TaskLinkIssue,
  CheckName,
} from "./lint/types.js";

export type { SearchHit, SearchMode, SearchOptions } from "./search/types.js";
export type { SearchConfig, EmbeddingProvider } from "./config.js";
export { EMBEDDING_PROVIDERS } from "./config.js";
export {
  searchTasks,
  similarTasks,
  BM25Index,
  VectorIndex,
  EmbedCache,
  createEmbedder,
} from "./search/index.js";
export type { Embedder } from "./search/index.js";
