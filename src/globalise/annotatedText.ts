// The documents index stores each transcription as Elasticsearch "annotated text": every tagged
// WORD is written as [surface](key%3Avalue&key%3Avalue), for example
//   [Amsterdam](ner%3APlace&nerClass%3Aloc_name&place%3AGLOB2_937)
//   [Coopman](ner%3APerson&thesaurus%3A45598da5-...&nerClass%3Aprf)
//   [Specx](ner%3APerson&nerClass%3Aper_name&person%3APerson_26312)
//   [gearriveert](events%3AArriving&eventClass%3Athesaurus%3A1259f09e-...)
// A name of several words is several spans, one per word, each with the same tokens; runs of such
// words are merged back into one mention here (mergeRuns). What the tokens say is in
// documentFields.ts. The annotated highlighter adds `_hit_term=...` to the spans that matched.

import { RECORD_LINKS, type RecordLink } from './documentFields.ts';

export interface Span {
  surface: string;
  /** The tokens of the word, by their key: ner, nerClass, events, eventClass, thesaurus, place, person, ship, group, polity. */
  tokens: Record<string, string[]>;
  hit: boolean;
  /** The query term that the highlighter says matched here. */
  hitTerm?: string;
}

export type Segment = string | Span;

/** The values of one kind of token on a span: its classes (nerClass), its event classes (events), … */
const tokensOf = (span: Span, key: string): string[] => span.tokens[key] ?? [];

/** The record that a span is linked to, by the kind of the record. */
export const linkOf = (span: Span, link: RecordLink): string | undefined => span.tokens[link]?.[0];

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
  const span: Span = { surface, tokens: {}, hit: false };
  for (const part of target.split('&')) {
    if (part.startsWith('_hit_term=')) {
      span.hit = true;
      span.hitTerm ??= decodeTerm(part.slice('_hit_term='.length));
      continue;
    }
    const decoded = safeDecode(part);
    const colon = decoded.indexOf(':');
    if (colon < 0) continue;
    const key = decoded.slice(0, colon);
    const value = decoded.slice(colon + 1);
    if (!(span.tokens[key] ??= []).includes(value)) span.tokens[key].push(value);
  }
  return span;
}

/** A hit term as the highlighter writes it: "place%3AGLOB2_937", "annotatedText%3Acaneel*", "goede+hoop". */
function decodeTerm(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' ')).replace(/^annotatedText:/, '');
  } catch {
    return raw;
  }
}

/** What makes two neighbouring spans one mention: the same tags, and both a hit or neither. */
function signature(span: Span): string {
  return JSON.stringify([Object.entries(span.tokens).sort(([a], [b]) => a.localeCompare(b)), span.hit]);
}

/** Between two words of one name: spaces, at most one line break. */
export const BETWEEN_WORDS = /^[ \t]*\n?[ \t]*$/;

/** Whether a span is linked to a record or a concept: then its words are one thing, also over a line break. */
const isLinked = (span: Span): boolean => RECORD_LINKS.some((link) => span.tokens[link]?.length) || !!span.tokens.thesaurus?.length;

/**
 * Merges neighbouring spans with the same tags (and the same hit), separated only by white space,
 * into one: `[Kaap](…place:X) [de](…) [Goede](…) [Hoop](…)` is one mention of X. Two different
 * names of the same kind written right after each other on a line become one as well: the index
 * has no mark for where a name ends. Over a line break only words that are linked to the same
 * record or concept are joined: a list with a name per line stays a name per line.
 */
function mergeRuns(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const previous = out.at(-1);
    const gap = out.at(-2);
    if (typeof segment !== 'string' && typeof previous === 'string' && gap && typeof gap !== 'string' && BETWEEN_WORDS.test(previous) && previous.length > 0 && (isLinked(segment) || !previous.includes('\n')) && signature(gap) === signature(segment)) {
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

/**
 * Tag rendering for an LLM: `[Specx]{per_name person:Person_26312}`, `[Coopman]{prf thesaurus:<id>}`,
 * `[gearriveert]{Arriving}`: the class of a thing (its type when it has none), the class of an
 * event, and the keys of what the word is linked to: get_record takes them, and each is the end
 * of the address of its page (referenceContext.ts).
 */
function inlineTag(span: Span): string {
  const classes = tokensOf(span, 'nerClass');
  const parts = [
    ...(classes.length ? classes : tokensOf(span, 'ner')),
    ...tokensOf(span, 'events'),
    ...RECORD_LINKS.flatMap((link) => tokensOf(span, link).map((id) => `${link}:${id}`)),
    ...tokensOf(span, 'thesaurus').map((id) => `thesaurus:${id}`),
  ];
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

const collapseWhitespace = (text: string): string => text.replace(/\s+/g, ' ').trim();

// --- Highlighting in the Globalise viewer -------------------------------------------------------
// The viewer opens a document at a hit by a piece of its text (snippet) and a search to run on it (q).

/** Drops annotation markup cut off at a fragment's edges ("…atavia](ner%3APlace) van", "[Batavia](_hit_ter"). */
function trimCutMarkup(fragment: string): string {
  return fragment
    .replace(/^([^[\]]*)\]\([^)]*\)/, '$1')
    .replace(/^[^\s[\]()]*\)/, '')
    .replace(/\[([^\]]*)\](\([^)]*)?$/, '$1')
    .replace(/\[([^\]]*)$/, '$1');
}

// Characters on each side of the hit, extended to whole words. The viewer opens the first place
// of the document that has the snippet: the longer it is, the less often that is another place.
const SNIPPET_CONTEXT = 90;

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
 * A `q` for the viewer when the search itself can't be one (it has a region, which the portal
 * does not search): the words that were highlighted in the fragments, each quoted and joined by OR.
 * The viewer then marks those words wherever the document has them.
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

export interface Counted {
  id: string;
  /** Spellings as written, first seen first. */
  surfaces: string[];
  count: number;
}

export interface EntitySummary {
  /** How many different records, concepts and unlinked names the text has, per kind: the lists below are the most mentioned of them. */
  totals: Record<RecordLink | 'concepts' | 'unlinkedPersonNames', number>;
  /** The records that mentions are linked to, per kind: place, person, ship, group (organisation), polity. */
  linked: Record<RecordLink, Counted[]>;
  /** The concepts that mentions are linked to. */
  concepts: Counted[];
  /** Names of persons that are linked to no record. */
  unlinkedPersonNames: Array<{ surface: string; count: number }>;
  /** Mentions per class of what is tagged (per_name, prf, loc_name, …). */
  classes: Record<string, number>;
  /** Mentions per event class (Arriving, Buying, …). */
  events: Record<string, number>;
}

/** Aggregates the tagged mentions of a document (runs of tagged words): what is linked, and how often each class occurs. */
export function summariseEntities(segments: Segment[], limit = 50): EntitySummary {
  const linked = Object.fromEntries(RECORD_LINKS.map((link) => [link, new Map<string, { surfaces: Set<string>; count: number }>()])) as Record<RecordLink, Map<string, { surfaces: Set<string>; count: number }>>;
  const concepts = new Map<string, { surfaces: Set<string>; count: number }>();
  const names = new Map<string, number>();
  const classes: Record<string, number> = {};
  const events: Record<string, number> = {};

  for (const segment of segments) {
    if (typeof segment === 'string') continue;
    for (const value of tokensOf(segment, 'nerClass')) classes[value] = (classes[value] ?? 0) + 1;
    for (const value of tokensOf(segment, 'events')) events[value] = (events[value] ?? 0) + 1;
    for (const link of RECORD_LINKS) for (const id of tokensOf(segment, link)) bump(linked[link], id, segment.surface);
    for (const id of tokensOf(segment, 'thesaurus')) bump(concepts, id, segment.surface);
    if (tokensOf(segment, 'nerClass').includes('per_name') && !linkOf(segment, 'person')) {
      const key = collapseWhitespace(segment.surface);
      names.set(key, (names.get(key) ?? 0) + 1);
    }
  }

  const ranked = (map: Map<string, { surfaces: Set<string>; count: number }>): Counted[] =>
    [...map.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, limit)
      .map(([id, v]) => ({ id, surfaces: [...v.surfaces].slice(0, 5), count: v.count }));
  const sorted = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));

  return {
    totals: { ...(Object.fromEntries(RECORD_LINKS.map((link) => [link, linked[link].size])) as Record<RecordLink, number>), concepts: concepts.size, unlinkedPersonNames: names.size },
    linked: Object.fromEntries(RECORD_LINKS.map((link) => [link, ranked(linked[link])])) as Record<RecordLink, Counted[]>,
    concepts: ranked(concepts),
    unlinkedPersonNames: [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([surface, count]) => ({ surface, count })),
    classes: sorted(classes),
    events: sorted(events),
  };
}

function bump(map: Map<string, { surfaces: Set<string>; count: number }>, id: string, surface: string) {
  const entry = map.get(id) ?? { surfaces: new Set<string>(), count: 0 };
  entry.surfaces.add(collapseWhitespace(surface));
  entry.count += 1;
  map.set(id, entry);
}
