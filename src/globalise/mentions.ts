// Counting mentions (occurrences) rather than documents.
//
// Elasticsearch has no aggregation for term frequencies, and the term vectors API is blocked by
// the search proxy. The annotated highlighter, however, marks every word that the query matched
// with `_hit_term=…`: for a word or a token every occurrence, for words near each other or inside
// a mention (an `intervals` query) only the words of a match. With short fragments it returns
// just the passages around the matches.
//
// Every word of a name carries its tokens itself, and the words of a phrase are marked one by one,
// so "Kaap de Goede Hoop" is four marks. Marked words next to each other are one mention where
// they are one thing (joinsRun): words linked to the same record or concept, words of the same
// class on one line, and the different words of a phrase. The same plain word twice is two
// mentions. The fragments are short passages around the hits (not single words), so that the
// words of a name come in one fragment; a name that a fragment boundary cuts is joined again when
// one fragment ends with a hit and the next starts with a hit of the same token.

import { BETWEEN_WORDS, parseWords, type Span } from './annotatedText.ts';
import { DATE_BEGIN } from './documentFields.ts';
import { esSearch, type EsOptions, type EsQuery } from './es.ts';

/** As many marked passages as are read of one document. */
const MAX_FRAGMENTS = 10_000;

/** Highlight settings that return the passages around the hits of a query, and nothing else. */
function mentionHighlight(query: EsQuery) {
  return { fields: { annotatedText: { type: 'annotated', fragment_size: 40, number_of_fragments: MAX_FRAGMENTS, highlight_query: query } } };
}

export interface MentionTally {
  total: number;
  /** Per query term that matched (as Elasticsearch reports it), e.g. "timmerman", "place:GLOB2_937". */
  byTerm: Map<string, number>;
  /** Per surface form as written in the text, lowercased: the actual spellings found. */
  bySurface: Map<string, number>;
}

const emptyTally = (): MentionTally => ({ total: 0, byTerm: new Map(), bySurface: new Map() });

// A hit term that is a token of the index: a link to a record or concept, or a class of what is tagged.
const LINK_TOKEN = /^(?:place|person|ship|group|polity|thesaurus):/;
const CLASS_TOKEN = /^(?:nerClass|ner|events|eventClass):/;
const ON_ONE_LINE = /^[ \t]*$/;

/** What stands for a word of a group of which the index did not say which one it is. */
export const UNTOLD = 'a word of the group that was searched';

/**
 * What a marked word matched. For a search for any of a group (the concepts below a concept, the
 * polities with a name, the places of a region, a record with its names) the index gives the whole
 * group as the term that matched, for every word. Then it is what the word itself has: the token
 * of the group that it is linked to, so that a mention is counted under its concept or record;
 * else the class that it is tagged as (a name of the record that is not linked); else, for a word
 * that the index gives without its tags (it does for a word with a sign behind it), the group.
 */
function termOf(span: Span): string {
  const term = span.hitTerm ?? '';
  const group = term.replace(/^\(|\)$/g, '').split(' ');
  const isToken = (token: string) => LINK_TOKEN.test(token) || CLASS_TOKEN.test(token);
  if (group.length < 2 || !(term.startsWith('(') || group.some(isToken))) return term;
  const own = Object.entries(span.tokens).flatMap(([key, values]) => values.map((value) => `${key}:${value}`));
  // The link first: the group of a record with its names has the class of those names too.
  const linked = group.find((token) => LINK_TOKEN.test(token) && own.includes(token));
  if (linked) return linked;
  // Tagged, but not linked to what was searched: found by a name, inside a mention of its class.
  const tagged = own.find((token) => token.startsWith('nerClass:'));
  return tagged ?? (group.every(isToken) ? UNTOLD : term);
}

/**
 * Whether a marked word goes on the mention before it, given what stands between them.
 * - Linked to the same record or concept: one mention, also over one line break (a name of more words).
 * - Tagged as the same class, without a link: one mention on one line. The index has no mark for
 *   where a name ends, so two names right after each other are one; a list with a name per line is
 *   a mention per line.
 * - Different plain words: one mention (the words of a phrase).
 * - The same plain word twice, or two different records: two mentions.
 */
function joinsRun(last: string, term: string, between: string): boolean {
  if (last === term) return LINK_TOKEN.test(term) ? BETWEEN_WORDS.test(between) : CLASS_TOKEN.test(term) && ON_ONE_LINE.test(between);
  const isToken = (value: string) => LINK_TOKEN.test(value) || CLASS_TOKEN.test(value);
  return !isToken(last) && !isToken(term) && BETWEEN_WORDS.test(between);
}

/** Counts the mentions in highlight fragments (in the order of the text): a run of marked words is one. */
export function tallyFragments(fragments: string[], into: MentionTally = emptyTally()): MentionTally {
  let open: { terms: string[]; surface: string } | null = null;
  const close = () => {
    if (!open) return;
    into.total += 1;
    const term = open.terms.join(' ');
    into.byTerm.set(term, (into.byTerm.get(term) ?? 0) + 1);
    const surface = open.surface.replace(/\s+/g, ' ').trim().toLowerCase();
    into.bySurface.set(surface, (into.bySurface.get(surface) ?? 0) + 1);
    open = null;
  };
  for (const fragment of fragments) {
    // Text before the first hit: only white space keeps a run open from the fragment before.
    let between = '';
    let atStart = true;
    for (const segment of parseWords(fragment)) {
      if (typeof segment === 'string' || !segment.hit) {
        between += typeof segment === 'string' ? segment : segment.surface;
        continue;
      }
      const term = termOf(segment);
      const run = open as { terms: string[]; surface: string } | null;
      // Over the boundary of two passages only the same token: a name that the boundary cut.
      const last = run?.terms.at(-1) ?? '';
      if (run && (atStart ? !between.trim() && last === term && (LINK_TOKEN.test(term) || CLASS_TOKEN.test(term)) : joinsRun(last, term, between))) {
        run.surface += ` ${segment.surface}`;
        if (!run.terms.includes(term)) run.terms.push(term);
      } else {
        close();
        open = { terms: [term], surface: segment.surface };
      }
      between = '';
      atStart = false;
    }
    // A fragment that goes on after its last hit ends the run there.
    if (between.trim()) close();
  }
  close();
  return into;
}

function mergeTally(into: MentionTally, from: MentionTally): MentionTally {
  into.total += from.total;
  for (const [k, v] of from.byTerm) into.byTerm.set(k, (into.byTerm.get(k) ?? 0) + v);
  for (const [k, v] of from.bySurface) into.bySurface.set(k, (into.bySurface.get(k) ?? 0) + v);
  return into;
}

export const topEntries = (map: Map<string, number>, n: number) =>
  [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, count]) => ({ key, count }));

/** Mention tallies for specific documents (by persistent URI) under a query. */
export async function mentionsForDocuments(query: EsQuery, uris: string[], options: EsOptions & { mark?: EsQuery } = {}): Promise<Map<string, MentionTally>> {
  const out = new Map<string, MentionTally>();
  if (!uris.length) return out;
  const data = await esSearch<{ id: string }>('documents', {
    size: uris.length,
    _source: ['id'],
    query: { bool: { must: [query], filter: [{ terms: { id: uris } }] } },
    highlight: mentionHighlight(options.mark ?? query),
  }, options);
  for (const hit of data.hits.hits) out.set(hit._source.id, tallyFragments(hit.highlight?.annotatedText ?? []));
  return out;
}

export interface CountedDocument {
  id: string;
  identifier: string;
  title?: string;
  dateBegin?: string;
  settlement?: string;
  mentions: number;
}

export interface CorpusCount {
  mode: 'exact' | 'estimate';
  documents: number;
  /** Exact total, or the point estimate. */
  mentions: number;
  /** 95% confidence interval (estimate mode only). */
  interval?: [number, number];
  documentsCounted: number;
  /** Documents with more marked passages than are read: their mentions are a lower bound. */
  capped: number;
  tally: MentionTally;
  perDocument: CountedDocument[];
}

const SOURCE = ['id', 'identifier', 'title', DATE_BEGIN, 'settlement'];

/** Counts every matching document, in batches (search_after on the id keyword). `mark`: what is counted, when that is not all of the query. */
export async function countExact(query: EsQuery, documents: number, mark: EsQuery = query, batch = 100): Promise<CorpusCount> {
  const tally = emptyTally();
  const perDocument: CountedDocument[] = [];
  let capped = 0;
  let after: unknown[] | undefined;
  for (;;) {
    const data = await esSearch<Record<string, string>>('documents', {
      size: batch,
      _source: SOURCE,
      query,
      sort: [{ id: 'asc' }],
      ...(after ? { search_after: after } : {}),
      highlight: mentionHighlight(mark),
    });
    const hits = data.hits.hits as Array<(typeof data.hits.hits)[number] & { sort?: unknown[] }>;
    for (const hit of hits) {
      if ((hit.highlight?.annotatedText?.length ?? 0) >= MAX_FRAGMENTS) capped += 1;
      const docTally = tallyFragments(hit.highlight?.annotatedText ?? []);
      mergeTally(tally, docTally);
      perDocument.push({ ...pick(hit._source), mentions: docTally.total });
    }
    if (hits.length < batch) break;
    after = hits.at(-1)?.sort;
    if (!after) break;
  }
  return { mode: 'exact', documents, mentions: tally.total, documentsCounted: perDocument.length, capped, tally, perDocument };
}

/**
 * Estimates the total from a random sample of matching documents: mean mentions per document
 * times the number of documents, with a normal-approximation 95% interval (finite population
 * corrected). Mention counts are skewed (a few long registers mention a term hundreds of times),
 * so the interval is approximate.
 */
export async function countEstimate(query: EsQuery, documents: number, sampleSize: number, mark: EsQuery = query, seed = 20_250_101): Promise<CorpusCount> {
  const data = await esSearch<Record<string, string>>('documents', {
    size: sampleSize,
    _source: SOURCE,
    query: { function_score: { query, random_score: { seed, field: '_seq_no' }, boost_mode: 'replace' } },
    highlight: mentionHighlight(mark),
  });
  const tally = emptyTally();
  const perDocument: CountedDocument[] = [];
  let capped = 0;
  for (const hit of data.hits.hits) {
    if ((hit.highlight?.annotatedText?.length ?? 0) >= MAX_FRAGMENTS) capped += 1;
    const docTally = tallyFragments(hit.highlight?.annotatedText ?? []);
    mergeTally(tally, docTally);
    perDocument.push({ ...pick(hit._source), mentions: docTally.total });
  }
  const n = perDocument.length;
  const mean = n ? tally.total / n : 0;
  const variance = n > 1 ? perDocument.reduce((s, d) => s + (d.mentions - mean) ** 2, 0) / (n - 1) : 0;
  const fpc = documents > 1 ? Math.sqrt(Math.max(0, documents - n) / (documents - 1)) : 0;
  const half = 1.96 * documents * Math.sqrt(variance / Math.max(n, 1)) * fpc;
  const point = Math.round(mean * documents);
  return {
    mode: 'estimate',
    documents,
    mentions: point,
    interval: [Math.max(tally.total, Math.round(point - half)), Math.round(point + half)],
    documentsCounted: n,
    capped,
    tally,
    perDocument,
  };
}

function pick(source: Record<string, string>): Omit<CountedDocument, 'mentions'> {
  return { id: source.id, identifier: source.identifier, title: source.title, dateBegin: source[DATE_BEGIN], settlement: source.settlement || undefined };
}
