/**
 * Repository-relative path helpers shared by the tools.
 *
 * Tool arguments are typed by hand, so they arrive in whatever shape the user
 * or the model found convenient: Windows backslashes, a leading "./" or "/",
 * a trailing slash, or the wrong letter case on a case-insensitive file
 * system. Normalising once keeps every tool consistent.
 */

/** Normalise a user-supplied repository-relative path to "a/b/c" form. */
export function normalizeRel(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '');
}

const CASE_INSENSITIVE = process.platform === 'win32';

/**
 * Resolve a user-supplied path against the repository file list.
 * Accepts exact paths, unique basename suffixes (e.g. "search.js"), and on
 * Windows also a different letter case. Returns the canonical rel or null.
 */
export function relAlternatives(rels, wanted) {
  const want = normalizeRel(wanted);
  if (!want) return [];
  const exact = rels.filter((rel) => rel === want);
  if (exact.length) return exact;
  const lower = want.toLowerCase();
  let suffix = rels.filter((rel) => rel.endsWith('/' + want));
  if (!suffix.length && CASE_INSENSITIVE) {
    suffix = rels.filter((rel) => rel.toLowerCase() === lower);
    if (!suffix.length) suffix = rels.filter((rel) => rel.toLowerCase().endsWith('/' + lower));
  }
  // A bare basename can name several files; shortest then alphabetical keeps
  // the choice deterministic, and callers can surface relAlternatives().
  return suffix.slice().sort((a, b) => a.length - b.length || a.localeCompare(b));
}

export function findRel(rels, wanted) {
  const matches = relAlternatives(rels, wanted);
  return matches.length ? matches[0] : null;
}

/** True when rel is inside the (already normalised) directory prefix. */
export function relInPrefix(rel, prefix) {
  if (!prefix) return true;
  if (CASE_INSENSITIVE) {
    const r = rel.toLowerCase();
    const p = prefix.toLowerCase();
    return r === p || r.startsWith(p + '/');
  }
  return rel === prefix || rel.startsWith(prefix + '/');
}
