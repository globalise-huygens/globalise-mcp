// The object indices of the reference data (person-objects, place-objects, ship-objects,
// organization-objects, polity-objects, thesaurus-objects, conversion-objects) have one shape:
//
//   _id / id      "<kind>:<id>" (person:Person_100901) / the persistent URI on id.globalise.nl
//   label         the preferred label (persons: "Person Identified by …", so their name is title)
//   title         every recorded name or spelling
//   related       names of related records (places: of overlapping places; polities: of rulers)
//   dateBegin/End dates on the record (persons: birth or start of a status, death or its end;
//                 ships: building, voyages, ownership; polities, organisations, conversions)
//   place         ways to the places of the record, from broad to narrow, with `.tree`
//   <hierarchy>   ways to thesaurus concepts (personOccupation, shipClassification, …), with `.tree`
//
// A way is "thesaurus:a|thesaurus:b|thesaurus:c": the record has concept c, which is below b,
// below a. `.tree` holds every start of every way as a whole value (path_hierarchy tokenizer), so:
//   - a terms aggregation on `.tree` counts the records at or below every level;
//   - match_phrase on the field with "thesaurus:<id>" finds the records with that concept or one
//     below it, on any way (the key is split into tokens, which a phrase keeps together);
//   - an aggregation on the field itself fails ("Fielddata is disabled").
// See DECISIONS.md 259-269 of globalise-research-portal-experimental.

import type { IndexKey } from '../config.ts';
import { countOf, esMsearch, splitTitles } from './es.ts';
import { esId, localId, type EntityKind } from './ids.ts';

/** The kind of record in each object index, which is the prefix of its keys. */
const KIND_OF_INDEX: Partial<Record<IndexKey, EntityKind>> = {
  persons: 'person',
  places: 'place',
  ships: 'ship',
  organisations: 'group',
  polities: 'polity',
  concepts: 'thesaurus',
  conversions: 'conversion',
};

export const INDEX_OF_KIND: Partial<Record<EntityKind, IndexKey>> = Object.fromEntries(
  Object.entries(KIND_OF_INDEX).map(([index, kind]) => [kind, index as IndexKey]),
);

/** The key of a record in its object index. */
export function recordKey(index: IndexKey, id: string): string {
  const kind = KIND_OF_INDEX[index];
  return kind ? esId(kind, id) : id;
}

/** The name to show for a record of an object index: its preferred label, or for persons their first name. */
export function displayName(index: IndexKey, source: { label?: unknown; title?: unknown }, fallback: string): string {
  const titles = splitTitles(source.title);
  const label = typeof source.label === 'string' ? source.label.trim() : '';
  if (index === 'persons' || !label || / Identified by /.test(label)) return titles[0] ?? (label || fallback);
  return label;
}

/** Every name of a record: preferred label first, then the other recorded names. */
export function allNames(index: IndexKey, source: { label?: unknown; title?: unknown }): string[] {
  const titles = splitTitles(source.title);
  const label = displayName(index, source, '');
  return [...new Set([label, ...titles].filter(Boolean))];
}

/**
 * Records with every word of a name in one of their name fields; a word with `*` or `?` is a
 * pattern for one word of a name. The words are values of a query, never a query string: nothing
 * that is typed is read as syntax of the search server.
 */
export function namePatternClause(text: string, fields: readonly string[]): Record<string, unknown> {
  const inAny = (queries: Record<string, unknown>[]) => (queries.length === 1 ? queries[0] : { bool: { should: queries, minimum_should_match: 1 } });
  const words = text.split(/\s+/).filter(Boolean);
  return {
    bool: {
      must: words.map((word) =>
        inAny(fields.map((field) => (/[*?]/.test(word) ? { wildcard: { [field]: { value: word.toLowerCase(), case_insensitive: true } } } : { match: { [field]: { query: word } } }))),
      ),
    },
  };
}

/** Records with this concept, or one below it, in a hierarchy field (any way). */
export const conceptClause = (field: string, conceptId: string) => ({ match_phrase: { [field]: `thesaurus:${localId(conceptId)}` } });

/** Records linked to this place, or a place within it, in a field of ways to places. */
export const placeClause = (placeId: string, field = 'place') => ({ match_phrase: { [field]: `place:${localId(placeId)}` } });

/**
 * Records linked to a place, to a record that overlaps it (another sense of the same place: the
 * island, the Company's territory and the kingdom of one name are records of their own, and a
 * person is linked to one of them), or to a place within any of those.
 */
export const placeOrOverlapsClause = (place: { id: string; overlaps: string[] }) => {
  const clauses = [place.id, ...place.overlaps].map((id) => placeClause(id));
  return clauses.length === 1 ? clauses[0] : { bool: { should: clauses, minimum_should_match: 1 } };
};

/** A period the wrong way round is a mistake, not a search. */
export function checkYears(yearFrom?: number, yearTo?: number): void {
  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) throw new Error(`year_from (${yearFrom}) is after year_to (${yearTo}).`);
}

/**
 * Records whose dates touch a period: a begin or end date inside it, or a begin before it and an
 * end after it. Many records have only one of the two (a person with a birth date but no death).
 */
export function periodClause(yearFrom?: number, yearTo?: number): Record<string, unknown> | null {
  if (yearFrom === undefined && yearTo === undefined) return null;
  const range = {
    ...(yearFrom !== undefined ? { gte: `${yearFrom}-01-01T00:00:00` } : {}),
    ...(yearTo !== undefined ? { lte: `${yearTo}-12-31T23:59:59` } : {}),
  };
  const should: Record<string, unknown>[] = [{ range: { dateBegin: range } }, { range: { dateEnd: range } }];
  if (yearFrom !== undefined && yearTo !== undefined) {
    should.push({ bool: { filter: [{ range: { dateBegin: { lt: range.gte } } }, { range: { dateEnd: { gt: range.lte } } }] } });
  }
  return { bool: { should, minimum_should_match: 1 } };
}

/** The first and last date on a record, as years (the fields hold several dates each). */
export function yearSpan(source: { dateBegin?: unknown; dateEnd?: unknown }): { from: number | null; to: number | null } {
  const years = (value: unknown) =>
    (Array.isArray(value) ? value : value ? [value] : []).map((d) => Number(String(d).slice(0, 4))).filter((y) => Number.isFinite(y) && y > 0);
  const begin = years(source.dateBegin);
  const end = years(source.dateEnd);
  const all = [...begin, ...end];
  return { from: all.length ? Math.min(...all) : null, to: all.length ? Math.max(...all) : null };
}

/** Indices with a `place` field of ways, and what their places are. */
const PLACE_FIELD_INDICES: Array<{ index: IndexKey; name: string; places: string }> = [
  { index: 'persons', name: 'persons', places: 'places of birth, death, residence or service' },
  { index: 'ships', name: 'ships', places: 'places of building, voyages (departure, arrival), ownership, loss' },
  { index: 'organisations', name: 'organisations', places: 'seat or area' },
  { index: 'polities', name: 'polities', places: 'seat or area' },
  { index: 'conversions', name: 'conversions', places: 'place where the rate applied' },
];

/** How many records of each kind are linked to a place or to a place within it. */
export async function referenceRecordsAt(placeId: string): Promise<Record<string, unknown>> {
  const responses = await esMsearch(PLACE_FIELD_INDICES.map(({ index }) => ({ index, body: { size: 0, track_total_hits: true, query: placeClause(placeId) } })));
  return {
    ...Object.fromEntries(PLACE_FIELD_INDICES.map(({ name }, i) => [name, countOf(responses[i])])),
    note: `Records whose place field has ${placeId} at some level, so including places within it. ${PLACE_FIELD_INDICES.map((p) => `${p.name}: ${p.places}`).join('; ')}.`,
  };
}
