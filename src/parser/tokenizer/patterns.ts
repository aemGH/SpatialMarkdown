/**
 * Regex patterns and validation for the Spatial Markdown DSL syntax.
 *
 * All patterns are designed for incremental matching inside the tokenizer
 * state machine — they match at the HEAD of the remaining buffer, never
 * globally. None of these regexes use the `g` flag to avoid statefulness.
 *
 * @module @spatial/parser/tokenizer/patterns
 */

import type { SpatialTagName } from '../../types/tokens';

// ─── Valid Tag Name Set ──────────────────────────────────────────────

/**
 * The complete, closed taxonomy of spatial tag names.
 * Kept in sync with the `SpatialTagName` union in types/tokens.ts.
 * This is the runtime equivalent for validation — the type system
 * handles compile-time safety.
 */
export const VALID_TAG_NAMES: ReadonlySet<string> = new Set<SpatialTagName>([
  // Layout Containers (Tier 1)
  'Slide',
  'AutoGrid',
  'Stack',
  'Columns',
  'Canvas',
  // Content Components (Tier 2)
  'MetricCard',
  'CodeBlock',
  'DataTable',
  'Chart',
  'Quote',
  'Callout',
  // Primitives (Tier 3)
  'Text',
  'Heading',
  'Spacer',
  'Divider',
  'Image',
]);

/**
 * Type guard: narrows a string to `SpatialTagName` at runtime.
 *
 * Uses the `VALID_TAG_NAMES` set for O(1) lookup. This is the ONLY
 * place where a raw string becomes a `SpatialTagName` — all downstream
 * code can trust the type.
 */
export function isValidTagName(name: string): name is SpatialTagName {
  return VALID_TAG_NAMES.has(name);
}

// ─── Prefix Validation ──────────────────────────────────────────────

/**
 * Pre-computed set of all valid prefixes of every tag name.
 * Used during streaming to decide whether a partially-received tag name
 * COULD become a valid tag. If not, we bail early and treat it as text.
 *
 * Example: "Au" → true (prefix of "AutoGrid"), "Ax" → false.
 */
const VALID_TAG_PREFIXES: ReadonlySet<string> = buildPrefixSet(VALID_TAG_NAMES);

function buildPrefixSet(names: ReadonlySet<string>): ReadonlySet<string> {
  const prefixes = new Set<string>();
  for (const name of names) {
    for (let i = 1; i <= name.length; i++) {
      prefixes.add(name.slice(0, i));
    }
  }
  return prefixes;
}

/**
 * Returns true if `partial` is a prefix of at least one valid tag name.
 * Used by the state machine to decide whether to keep buffering a tag
 * name or bail out and emit the buffer as literal text.
 */
export function isValidTagPrefix(partial: string): boolean {
  return VALID_TAG_PREFIXES.has(partial);
}

// ─── Regex Patterns ──────────────────────────────────────────────────

/**
 * Matches a complete opening tag with optional attributes and optional
 * self-closing slash. Captures:
 *   [1] tag name
 *   [2] attribute string (may be empty)
 *   [3] optional "/" (self-closing indicator)
 *
 * NOTE: This regex is used for VALIDATION of a fully-buffered tag, NOT
 * for streaming character-by-character parsing. The state machine handles
 * incremental parsing; this validates the result.
 */
export const TAG_OPEN_RE: RegExp =
  /^<([A-Z][A-Za-z]*)((?:\s+[a-zA-Z][a-zA-Z0-9]*(?:=(?:"[^"]*"|{[^}]*}))?)*)\s*(\/?)>$/;

/**
 * Matches a complete closing tag. Captures:
 *   [1] tag name
 */
export const TAG_CLOSE_RE: RegExp = /^<\/([A-Z][A-Za-z]*)>$/;

/**
 * Matches a self-closing marker (/>) at the current position.
 * Used inside the state machine when we've already parsed the tag name
 * and attributes and encounter `/`.
 */
export const SELF_CLOSING_RE: RegExp = /^\/>/;

/**
 * Matches a single simple attribute (`key="value"` or `key={value}`).
 *
 * @deprecated Kept for backwards compatibility only. It cannot handle
 * single quotes or nested braces; the tokenizer uses `parseAttributes`.
 */
export const ATTR_RE: RegExp =
  /([a-zA-Z][a-zA-Z0-9]*)=(?:"([^"]*)"|{([^}]*)})/g;

/**
 * Parses an attribute string (the portion between the tag name and the
 * closing `>` or `/>`) into a Map of key→value pairs.
 *
 * Supported forms:
 *   key="value"      double-quoted string
 *   key='value'      single-quoted string
 *   key={expr}       expression; braces may nest (`{[{"x":1}]}`) and the
 *                    raw inner text is stored. A lone string literal
 *                    (`{"hi"}`) is unwrapped to `hi`.
 *   key=value        bare word (up to the next whitespace)
 *   key              boolean shorthand, stored as "true"
 *
 * Malformed input never throws: unparseable characters are skipped.
 */
export function parseAttributes(attrString: string): ReadonlyMap<string, string> {
  const attrs = new Map<string, string>();
  const s = attrString;
  const n = s.length;
  let i = 0;

  while (i < n) {
    // Skip to the start of a name
    while (i < n && !isNameStart(s.charCodeAt(i))) i++;
    if (i >= n) break;

    const nameStart = i;
    while (i < n && isNameChar(s.charCodeAt(i))) i++;
    const name = s.slice(nameStart, i);

    // Optional whitespace, then `=`?
    let j = i;
    while (j < n && isSpace(s[j]!)) j++;
    if (s[j] !== '=') {
      attrs.set(name, 'true');
      continue;
    }
    j++;
    while (j < n && isSpace(s[j]!)) j++;

    const open = s[j];
    if (open === '"' || open === "'") {
      const close = s.indexOf(open, j + 1);
      const end = close === -1 ? n : close;
      attrs.set(name, s.slice(j + 1, end));
      i = close === -1 ? n : close + 1;
    } else if (open === '{') {
      const end = findBraceEnd(s, j);
      attrs.set(name, unwrapStringLiteral(s.slice(j + 1, end).trim()));
      i = end + 1;
    } else {
      const valueStart = j;
      while (j < n && !isSpace(s[j]!)) j++;
      attrs.set(name, s.slice(valueStart, j));
      i = j;
    }
  }

  return attrs;
}

/** Index of the `}` matching the `{` at `openIndex` (or the string length). */
function findBraceEnd(s: string, openIndex: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let k = openIndex; k < s.length; k++) {
    const ch = s[k]!;
    if (quote !== null) {
      if (ch === '\\') k++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return k;
    }
  }
  return s.length;
}

function unwrapStringLiteral(v: string): string {
  if (v.length >= 2) {
    const q = v[0];
    if ((q === '"' || q === "'" || q === '`') && v[v.length - 1] === q && v.indexOf(q, 1) === v.length - 1) {
      return v.slice(1, -1);
    }
  }
  return v;
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isNameStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95; // A-Z a-z _
}

function isNameChar(c: number): boolean {
  return isNameStart(c) || (c >= 48 && c <= 57) || c === 45; // 0-9 -
}
