// What the values of a query refer to in the reference data. The text of the documents holds ids
// (place:GLOB2_894, thesaurus:<id>), not the names and labels that are typed, so before a query is
// compiled its values are looked up here, as resolveQuery.server.ts of the portal does:
//
//   an id in a field of its kind    place:GLOB2_937, person:Person_26312, profession:<uuid>: that
//                                   record itself (what a picked suggestion is in the portal)
//   a label in a concept field      every concept with that label, among the concepts of the field,
//                                   with every concept below them (the text has a token for a
//                                   concept itself, none for what is above it)
//   a name after polity:            every polity with that name, or with a ruler of that name
//   within:<place>                  the places of a region that the text is linked to (not in the portal)
//
// A record that is given by id can also be searched by its names (recordNames, withNames): the
// user chooses between the links of Globalise alone and the names as well.
//
// Each lookup is reported, so that an answer can say how its search was read.

import type { IndexKey } from '../config.ts';
import { LruCache } from '../util/cache.ts';
import { linkedQuery, lookupKey, nothingResolved, type Resolved } from './compile.ts';
import { ENTITY_CLASSES, FIELD_OF_KIND, fieldOf, findEventToken, languageCode, languageName, recordOf, settlementParts, type FieldSearch } from './documentFields.ts';
import { countBody, countOf, esMsearch, esSearch } from './es.ts';
import { esId, localId, parseId, wayLevels, type EntityKind } from './ids.ts';
import { resolveRegion, type RegionSpec } from './places.ts';
import { countEstimate } from './mentions.ts';
import { leaves, rewrite, type Node } from './query.ts';
import { allNames, displayName, recordKey } from './records.ts';

const labelCache = new LruCache<string | null>(20_000, 6 * 60 * 60_000);

/** Looks up display labels (preferred labels; persons: first name) for bare ids in one object index. Unknown ids map to null. */
export async function labelsFor(index: IndexKey, ids: string[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids.filter(Boolean).map(localId))];
  const missing = unique.filter((id) => labelCache.get(`${index}:${id}`) === undefined);
  for (let i = 0; i < missing.length; i += 500) {
    const batch = missing.slice(i, i + 500);
    const data = await esSearch<Record<string, unknown>>(index, { size: batch.length, _source: ['label', 'title'], query: { ids: { values: batch.map((id) => recordKey(index, id)) } } });
    for (const hit of data.hits.hits) labelCache.set(`${index}:${localId(hit._id)}`, displayName(index, hit._source, localId(hit._id)));
    for (const id of batch) if (labelCache.get(`${index}:${id}`) === undefined) labelCache.set(`${index}:${id}`, null);
  }
  return new Map(ids.filter(Boolean).map((id) => [id, labelCache.get(`${index}:${localId(id)}`) ?? null]));
}

/** All names recorded for a record (preferred label first), from its object index. */
export async function variantsFor(index: IndexKey, id: string): Promise<string[]> {
  const data = await esSearch<Record<string, unknown>>(index, { size: 1, _source: ['label', 'title'], query: { ids: { values: [recordKey(index, id)] } } });
  const hit = data.hits.hits[0];
  return hit ? allNames(index, hit._source) : [];
}

// --- Concepts -----------------------------------------------------------------------------

// As many concepts or records as a typed name is looked up for. A name that more of them have is
// not searched with a part of them.
const MAX_CONCEPTS = 1000;
const MAX_RECORDS = 300;
// More values that are looked up than anyone writes; a query with more is not a search (as in the portal).
const MAX_LOOKUPS = 50;

/** Concepts at or below any of these, at any level of a way through the thesaurus. */
const atOrBelow = (ids: readonly string[]) => ({ bool: { should: ids.map((id) => ({ match_phrase: { conceptPath: esId('thesaurus', id) } })), minimum_should_match: 1 } });

/** Concepts at or below one of the concepts at the top of what a field is about: the ways that start there (as the portal filters them). */
const belowRoots = (roots: readonly string[]) => ({ terms: { 'conceptPath.tree': roots.map((root) => esId('thesaurus', root)) } });

// As many concepts as one answer of the search server has. The thesaurus has some 9,300.
const MAX_BELOW = 10_000;

/**
 * Each of the given concepts with every concept below it, in one request: the concepts that a
 * search for it names. The portal names only those of them that a text is tagged with, which it
 * counts once an hour; here all of them are named, which finds the same: a concept that no text is
 * tagged with matches nothing.
 */
export async function conceptFamilies(ids: string[]): Promise<Map<string, string[]>> {
  const families = new Map(ids.map((id) => [id, new Set([id])]));
  if (!ids.length) return new Map();
  const data = await esSearch<{ conceptPath?: string[] }>('concepts', { size: MAX_BELOW, track_total_hits: true, _source: ['conceptPath'], query: atOrBelow(ids) });
  // A part of the concepts would be a search for a part of the group, without a word about it.
  if (data.hits.total.value > data.hits.hits.length) throw new Error(`These concepts have ${data.hits.total.value} concepts below them; a search names ${MAX_BELOW} at most. Search a narrower concept (browse_concepts shows what is below one).`);
  for (const hit of data.hits.hits) {
    // A way ends at the concept itself: it is below every concept on a way to it.
    for (const way of hit._source.conceptPath ?? []) for (const level of wayLevels(way)) families.get(level)?.add(localId(hit._id));
  }
  return new Map([...families].map(([id, family]) => [id, [...family]]));
}

/** The given concepts with every concept below them. */
async function conceptsWithBelow(ids: string[]): Promise<string[]> {
  return [...new Set([...(await conceptFamilies(ids)).values()].flat())];
}

function tooMany(text: string, total: number, most: number): Error {
  return new Error(`“${text}” is in the name of ${total} records; a search looks up ${most} at most. Give a fuller name, or an id from search_reference_data.`);
}

/**
 * The concepts with a label, at or below the roots of a field. A concept whose label is exactly
 * the text goes before those that have it in a longer label: koopman is the merchant, not also
 * every "koopman van …".
 */
async function conceptsLabelled(text: string, isPattern: boolean, roots?: readonly string[]): Promise<Array<{ id: string; label: string }>> {
  const named = isPattern ? { wildcard: { title: { value: text.toLowerCase() } } } : { match_phrase: { title: text } };
  const data = await esSearch<{ title?: unknown; label?: unknown }>('concepts', {
    size: MAX_CONCEPTS,
    track_total_hits: true,
    _source: ['title', 'label'],
    query: roots ? { bool: { must: [named], filter: [belowRoots(roots)] } } : named,
  });
  if (data.hits.total.value > MAX_CONCEPTS) throw tooMany(text, data.hits.total.value, MAX_CONCEPTS);
  const concepts = data.hits.hits.map((hit) => ({ id: localId(hit._id), label: displayName('concepts', hit._source, localId(hit._id)), names: allNames('concepts', hit._source).map((name) => name.toLowerCase()) }));
  const exact = concepts.filter(({ names }) => names.includes(text.trim().toLowerCase()));
  return (exact.length && !isPattern ? exact : concepts).map(({ id, label }) => ({ id, label }));
}

/** The polities with a name: their own, or that of a ruler (`related`). */
async function politiesNamed(text: string, isPattern: boolean): Promise<Array<{ id: string; label: string }>> {
  const named = (field: string) => (isPattern ? { wildcard: { [field]: { value: text.toLowerCase() } } } : { match_phrase: { [field]: text } });
  const data = await esSearch<{ label?: unknown; title?: unknown }>('polities', {
    size: MAX_RECORDS,
    track_total_hits: true,
    _source: ['label', 'title'],
    query: { bool: { should: [named('title'), named('related')], minimum_should_match: 1 } },
  });
  if (data.hits.total.value > MAX_RECORDS) throw tooMany(text, data.hits.total.value, MAX_RECORDS);
  return data.hits.hits.map((hit) => ({ id: localId(hit._id), label: displayName('polities', hit._source, localId(hit._id)) }));
}

// --- Regions ------------------------------------------------------------------------------

export interface Resolution {
  field: string;
  input: string;
  resolved_to?: string;
  method: string;
  /** For regions: which places were used, and how. */
  region?: RegionSummary;
}

export interface RegionSummary {
  description: string;
  places_in_region: number;
  places_linked_in_text: number;
  /** The places mentioned in most documents (documents across the whole corpus). */
  top_linked_places: string[];
  overlaps_followed?: string[];
  notes?: string[];
}

/** Resolves a region to the place ids to search for, with an account for the user. */
export async function regionIds(spec: RegionSpec, field = 'region'): Promise<{ ids: string[]; resolution: Resolution }> {
  const region = await resolveRegion(spec);
  const ids = region.linked.map((n) => n.id);
  const summary: RegionSummary = {
    description: region.description,
    places_in_region: region.members.length,
    places_linked_in_text: ids.length,
    top_linked_places: region.linked.slice(0, 12).map((n) => `${n.label} (${n.id}): ${n.documents} documents`),
    ...(region.overlapsFollowed.length
      ? { overlaps_followed: region.overlapsFollowed.slice(0, 15).map((o) => `${o.from} overlaps ${o.to}`).concat(region.overlapsFollowed.length > 15 ? [`… ${region.overlapsFollowed.length - 15} more`] : []) }
      : {}),
    ...(region.notes.length ? { notes: region.notes } : {}),
  };
  if (!ids.length) {
    throw new Error(`The region ${region.description} contains ${region.members.length} place record(s), but none of them is linked to mentions in the text, so no document can match. Try a larger region or explore_places to see what it contains.`);
  }
  return {
    ids,
    resolution: {
      field,
      input: JSON.stringify(spec),
      resolved_to: `${ids.length} place ids`,
      method: 'region → every place record inside it (part-of hierarchy and/or coordinates) → mentions linked to any of those ids in the text',
      region: summary,
    },
  };
}

// --- A whole query ------------------------------------------------------------------------

export interface ResolvedQuery {
  /** The tree with every id replaced by its record: a search by identity. */
  tree: Node | null;
  resolved: Resolved;
  /** How each value was read, for the answer. */
  resolutions: Resolution[];
}

const listed = (items: Array<{ id: string; label: string }>, most = 6) =>
  items.slice(0, most).map(({ id, label }) => `${label} (${id})`).join(', ') + (items.length > most ? `, … ${items.length - most} more` : '');

const classes = (search: Extract<FieldSearch, { classes?: unknown }>) => (search.classes ?? []).map((c) => ENTITY_CLASSES[c]).join(' or ');

/**
 * Looks up what the values of a query refer to. An id in a field of its kind becomes that record
 * (with its label); labels, names and regions are looked up for the compiler.
 */
export async function resolveQuery(input: Node | null): Promise<ResolvedQuery> {
  const resolved = nothingResolved();
  const resolutions: Resolution[] = [];
  if (!input) return { tree: null, resolved, resolutions };

  // 1. Ids as the value of a field of their kind are the records themselves. A picked record
  // (a pill) is looked up as well: its label is that of the record, not what the pill says.
  const recordIds = new Map<IndexKey, string[]>();
  const RECORD_KINDS: EntityKind[] = ['person', 'place', 'ship', 'group', 'polity', 'thesaurus'];
  const idOf = (node: Node, field: string | null): { index: IndexKey; kind: EntityKind; id: string } | null => {
    const of = node.type === 'entity' ? node.field : field;
    const value = node.type === 'entity' ? node.id : node.type === 'term' || node.type === 'phrase' ? node.value : null;
    if (!of || value === null) return null;
    const record = recordOf(fieldOf(of).search);
    // A place that is no record of ours (GeoNames, from a filter of the portal) has an address as its id.
    const parsed = record && !value.includes('://') ? parseId(value) : null;
    if (!record || !parsed || !RECORD_KINDS.includes(parsed.kind)) return null;
    if (parsed.kind !== record.kind) {
      const own = FIELD_OF_KIND[parsed.kind];
      throw new Error(`${parsed.id} is the id of a ${parsed.kind === 'group' ? 'organisation' : parsed.kind === 'thesaurus' ? 'concept' : parsed.kind}, so it can’t be the value of “${of}:”. Write ${own}:${parsed.id}${parsed.kind === 'thesaurus' ? ' (or the field of its kind: profession:, status:, commodity:, …)' : ''}.`);
    }
    return { index: record.index, kind: record.kind, id: parsed.id };
  };
  rewrite(input, (node, field) => {
    const found = idOf(node, field);
    if (found) recordIds.set(found.index, [...(recordIds.get(found.index) ?? []), found.id]);
    return node;
  });
  const labels = new Map<IndexKey, Map<string, string | null>>(
    await Promise.all([...recordIds].map(async ([index, ids]) => [index, await labelsFor(index, ids).catch(() => new Map<string, string | null>())] as const)),
  );
  // An id that the reference data does not have is no record: said, not searched as one. (When a
  // text is linked to it all the same, it is searched, with a note.)
  const unknown: Array<{ kind: EntityKind; id: string; index: IndexKey }> = [];
  rewrite(input, (node, field) => {
    const found = idOf(node, field);
    if (found && labels.get(found.index)?.get(found.id) === null && !unknown.some((u) => u.kind === found.kind && u.id === found.id)) unknown.push(found);
    return node;
  });
  const linkedToUnknown = new Map<string, number>();
  if (unknown.length) {
    const counts = await esMsearch(unknown.map(({ kind, id }) => ({ index: 'documents' as const, body: countBody(linkedQuery(kind, id) ?? { match_none: {} }) })));
    unknown.forEach(({ kind, id }, at) => linkedToUnknown.set(esId(kind, id), countOf(counts[at])));
    const none = unknown.filter(({ kind, id }) => !linkedToUnknown.get(esId(kind, id)));
    if (none.length) {
      throw new Error(`The reference data has no record with the id ${none.map(({ id }) => id).join(', ')}, and no text is linked to it. Find the id of a person, place, ship, organisation, polity or concept with search_reference_data.`);
    }
  }
  const tree = rewrite(input, (node, field) => {
    const found = idOf(node, field);
    if (!found) return node;
    const given = node.type === 'entity' ? node.label : found.id;
    return { type: 'entity', field: node.type === 'entity' ? node.field : field!, id: esId(found.kind, found.id), label: labels.get(found.index)?.get(found.id) ?? given };
  });

  const lookups = leaves(tree).filter(({ field, node }) => field && ['concept', 'link', 'region'].includes(fieldOf(field).search.by) && node.type !== 'any' && node.type !== 'year').length;
  if (lookups > MAX_LOOKUPS) throw new Error(`A query can have ${MAX_LOOKUPS} concepts, polities and regions that are looked up at most; this one has ${lookups}.`);

  // 2. What each value stands for.
  const seen = new Set<string>();
  await Promise.all(
    leaves(tree).map(async ({ field, node }) => {
      if (!field || node.type === 'any' || node.type === 'year') return;
      const { name, search } = fieldOf(field);
      if (node.type === 'fuzzy' || node.type === 'regex') return;
      const key = lookupKey(name, node);
      if (seen.has(key)) return;
      seen.add(key);
      const text = node.type === 'entity' ? node.label : node.value;
      const isPattern = node.type === 'wildcard';
      const note = (resolution: Omit<Resolution, 'field' | 'input'>) => resolutions.push({ field: name, input: node.type === 'entity' ? localId(node.id) : text, ...resolution });

      switch (search.by) {
        case 'mention':
          if (node.type === 'entity' && node.id.includes('://')) {
            return void note({ resolved_to: `${node.label}: no record of Globalise (${node.id})`, method: `a place outside the reference data has no record of its own, so no text is linked to it: this finds nothing. For its name as words, write ${name}:"${node.label}"` });
          }
          if (node.type === 'entity') {
            const withoutRecord = linkedToUnknown.get(node.id);
            note({
              resolved_to: withoutRecord ? `${localId(node.id)}: the reference data has no record with this id, but ${withoutRecord} documents are linked to it` : `${node.label} (${localId(node.id)})`,
              method: `by identity: the words that the text links to this record, in any spelling${search.linkedInClasses ? `, where they are tagged as ${classes(search)}` : ''}; mentions that were not linked to it are missed`,
            });
          } else {
            note({ method: `by name: these words inside a mention tagged as ${classes(search)}, linked or not, in this spelling only${search.link ? `; for every spelling of one ${search.link === 'group' ? 'organisation' : search.link}, give its id (search_reference_data)` : ''}` });
          }
          return;
        case 'link': {
          if (node.type === 'entity') return void note({ resolved_to: `${node.label} (${localId(node.id)})`, method: 'the words that the text links to this record; few mentions are linked to a polity' });
          const records = await politiesNamed(text, isPattern);
          resolved.records.set(key, records.map((record) => record.id));
          return void note({ resolved_to: records.length ? listed(records) : 'no polity with this name', method: 'every polity with this name, or with a ruler of this name, each where a word of the text is linked to it (few are); for the name as words use organisation: or place:' });
        }
        case 'concept': {
          // A wildcard in a field with classes is about the words of its mentions, not about labels.
          if (isPattern && search.classes) return void note({ method: `words that fit the pattern inside a mention tagged as ${classes(search)}` });
          const concepts = node.type === 'entity' ? [{ id: localId(node.id), label: node.label }] : await conceptsLabelled(text, isPattern, search.roots);
          const ids = concepts.map((concept) => concept.id);
          const withNarrower = search.inText ? await conceptsWithBelow(ids) : ids;
          resolved.concepts.set(key, { ids, withNarrower });
          const which = node.type === 'entity' ? 'this concept' : `every concept with this label${search.roots ? ` among the concepts of ${name}:` : ''}`;
          const asWords = node.type !== 'entity' && search.classes ? `; also the word itself inside a mention tagged as ${classes(search)}` : '';
          if (!concepts.length) {
            return void note({ resolved_to: 'no concept with this label', method: `no concept${search.roots ? ` among those of ${name}:` : ''} has this label${asWords ? `, so only the word itself is searched, inside a mention tagged as ${classes(search)}` : ': this finds nothing'}. search_reference_data (kinds: ["concepts"]) and browse_concepts find concepts` });
          }
          return void note({
            resolved_to: listed(concepts),
            method: search.inText
              ? `${which}, with the ${withNarrower.length - ids.length || 'no'} concept(s) below ${ids.length === 1 ? 'it' : 'them'} (browse_concepts lists them), where a word of the text is linked to one of them${asWords}`
              // The document has the way to its type, so a type is found with every type below it.
              : `${which}, as the type of the document, with every type below ${ids.length === 1 ? 'it' : 'them'}`,
          });
        }
        case 'region': {
          const { ids, resolution } = await regionIds({ within: node.type === 'entity' ? localId(node.id) : text }, name);
          resolved.regions.set(key, ids);
          return void resolutions.push({ ...resolution, input: text });
        }
        case 'event':
          return void note({ resolved_to: findEventToken(text)?.label, method: 'words tagged as an event of this class or category of the event ontology' });
        case 'keyword':
          if (search.language && !isPattern) {
            const code = languageCode(text);
            return void note({ resolved_to: `${code} (${languageName(code)})`, method: 'language of the document (ISO 639-3 code in the index); a document can have several' });
          }
          if (search.separator) return void note({ resolved_to: settlementParts(text).join(' | '), method: 'place of writing by name (any case); a document sent from more than one settlement ("Batavia,Surat") is found by each of them' });
          return;
        default:
      }
    }),
  );
  return { tree, resolved, resolutions };
}

// --- A record by its links, or by its names as well ---------------------------------------

/**
 * How a record that is given by id is found in the text: by the mentions that the data links to
 * it (what the portal does for a picked record), or also by its names. The first relies on the
 * automatic linking of Globalise; the second also finds mentions that were not linked, and
 * homonyms. The user chooses: the tools report both.
 */
export type RecordMatching = 'links' | 'links_and_names';

export interface RecordNames {
  field: string;
  /** The key of the record: person:Person_26454. */
  id: string;
  label: string;
  /** The names of the record in the reference data. */
  recorded: string[];
  /** The spellings that the text links to the record and that look like one of its names, most frequent first: its variants as they are written. */
  linkedSpellings: string[];
  /** The other spellings that the text links to it: as likely a wrong link as a variant, so not searched. */
  otherLinkedSpellings: string[];
}

const MAX_SPELLINGS = 25;
const SPELLING_SAMPLE = 100;
const spellingKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();
const letters = (name: string) => (name.match(/\p{L}/gu) ?? []).length;

/** Whether a field takes a record that can also be searched by name: a person, place, ship, organisation or polity. */
const namedRecord = (search: FieldSearch): IndexKey | null =>
  (search.by === 'mention' && search.link && !search.linkedInClasses) || search.by === 'link' ? (recordOf(search)?.index ?? null) : null;

/** How many letters two words differ (Levenshtein). */
function difference(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

// The words of a name as they are compared: without the differences of spelling that say nothing
// in these texts. `letters`: i/j/y, u/v/w, c/k, s/z, th/t as one; `sounds`: also ae/aa and a
// double vowel as one (Zwaerdecroon, Seeventhien).
interface Word {
  letters: string;
  sounds: string;
}
const wordsOf = (name: string): Word[] =>
  name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => {
      const letters = word.replace(/ij/g, 'y').replace(/[jy]/g, 'i').replace(/[vw]/g, 'u').replace(/ck|[cq]/g, 'k').replace(/z/g, 's').replace(/th/g, 't');
      return { letters, sounds: letters.replace(/ae/g, 'a').replace(/([aeou])\1/g, '$1') };
    });

/**
 * Whether a spelling that the text links to a record looks like a name of it, so that it can be
 * searched as a name of the record:
 * - each of its words of four letters or more is a word of one of the names, give or take a letter
 *   in four (none in a word under five letters), or the start or the end of one (Comp for
 *   Compagnie, Oost Jndische for Oostindische, Swaarde Croon);
 * - one of them is, in that way, the last word of a name: the word that tells it apart. A first
 *   name and a patronymic alone (Jan Jansz for Jan Jansz Lemmet) are every man of that name;
 * - no word is a name with an ending that makes another word of it (Javaan, Javaanse, Bataviase);
 *   a plural or a case is the name still (-s, -n, -en, -e).
 */
export function resembles(spelling: string, names: string[]): boolean {
  const known = names.map(wordsOf).filter((words) => words.length);
  const all = known.flat();
  const last = known.map((words) => words.at(-1)!);
  const words = wordsOf(spelling).filter((word) => word.sounds.length >= 4);
  const allowed = (length: number) => (length < 5 ? 0 : length < 8 ? 1 : Math.floor(length / 4));
  const derived = (word: Word, name: Word) => word.letters.length > name.letters.length && word.letters.startsWith(name.letters) && !/^(?:s|n|en|e)$/.test(word.letters.slice(name.letters.length));
  const alike = (word: Word, name: Word) => !derived(word, name) && difference(word.sounds, name.sounds) <= allowed(Math.max(word.sounds.length, name.sounds.length));
  const partOf = ({ sounds: word }: Word, { sounds: name }: Word) => name.length > word.length && [name.slice(0, word.length), name.slice(-word.length)].some((part) => difference(word, part) <= allowed(word.length));
  const fits = (word: Word, among: Word[]) => among.some((name) => alike(word, name) || partOf(word, name));
  return words.length > 0 && words.every((word) => fits(word, all)) && words.some((word) => fits(word, last));
}

/**
 * The names to search a record by: those of its record, and the spellings that the text links to
 * it in a random sample of its documents, where they look like one of those names. The linking is
 * automatic: a spelling that is linked to a record can be another name altogether (Jappan to
 * Java), and searching it by name would find that other thing. A spelling that is linked once
 * only is left out.
 */
async function namesOfRecord(field: string, id: string, label: string, index: IndexKey): Promise<RecordNames> {
  const linked = linkedQuery(parseId(id)?.kind ?? 'document', localId(id));
  const [recorded, sample] = await Promise.all([
    variantsFor(index, localId(id)).catch(() => [label]),
    linked ? countEstimate(linked, SPELLING_SAMPLE, SPELLING_SAMPLE).catch(() => null) : null,
  ]);
  const names = recorded.filter((name) => letters(name) >= 3 && !/ Identified by /.test(name));
  const known = new Set(names.map(spellingKey));
  const spellings = [...(sample?.tally.bySurface ?? [])]
    .filter(([spelling, count]) => count > 1 && letters(spelling) >= 4 && !known.has(spellingKey(spelling)))
    .sort((a, b) => b[1] - a[1])
    .map(([spelling]) => spelling);
  const alike = spellings.filter((spelling) => resembles(spelling, names));
  return { field, id, label, recorded: names, linkedSpellings: alike.slice(0, MAX_SPELLINGS), otherLinkedSpellings: spellings.filter((spelling) => !alike.includes(spelling)).slice(0, MAX_SPELLINGS) };
}

/** The names of every record that a query picks by id, by the key of its value in the query. */
export async function recordNames(tree: Node | null): Promise<Map<string, RecordNames>> {
  const out = new Map<string, RecordNames>();
  await Promise.all(
    leaves(tree).map(async ({ node }) => {
      const index = node.type === 'entity' ? namedRecord(fieldOf(node.field).search) : null;
      if (node.type !== 'entity' || !index || out.has(lookupKey(node.field, node))) return;
      out.set(lookupKey(node.field, node), await namesOfRecord(node.field, node.id, node.label, index));
    }),
  );
  return out;
}

/**
 * The query with every picked record also searched by its names: the pill, or any of the names
 * as words inside a tagged name of its kind (`person:(@{…} OR "hendrick zwaardecroon" OR …)`). A
 * polity has no class of its own in the text: its names are searched as an organisation or a place.
 */
export function withNames(tree: Node, names: Map<string, RecordNames>): Node {
  const anyOf = (clauses: Node[]): Node => (clauses.length === 1 ? clauses[0] : { type: 'or', clauses });
  return (
    rewrite(tree, (node, field) => {
      const found = node.type === 'entity' ? names.get(lookupKey(node.field, node)) : undefined;
      if (node.type !== 'entity' || !found) return node;
      const phrases = [...found.recorded, ...found.linkedSpellings].map((value): Node => ({ type: 'phrase', value }));
      if (!phrases.length) return node;
      if (fieldOf(node.field).search.by === 'mention') {
        return field === null ? { type: 'field', field: node.field, clause: anyOf([node, ...phrases]) } : anyOf([node, ...phrases]);
      }
      // Between the brackets of polity:( … ) there is no place for a name as words.
      if (field !== null) return node;
      return anyOf([node, { type: 'field', field: 'organisation', clause: anyOf(phrases) }, { type: 'field', field: 'place', clause: anyOf(phrases) }]);
    }) ?? tree
  );
}
