// The documents index stores each transcription as Elasticsearch "annotated text": every tagged
// WORD is written as [surface](key%3Avalue&key%3Avalue), for example
//   [Amsterdam](ner%3APlace&placeId%3AGLOB2_937)
//   [Coopman](ner%3APerson&personId%3A45598da5-...)   <- personId is a ROLE concept, not a person
//   [vergadert](event%3ASocialRelationStatus)
// Since the index of 9 December 2026 a name of several words is several spans, one per word, each
// with the same tokens; runs of such words are merged back into one mention here (mergeRuns). The
// earlier index wrote `type%3APlace` at the first word of a span; that is read too. Keys that are
// not known here (a later index adds classes and links) are kept in `tokens`.
// The annotated highlighter adds `_hit_term=...` to the spans that matched the query.

import { TYPE_KEYS } from './documentFields.ts';

export interface Span {
  surface: string;
  /** Annotation types: things (ner:Place) and events (event:Payment). */
  types: string[];
  placeId?: string;
  /** Thesaurus concept for the role/profession of a person mention (not a person record). */
  roleId?: string;
  /** Every other token of the span, by key (e.g. a class or a link of a later index). */
  tokens: Record<string, string[]>;
  hit: boolean;
  /** The query term that the highlighter says matched here. */
  hitTerm?: string;
}

export type Segment = string | Span;

// An annotation target starts with a key and an encoded colon, or with the hit marker, which tells
// it apart from literal square brackets in the transcription such as "[getekend klavertje]".
const SPAN_RE = /\[([^\]]*)\]\(((?:_hit_term=|[A-Za-z][A-Za-z_]*%3A)[^)]*)\)/g;

/** The segments of annotated text, with runs of words that carry the same tags merged into one span. */
export function parseAnnotated(text: string): Segment[] {
  return mergeRuns(parseWords(text));
}

/** The segments as the index has them: one span per tagged word. */
export function parseWords(text: string): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(SPAN_RE)) {
    if (match.index > last) segments.push(text.slice(last, match.index));
    segments.push(parseSpan(match[1], match[2]));
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push(text.slice(last));
  return segments;
}

function parseSpan(surface: string, target: string): Span {
  const span: Span = { surface, types: [], tokens: {}, hit: false };
  for (const part of target.split('&')) {
    if (part.startsWith('_hit_term=')) {
      span.hit = true;
      span.hitTerm = decodeTerm(part.slice('_hit_term='.length));
      continue;
    }
    const decoded = safeDecode(part);
    const colon = decoded.indexOf(':');
    if (colon < 0) continue;
    const key = decoded.slice(0, colon);
    const value = decoded.slice(colon + 1);
    if (TYPE_KEYS.has(key)) {
      if (!span.types.includes(value)) span.types.push(value);
    } else if (key === 'placeId') span.placeId = value;
    else if (key === 'personId') span.roleId = value;
    else if (!(span.tokens[key] ??= []).includes(value)) span.tokens[key].push(value);
  }
  return span;
}

/** A hit term as the highlighter writes it: "placeId%3AGLOB2_937", "annotatedText%3Acaneel*", "goede+hoop". */
export function decodeTerm(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' ')).replace(/^annotatedText:/, '');
  } catch {
    return raw;
  }
}

/** What makes two neighbouring spans one mention: the same tags, and the same hit. */
function signature(span: Span): string {
  return JSON.stringify([span.types, span.placeId ?? '', span.roleId ?? '', span.tokens, span.hit ? (span.hitTerm ?? '') : null]);
}

// Between two words of one name: spaces, at most one line break.
const BETWEEN_WORDS = /^[ \t]*\n?[ \t]*$/;

/**
 * Merges neighbouring spans with the same tags (and the same hit), separated only by white space,
 * into one: `[Kaap](ner:Place&placeId:X) [de](…) [Goede](…) [Hoop](…)` is one mention of X. Two
 * different names of the same kind written right after each other become one as well.
 */
export function mergeRuns(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const previous = out.at(-1);
    const gap = out.at(-2);
    if (typeof segment !== 'string' && typeof previous === 'string' && gap && typeof gap !== 'string' && BETWEEN_WORDS.test(previous) && previous.length > 0 && signature(gap) === signature(segment)) {
      out.pop();
      out[out.length - 1] = { ...gap, surface: gap.surface + previous + segment.surface };
      continue;
    }
    if (typeof segment !== 'string' && previous && typeof previous !== 'string' && signature(previous) === signature(segment)) {
      out[out.length - 1] = { ...previous, surface: previous.surface + segment.surface };
      continue;
    }
    out.push(segment);
  }
  return out;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const plainText = (segments: Segment[]): string => segments.map((s) => (typeof s === 'string' ? s : s.surface)).join('');

/** Tag rendering for an LLM: concise, keeps ids that can be followed with get_record. */
function inlineTag(span: Span): string {
  const parts = span.types.length ? [span.types.join('+')] : [];
  if (span.placeId) parts.push(`place:${span.placeId}`);
  if (span.roleId) parts.push(`role:${span.roleId}`);
  for (const [key, values] of Object.entries(span.tokens)) parts.push(`${key}:${values.join('|')}`);
  return parts.length ? `[${span.surface}]{${parts.join(' ')}}` : span.surface;
}

export type TextFormat = 'plain' | 'inline';

export function renderSegments(segments: Segment[], format: TextFormat, markHits = false): string {
  return segments
    .map((segment) => {
      if (typeof segment === 'string') return segment;
      const body = format === 'inline' ? inlineTag(segment) : segment.surface;
      return markHits && segment.hit ? `«${body}»` : body;
    })
    .join('');
}

/** Renders a highlighter fragment: matches are wrapped in «», tags kept compact. */
export function renderFragment(fragment: string, format: TextFormat = 'inline'): string {
  return collapseWhitespace(renderSegments(parseAnnotated(fragment), format, true));
}

export const collapseWhitespace = (text: string): string => text.replace(/\s+/g, ' ').trim();

// --- Highlighting in the Globalise viewer -------------------------------------------------------
// Ported from globalise-search (unified/proposal2/scans.js: hitQuery, snippetText).

/** Drops annotation markup cut off at a fragment's edges ("…atavia](type%3APlace) van", "[Batavia](_hit_ter"). */
function trimCutMarkup(fragment: string): string {
  return fragment
    .replace(/^([^[\]]*)\]\([^)]*\)/, '$1')
    .replace(/^[^\s[\]()]*\)/, '')
    .replace(/\[([^\]]*)\](\([^)]*)?$/, '$1')
    .replace(/\[([^\]]*)$/, '$1');
}

const SNIPPET_CONTEXT = 30; // characters on each side of the hit, extended to whole words

/**
 * The text of a snippet for a link into the viewer: a short piece of plain text around the
 * fragment's first hit, or null when the fragment has no hit. The viewer finds the snippet in the
 * text of the document with indexOf (getSnippetOffsets of the portal) and opens the hit whose
 * start lies inside it, so the snippet must be the document's text exactly: its line breaks and
 * double spaces are kept, only the ends are trimmed.
 */
export function viewerSnippet(fragment: string): string | null {
  let text = '';
  let hit: [number, number] | null = null;
  for (const segment of parseAnnotated(trimCutMarkup(fragment))) {
    if (typeof segment === 'string') {
      text += segment;
      continue;
    }
    if (!hit && segment.hit && segment.surface.trim()) hit = [text.length, text.length + segment.surface.length];
    text += segment.surface;
  }
  if (!hit) return null;
  const before = text.slice(0, Math.max(0, hit[0] - SNIPPET_CONTEXT)).search(/\s\S*$/);
  const start = before < 0 ? 0 : before + 1;
  const afterAt = text.slice(Math.min(text.length, hit[1] + SNIPPET_CONTEXT)).search(/\s/);
  const end = afterAt < 0 ? text.length : Math.min(text.length, hit[1] + SNIPPET_CONTEXT) + afterAt;
  return text.slice(start, end).trim();
}

const MAX_HIT_TERMS = 20;

/**
 * The viewer's `q` is in the portal's search syntax, which our query syntax (entity ids, roles,
 * proximity) doesn't translate to. So `q` is the words that were highlighted in the fragments,
 * each quoted and joined by OR; the viewer highlights those words in the document.
 */
export function viewerHitQuery(fragments: string[]): string {
  const terms = new Map<string, string>();
  for (const fragment of fragments) {
    for (const segment of parseAnnotated(fragment)) {
      if (typeof segment === 'string' || !segment.hit) continue;
      const text = collapseWhitespace(segment.surface);
      const key = text.toLowerCase();
      if (text && !terms.has(key) && terms.size < MAX_HIT_TERMS) terms.set(key, text);
    }
  }
  return [...terms.values()].map((term) => `"${term.replace(/["\\]/g, '\\$&')}"`).join(' OR ');
}

export interface EntitySummary {
  places: Array<{ placeId: string; surfaces: string[]; count: number }>;
  roles: Array<{ conceptId: string; surfaces: string[]; count: number }>;
  /** Person-name mentions tagged as Person without a role concept (named people). */
  personNames: Array<{ surface: string; count: number }>;
  annotationTypes: Record<string, number>;
  /** Other tokens (key:value) and how often they occur, for the keys a later index adds. */
  otherTokens: Record<string, number>;
}

/** Aggregates the tagged mentions of a document (runs of tagged words): which places, roles and event types occur, and how often. */
export function summariseEntities(segments: Segment[], limit = 50): EntitySummary {
  const places = new Map<string, { surfaces: Set<string>; count: number }>();
  const roles = new Map<string, { surfaces: Set<string>; count: number }>();
  const names = new Map<string, number>();
  const types: Record<string, number> = {};
  const other: Record<string, number> = {};

  for (const segment of segments) {
    if (typeof segment === 'string') continue;
    for (const type of segment.types) types[type] = (types[type] ?? 0) + 1;
    for (const [key, values] of Object.entries(segment.tokens)) for (const value of values) other[`${key}:${value}`] = (other[`${key}:${value}`] ?? 0) + 1;
    if (segment.placeId) bump(places, segment.placeId, segment.surface);
    if (segment.roleId) bump(roles, segment.roleId, segment.surface);
    else if (segment.types.includes('Person') && /^\p{Lu}/u.test(segment.surface) && /\s/.test(segment.surface.trim())) {
      const key = collapseWhitespace(segment.surface);
      names.set(key, (names.get(key) ?? 0) + 1);
    }
  }

  const ranked = (map: Map<string, { surfaces: Set<string>; count: number }>) =>
    [...map.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, limit)
      .map(([id, v]) => ({ id, surfaces: [...v.surfaces].slice(0, 5), count: v.count }));

  return {
    places: ranked(places).map(({ id, ...rest }) => ({ placeId: id, ...rest })),
    roles: ranked(roles).map(({ id, ...rest }) => ({ conceptId: id, ...rest })),
    personNames: [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([surface, count]) => ({ surface, count })),
    annotationTypes: Object.fromEntries(Object.entries(types).sort((a, b) => b[1] - a[1])),
    otherTokens: Object.fromEntries(Object.entries(other).sort((a, b) => b[1] - a[1]).slice(0, limit)),
  };
}

function bump(map: Map<string, { surfaces: Set<string>; count: number }>, id: string, surface: string) {
  const entry = map.get(id) ?? { surfaces: new Set<string>(), count: 0 };
  entry.surfaces.add(collapseWhitespace(surface));
  entry.count += 1;
  map.set(id, entry);
}
