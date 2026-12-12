// Thesaurus concepts: labels, hierarchy and schemes. thesaurus-objects has per concept its preferred
// label (`label`: English, else Dutch), every label (`title`), the schemes it is in (`conceptScheme`)
// and every way to it from a top concept (`conceptPath`, "thesaurus:top|…|thesaurus:<id>"). A
// concept can be on several ways (steward's mate is below steward and below mate) and in several
// schemes, and a way often runs through the top concept of another scheme, so schemes and ways
// are two views, not one tree (DECISIONS.md 264 of the experimental portal). Narrower concepts and
// definitions come from the concept's JSON-LD record.

import { LruCache } from '../util/cache.ts';
import { fetchJson } from '../util/http.ts';
import { tokenTerm } from './compile.ts';
import { conceptToken } from './documentFields.ts';
import { esMsearch, esSearch } from './es.ts';
import { localId, parseId, uriFor, wayLevels } from './ids.ts';
import { labelOf } from './linkedart.ts';
import { labelsFor } from './lookup.ts';
import { allNames, conceptClause, displayName } from './records.ts';

type Json = Record<string, any>;

export interface ConceptRef {
  id: string;
  label: string;
}

/** A definition of a concept, with the reference that it cites. */
export interface Definition {
  text: string;
  source?: string;
}

export interface Concept extends ConceptRef {
  uri: string;
  type: 'Concept' | 'ConceptScheme';
  labels: { nl?: string; en?: string };
  /** Its definitions in English, else in Dutch: a concept with more senses has more of them. */
  definitions: Definition[];
  /** The language of those definitions; undefined without one. */
  definitionLanguage?: string;
  schemes: ConceptRef[];
  broader: ConceptRef[];
  /** Narrower concepts, or for a scheme its top concepts. */
  narrower: ConceptRef[];
}

const asArray = <T>(v: T | T[] | null | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const idOf = (uri: unknown): string => parseId(String(uri))?.id ?? String(uri).split(':').pop() ?? String(uri);

function languageValue(values: unknown, language: string): string | undefined {
  const hit = asArray(values as Json[]).find((v) => v && typeof v === 'object' && v['@language'] === language);
  return hit ? String(hit['@value']) : undefined;
}

/** The label of a concept as the index has it (`label` of thesaurus-objects): English, else Dutch, else any. */
const conceptLabelOf = (node: Json): string | null => languageValue(node.prefLabel, 'en') ?? languageValue(node.prefLabel, 'nl') ?? labelOf(node);

const refOf = (node: Json): ConceptRef => ({ id: idOf(node.id), label: conceptLabelOf(node) ?? idOf(node.id) });

export async function conceptRecord(id: string): Promise<Concept> {
  const uri = uriFor('thesaurus', id);
  const record = await fetchJson<Json>(uri);
  const type = asArray(record.type).includes('ConceptScheme') ? 'ConceptScheme' : 'Concept';
  return {
    id,
    uri,
    type,
    label: conceptLabelOf(record) ?? id,
    labels: { nl: languageValue(record.prefLabel, 'nl'), en: languageValue(record.prefLabel, 'en') },
    ...readDefinitions(record.definition),
    schemes: asArray(record.inScheme as Json[]).map(refOf),
    broader: asArray(record.broader as Json[]).map(refOf),
    narrower: asArray((type === 'ConceptScheme' ? record.hasTopConcept : record.narrower) as Json[]).map(refOf),
  };
}

/**
 * The definitions of a concept record: those in English, else those in Dutch, else the others. The
 * record says the language of each; the text of a definition ends with a note on where it is from
 * ("Cited from: … Reference: …"), which is read apart.
 */
export function readDefinitions(values: unknown): Pick<Concept, 'definitions' | 'definitionLanguage'> {
  const all = asArray(values as Json[]).filter((value) => value && typeof value === 'object' && typeof value['@value'] === 'string');
  const language = ['en', 'nl'].find((wanted) => all.some((value) => value['@language'] === wanted)) ?? (all[0]?.['@language'] as string | undefined);
  const definitions = all
    .filter((value) => value['@language'] === language)
    .map((value): Definition => {
      const whole = String(value['@value']);
      // The definition itself: up to the empty line before its note, or the note of the project in square brackets.
      const text = whole.split(/\n\s*\n|\n\[Globalise /)[0].trim();
      const reference = /\n(?:Reference|Referentie):\s*(.+)/.exec(whole)?.[1]?.trim();
      const source = reference ?? (/\[Globalise (?:definition|definitie)\]/i.test(whole) ? 'Globalise' : undefined);
      return { text, ...(source ? { source } : {}) };
    })
    // A note alone is no definition.
    .filter(({ text }) => text && !/^(?:Classified on|Geclassificeerd op):/.test(text));
  return { definitions, ...(definitions.length && language ? { definitionLanguage: language } : {}) };
}

const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)}…` : text);

/**
 * The definition of a concept as an answer gives it, the same in every tool: the first one with
 * its source, and the others when the concept has more senses. Without a record: that it is unknown.
 */
export function definitionFields(concept: Pick<Concept, 'definitions' | 'definitionLanguage'> | null): Record<string, unknown> {
  if (!concept) return { definition: null, definition_note: 'The record of the concept could not be read, so its definition is not known here.' };
  const [first, ...others] = concept.definitions;
  if (!first) return { definition: null };
  return {
    definition: cut(first.text, 600),
    ...(first.source ? { definition_from: first.source } : {}),
    ...(concept.definitionLanguage && concept.definitionLanguage !== 'en' ? { definition_language: concept.definitionLanguage } : {}),
    ...(others.length ? { other_definitions: others.slice(0, 5).map(({ text, source }) => (source ? `${cut(text, 300)} (${cut(source, 120)})` : cut(text, 300))), definitions_in_all: concept.definitions.length } : {}),
  };
}

const labelCache = new LruCache<string>(20_000, 6 * 60 * 60_000);

/**
 * Preferred labels for concept ids: from the index (one request for all), and for the few that are
 * not in it (the concept schemes) from their records.
 */
export async function conceptLabels(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean).map(localId))];
  const missing = unique.filter((id) => labelCache.get(id) === undefined);
  if (missing.length) {
    const indexed = await labelsFor('concepts', missing).catch(() => new Map<string, string | null>());
    const unknown: string[] = [];
    for (const id of missing) {
      const label = indexed.get(id);
      if (label) labelCache.set(id, label);
      else unknown.push(id);
    }
    await Promise.all(
      unknown.slice(0, 50).map(async (id) => {
        try {
          labelCache.set(id, (await conceptRecord(id)).label);
        } catch {
          // keep the id
        }
      }),
    );
  }
  return new Map(ids.filter(Boolean).map((id) => [id, labelCache.get(localId(id)) ?? localId(id)]));
}

/** The ways from a top concept to this concept, each as a list of concept ids (broad to narrow). */
export async function conceptPaths(id: string): Promise<string[][]> {
  const data = await esSearch<{ conceptPath?: string[] }>('concepts', { size: 1, _source: ['conceptPath'], query: { ids: { values: [`thesaurus:${localId(id)}`] } } });
  return (data.hits.hits[0]?._source.conceptPath ?? []).map(wayLevels);
}

export interface ResolvedConcept {
  id: string;
  label: string;
  method: string;
  /** Other concepts with the same label (labels recur across vocabularies). */
  alternatives?: Array<ConceptRef & { vocabulary?: string; uses: number }>;
}

/**
 * A concept given as id, URI or label. The same label often occurs in several vocabularies
 * ("Militaire beroepen" in Beroepen and in the Japan Glossary); then the most used one is taken
 * and the others are reported.
 */
export async function resolveConceptInput(input: string): Promise<ResolvedConcept> {
  const parsed = parseId(input.trim());
  if (parsed?.kind === 'thesaurus') {
    const record = await conceptRecord(parsed.id);
    return { id: parsed.id, label: record.label, method: 'concept id' };
  }
  const key = input.trim().toLowerCase();
  const data = await esSearch<{ title: unknown; label?: unknown }>('concepts', { size: 30, _source: ['title', 'label'], query: { match_phrase: { title: input } } });
  const exact = data.hits.hits.filter((hit) => allNames('concepts', hit._source).some((t) => t.toLowerCase() === key)).map((hit) => localId(hit._id));
  if (exact.length <= 1) {
    // Without a concept that has exactly this label: the best match of the words, which is a guess.
    const first = data.hits.hits[0];
    if (!first) throw new Error(`No thesaurus concept found for "${input}". Use browse_concepts or search_reference_data (kinds: ["concepts"]) to find its id.`);
    const id = exact[0] ?? localId(first._id);
    const label = (await conceptLabels([id])).get(id) ?? displayName('concepts', first._source, id);
    return { id, label, method: exact[0] ? 'the concept with exactly this label' : `no concept has exactly this label: took the best match, "${label}", which has these words in a longer label; check that it is the intended concept` };
  }

  const [uses, records] = await Promise.all([conceptUses(exact), Promise.all(exact.map((id) => conceptRecord(id).catch(() => null)))]);
  const candidates = exact
    .map((id, i) => ({ id, label: records[i]?.label ?? id, vocabulary: records[i]?.schemes[0]?.label, uses: uses.get(id) ?? 0 }))
    .sort((a, b) => b.uses - a.uses);
  const [best, ...others] = candidates;
  return {
    id: best.id,
    label: best.label,
    method: `label matches ${candidates.length} concepts; took the most used one${best.vocabulary ? ` (vocabulary ${best.vocabulary})` : ''}. Pass an id from alternatives to use another`,
    alternatives: others,
  };
}

/** Persons classified with each concept (narrower included) + documents linked to it, for choosing among homonyms. */
async function conceptUses(ids: string[]): Promise<Map<string, number>> {
  const filters = (make: (id: string) => Record<string, unknown>) => ({ filters: { filters: Object.fromEntries(ids.map((id) => [id, make(id)])) } });
  const responses = await esMsearch([
    {
      index: 'persons',
      body: {
        size: 0,
        aggs: { uses: filters((id) => ({ bool: { should: PERSON_CONCEPT_FIELDS.map((field) => conceptClause(field, id)), minimum_should_match: 1 } })) },
      },
    },
    {
      index: 'documents',
      body: {
        size: 0,
        aggs: {
          uses: filters((id) => ({
            bool: { should: [tokenTerm(conceptToken(id)), { match_phrase: { documentTypeIdPaths: id } }], minimum_should_match: 1 },
          })),
        },
      },
    },
  ]);
  return new Map(
    ids.map((id) => [id, responses.reduce((total, r) => total + Number((r as { aggregations?: Record<string, any> }).aggregations?.uses?.buckets?.[id]?.doc_count ?? 0), 0)]),
  );
}

/** The concept fields of person-objects: occupations (the Occupations scheme), other statuses, identities. */
export const PERSON_CONCEPT_FIELDS = ['personOccupation', 'personStatus', 'personIdentity'] as const;

/** The concept schemes (vocabularies) of the thesaurus, with the number of concepts in each (a concept can be in several). */
export async function conceptSchemes(): Promise<Array<ConceptRef & { identifier?: string; concepts: number; top_concepts: number }>> {
  const data = await esSearch('concepts', { size: 0, aggs: { schemes: { terms: { field: 'conceptScheme.tree', size: 200 } } } });
  const buckets: Array<{ key: string; doc_count: number }> = data.aggregations?.schemes?.buckets ?? [];
  return Promise.all(
    buckets.map(async (bucket) => {
      const id = localId(bucket.key);
      const record = await fetchJson<Json>(uriFor('thesaurus', id)).catch(() => null);
      return {
        id,
        label: (record && conceptLabelOf(record)) ?? id,
        ...(record?.identifier ? { identifier: String(record.identifier) } : {}),
        concepts: bucket.doc_count,
        top_concepts: asArray(record?.hasTopConcept).length,
      };
    }),
  );
}
