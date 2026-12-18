// Corpus-wide statistics, computed live from the search indices (nothing is hard-coded), so the
// figures follow every re-index.
//
// MAINTENANCE: the Globalise search indices are still being developed. When fields are added,
// renamed or removed, update the definitions below (DOCUMENT_COUNTS, REFERENCE_INDICES,
// PERSON_COUNTS, MENTION_ESTIMATES, placeFigures) and the NOT_AVAILABLE list, which tells the model what cannot
// be computed yet. Remove an entry from NOT_AVAILABLE once a figure becomes computable.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config, INDICES, type IndexKey } from '../config.ts';
import { conceptSchemes } from '../globalise/concepts.ts';
import { countBody, countOf, esMsearch, esSearch, type EsQuery } from '../globalise/es.ts';
import { ANY_EVENT_TOKENS, categoryToken, classToken, countParts, DATE_BEGIN, DATE_END, ENTITY_CLASSES, EVENT_CATEGORIES, EVENT_TYPES, eventToken, languageName, LEAST_LINKED, TRANSLATION_FIELD, type EntityClass, type EventCategory } from '../globalise/documentFields.ts';
import { countEstimate } from '../globalise/mentions.ts';
import { placeGraph } from '../globalise/places.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';

const TEXT = 'annotatedText';

/** Documents with a word that carries a token of this kind (the key of the token, as documentFields.ts lists them). */
const linkedTo = (key: string): EsQuery => ({ prefix: { [TEXT]: `${key}:` } });
const tagged = (entityClass: EntityClass): EsQuery => ({ term: { [TEXT]: classToken(entityClass) } });

/** Documents index: number of documents with … */
const DOCUMENT_COUNTS: Record<string, EsQuery> = {
  // Documents without a place of writing have settlement "" rather than no value.
  with_place_of_writing: { bool: { filter: { exists: { field: 'settlement' } }, must_not: { term: { settlement: '' } } } },
  with_document_type: { exists: { field: 'documentTypeIdPaths' } },
  // Any word: some documents have an empty translation, which counts as a value.
  with_translation: { wildcard: { [TRANSLATION_FIELD]: { value: '*' } } },
  with_language: { exists: { field: 'language' } },
  with_place_name: tagged('loc_name'),
  with_linked_place: linkedTo('place'),
  with_person_name: tagged('per_name'),
  with_linked_person: linkedTo('person'),
  with_ship_name: tagged('ship'),
  with_linked_ship: linkedTo('ship'),
  with_organisation: tagged('org'),
  with_linked_organisation: linkedTo('group'),
  with_linked_polity: linkedTo('polity'),
  with_linked_concept: linkedTo('thesaurus'),
  with_event: { terms: { [TEXT]: ANY_EVENT_TOKENS } },
};

/** Reference indices counted as "records". */
const REFERENCE_INDICES: Array<[string, IndexKey]> = [
  ['persons', 'persons'],
  ['places', 'places'],
  ['ships', 'ships'],
  ['organisations', 'organisations'],
  ['polities', 'polities'],
  ['thesaurus_concepts', 'concepts'],
  ['conversions', 'conversions'],
];

/** person-objects: number of person records with … */
const PERSON_COUNTS: Record<string, EsQuery> = {
  with_occupation: { exists: { field: 'personOccupation' } },
  with_status: { exists: { field: 'personStatus' } },
  with_identity: { exists: { field: 'personIdentity' } },
  with_relation: { exists: { field: 'personRelation' } },
  with_polity: { exists: { field: 'personPolity' } },
  with_place: { exists: { field: 'place' } },
  with_place_record: { prefix: { 'place.tree': 'place:' } },
  with_dates: { bool: { should: [{ exists: { field: 'dateBegin' } }, { exists: { field: 'dateEnd' } }], minimum_should_match: 1 } },
};

/** Mention-level figures (runs of tagged words), estimated from a random sample of documents. */
const MENTION_ESTIMATES: Record<string, { query: EsQuery; description: string }> = {
  place_names: { query: tagged('loc_name'), description: 'mentions tagged as the name of a place' },
  linked_places: { query: linkedTo('place'), description: 'mentions linked to a place record (names and words derived from them)' },
  person_names: { query: tagged('per_name'), description: 'mentions tagged as the name of a person' },
  linked_persons: { query: linkedTo('person'), description: 'mentions linked to a person record' },
  linked_ships: { query: linkedTo('ship'), description: 'mentions linked to a ship record' },
  organisations: { query: tagged('org'), description: 'mentions tagged as an organisation' },
  linked_organisations: { query: linkedTo('group'), description: 'mentions linked to an organisation record' },
  occupations: { query: tagged('prf'), description: 'mentions tagged as an occupation, rank or title' },
  linked_concepts: { query: linkedTo('thesaurus'), description: 'mentions linked to a thesaurus concept' },
  // As event:* and with_event: the tokens of the categories, which every event of the ontology has.
  events: { query: { terms: { [TEXT]: ANY_EVENT_TOKENS } }, description: 'mentions tagged as an event' },
};

/** What the indices cannot answer yet, and why. Keep this in step with the indices. */
const NOT_AVAILABLE = [
  'Most-mentioned persons, ships or concepts across the corpus: the links are stored inside the text field, which cannot be aggregated. Count one at a time with count_mentions, get_record (corpus_usage) or search_reference_data. (Places can be ranked, because their ids are few enough to ask one by one: see place_records.most_mentioned and analyze_distribution dimension "place".)',
  `Mentions that are linked to no record: a name is tagged wherever it is recognised, but linked only where the data knows who or what is meant. Linked least: ${LEAST_LINKED}; search those by name.`,
  'Places mentioned in the text that have no record in the place index: their mentions cannot be ranked or put on a map.',
  'The participants of an event (who did what to whom, where): the index marks the words that express an event with its class; it does not hold the roles.',
  'Document-level professions: the index has none (professionIdPaths is empty); occupations are found in the text, with profession:.',
  'Pages and languages per page: the index holds documents with a scan count and the languages of each document, not pages.',
];

type Args = { annotation_classes?: boolean; estimate_mentions?: boolean; sample_size?: number };

export function registerCorpusStatistics(server: McpServer) {
  server.registerTool(
    'corpus_statistics',
    {
      title: 'Statistics of the Globalise data',
      description:
        'Live overview figures of the whole dataset: documents, scans, inventories and date range; how many documents have a place of writing, document type, translation, tagged names and mentions linked to places, persons, ships, organisations, polities and concepts, and events; the number of records per kind of reference data (persons, places, ships, organisations, polities, concepts per vocabulary); person records with occupation/status/identity. Optionally documents per class of what is tagged and per event class, and sample-based estimates of the number of tagged and linked mentions. Also lists what cannot be computed yet. Use for "how much is in Globalise" questions and to put other counts in proportion.',
      inputSchema: {
        annotation_classes: z.boolean().default(false).describe('Also count documents per class of what is tagged (name of a person, occupation, commodity, ...: 15 classes) and per event class of the event ontology (75 classes in 7 categories).'),
        estimate_mentions: z.boolean().default(false).describe('Also estimate the number of tagged and linked mentions (not documents) from a random sample; slower.'),
        sample_size: z.number().int().min(50).max(500).default(200).describe('Documents per sample for mention estimates.'),
      },
      annotations: { ...READ_ONLY, title: 'Corpus statistics' },
    },
    safe(async (args: Args) => {
      const documentKeys = Object.keys(DOCUMENT_COUNTS);
      const personKeys = Object.keys(PERSON_COUNTS);
      const classes = args.annotation_classes ? (Object.keys(ENTITY_CLASSES) as EntityClass[]) : [];
      const categories = args.annotation_classes ? (Object.keys(EVENT_CATEGORIES) as EventCategory[]) : [];
      const events = args.annotation_classes ? EVENT_TYPES : [];
      const tokenCount = (token: string) => ({ index: 'documents' as const, body: countBody({ term: { [TEXT]: token } }) });

      const [overview, counts, schemes, places] = await Promise.all([
        esSearch('documents', {
          size: 0,
          track_total_hits: true,
          aggs: {
            scans: { sum: { field: 'scanCount' } },
            inventories: { cardinality: { field: 'inventoryNumber', precision_threshold: 40_000 } },
            settlements: { terms: { field: 'settlement', size: 2000 } },
            languages: { terms: { field: 'language', size: 200 } },
            first: { min: { field: DATE_BEGIN, format: 'yyyy-MM-dd' } },
            last: { max: { field: DATE_END, format: 'yyyy-MM-dd' } },
          },
        }),
        esMsearch([
          ...documentKeys.map((key) => ({ index: 'documents' as const, body: countBody(DOCUMENT_COUNTS[key]) })),
          ...REFERENCE_INDICES.map(([, index]) => ({ index, body: countBody({ match_all: {} }) })),
          ...personKeys.map((key) => ({ index: 'persons' as const, body: countBody(PERSON_COUNTS[key]) })),
          ...classes.map((entityClass) => tokenCount(classToken(entityClass))),
          ...categories.map((category) => tokenCount(categoryToken(category))),
          ...events.map((event) => tokenCount(eventToken(event.type))),
        ]),
        conceptSchemes(),
        placeFigures().catch(() => null),
      ]);

      let i = 0;
      const next = () => {
        const response = counts[i++];
        if (!response || 'error' in response) return null;
        return countOf(response);
      };
      const documentsTotal = overview.hits.total.value;
      const share = (n: number | null, of: number) => (n === null || !of ? null : Math.round((n / of) * 1000) / 10);

      const documents: Record<string, unknown> = {};
      for (const key of documentKeys) {
        const n = next();
        documents[key] = { documents: n, percent_of_documents: share(n, documentsTotal) };
      }
      const reference: Record<string, number | null> = {};
      for (const [name] of REFERENCE_INDICES) reference[name] = next();
      const personsDated = await esSearch('persons', {
        size: 0,
        aggs: { first: { min: { field: 'dateBegin', format: 'yyyy' } }, last: { max: { field: 'dateEnd', format: 'yyyy' } } },
      }).catch(() => null);
      const persons: Record<string, unknown> = {};
      for (const key of personKeys) {
        const n = next();
        persons[key] = { persons: n, percent_of_persons: share(n, reference.persons ?? 0) };
      }
      const byCount = <T extends { documents: number | null }>(rows: T[]) => rows.filter((row) => row.documents).sort((a, b) => (b.documents ?? 0) - (a.documents ?? 0));
      const byClass = byCount(classes.map((entityClass) => ({ class: entityClass, what: ENTITY_CLASSES[entityClass], documents: next() })));
      const byCategory = byCount(categories.map((category) => ({ category: EVENT_CATEGORIES[category].label, documents: next() })));
      const byEvent = byCount(events.map((event) => ({ event: event.type, label: event.label, category: EVENT_CATEGORIES[event.category].label, static: event.isState, documents: next() })));

      const aggs = overview.aggregations ?? {};
      const settlements = countParts((aggs.settlements?.buckets ?? []).map((b: any) => ({ value: String(b.key), count: Number(b.doc_count) })));
      const result: Record<string, unknown> = {
        corpus: {
          documents: documentsTotal,
          scans: Math.round(aggs.scans?.value ?? 0),
          inventories: aggs.inventories?.value ?? null,
          places_of_writing: settlements.length,
          date_range: [aggs.first?.value_as_string ?? null, aggs.last?.value_as_string ?? null],
        },
        documents,
        documents_per_place_of_writing: settlements.map((p) => ({ settlement: p.value, documents: p.count })),
        documents_per_language: (aggs.languages?.buckets ?? []).map((b: any) => ({ code: b.key, language: languageName(String(b.key)), documents: b.doc_count })),
        ...(byClass.length ? { documents_per_class: byClass, documents_per_event_category: byCategory, documents_per_event_class: byEvent } : {}),
        reference_records: reference,
        concepts_per_vocabulary: schemes.sort((a, b) => b.concepts - a.concepts).map((s) => ({ id: s.id, vocabulary: s.label, concepts: s.concepts })),
        person_records: {
          ...persons,
          ...(personsDated ? { date_range: [personsDated.aggregations?.first?.value_as_string ?? null, personsDated.aggregations?.last?.value_as_string ?? null] } : {}),
          note: 'with_place = any place (including GeoNames places of origin); with_place_record = a place with a Globalise place record. Dates are those on the record (birth, death, start and end of a status). Count by occupation, place or decade with analyze_persons.',
        },
        ...(places ? { place_records: places } : {}),
      };

      if (args.estimate_mentions) {
        const sampleSize = args.sample_size ?? 200;
        const estimates: Record<string, unknown> = {};
        for (const [key, def] of Object.entries(MENTION_ESTIMATES)) {
          const docs = countOf((await esMsearch([{ index: 'documents', body: countBody(def.query) }]))[0]);
          const estimate = docs ? await countEstimate(def.query, docs, sampleSize) : null;
          estimates[key] = {
            what: def.description,
            documents: docs,
            mentions_estimate: estimate?.mentions ?? 0,
            interval_95: estimate?.interval ?? null,
            sampled_documents: estimate?.documentsCounted ?? 0,
          };
        }
        result.mentions = {
          ...estimates,
          method: `Estimated per figure from a random sample of ${sampleSize} documents containing the tag (mean mentions per document × documents). Mention counts are skewed, so intervals are approximate. Ratios between figures (e.g. linked persons ÷ person names) are rough.`,
        };
      }

      const failed = counts.filter((r) => !r || 'error' in r).length;
      return json({
        ...result,
        not_available_yet: NOT_AVAILABLE,
        notes: [
          'All figures are computed live from the current indices and change when the data is re-indexed; cite the index versions below.',
          'Document counts count documents with at least one such tag, not the number of tags (see estimate_mentions).',
          'documents_per_place_of_writing: a document sent from more than one settlement counts for each; documents_per_language likewise.',
          'A document is a run of scans (pages) reconstructed automatically; scans = sum of scans over documents.',
          ...(failed ? [`${failed} count(s) failed and are shown as null.`] : []),
        ],
        provenance: provenance(
          [`${config.searchBase}/${INDICES.documents}/_search`, ...REFERENCE_INDICES.map(([, index]) => `${config.searchBase}/${INDICES[index]}/_search`)],
          [CAVEATS.coverage, CAVEATS.annotations, CAVEATS.referenceData],
          await Promise.all((['documents', ...REFERENCE_INDICES.map(([, index]) => index)] as IndexKey[]).map(indexVersion)),
        ),
      });
    }),
  );
}

/** Place records: coordinates, hierarchy and linking, from the place graph (exact, all records). */
async function placeFigures() {
  const graph = await placeGraph();
  const nodes = [...graph.nodes.values()];
  const indexed = nodes.filter((n) => n.indexed);
  const linked = indexed.filter((n) => n.documents > 0);
  return {
    records: indexed.length,
    with_coordinates: indexed.filter((n) => n.point).length,
    part_of_another_place: indexed.filter((n) => n.parents.length).length,
    overlapping_another_place: indexed.filter((n) => n.overlaps.length).length,
    modern_admin_regions: indexed.filter((n) => n.id.startsWith('NEW_ADMIN_')).length,
    hierarchy_levels_without_own_record: nodes.filter((n) => !n.indexed).length,
    linked_in_text: linked.length,
    linked_in_text_with_coordinates: linked.filter((n) => n.point).length,
    linked_in_text_part_of_another_place: linked.filter((n) => n.parents.length).length,
    most_mentioned: [...linked].sort((a, b) => b.documents - a.documents).slice(0, 10).map((n) => ({ id: n.id, label: n.label, documents: n.documents })),
    note: 'linked_in_text = records that at least one text mention is linked to (place:<id>). Modern administrative regions (NEW_ADMIN_…) are records of their own but are never linked in the text; they are found through the places within them. part_of_another_place is read from the hierarchy paths in the object indices.',
    index_version: graph.indexVersion,
  };
}
