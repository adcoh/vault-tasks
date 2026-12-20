// Strict ID prefix for a task filename. Matches:
//   - Canonical ULID (26-char Crockford base32, no I/L/O/U)
//   - Numeric prefix (sequential or 14-digit timestamp)
// The `.md` suffix check is the caller's responsibility.
//
// Keeping this strict means non-task files (README.md, notes-about-x.md, etc.)
// sitting in the backlog or archive directory don't silently get picked up by
// listing, searching, ID lookup, or dedupe.
const TASK_ID_RE = /^(\d+|[0-9A-HJKMNP-TV-Z]{26})-[^/]*\.md$/i;

/** Return the ID prefix of a task filename, or null if it doesn't look like a task. */
export function parseTaskIdFromFilename(name: string): string | null {
  const m = name.match(TASK_ID_RE);
  return m ? m[1] : null;
}

/**
 * Comparison key for a stored task id: `"0042"`, `"42"` → `"42"`; ULIDs are
 * case-insensitive. Lets a hand-written `parent: 42` match task `0042`.
 */
export function taskIdKey(id: string): string {
  return /^\d+$/.test(id) ? id.replace(/^0+(?=\d)/, "") : id.toUpperCase();
}

/**
 * Creation order: numeric ids by value (past the pad width), ULIDs lexically,
 * numeric before ULID (a vault that switches strategy moves sequential → ulid).
 */
export function compareTaskIds(a: string, b: string): number {
  const ka = taskIdKey(a);
  const kb = taskIdKey(b);
  const na = /^\d+$/.test(ka);
  const nb = /^\d+$/.test(kb);
  if (na !== nb) return na ? -1 : 1;
  if (na && ka.length !== kb.length) return ka.length - kb.length;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}
