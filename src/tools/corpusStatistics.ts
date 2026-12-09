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
import { parseWords } from '../globalise/annotatedText.ts';
import { ANNOTATION_TYPES, annotationToken, countParts, DATE_BEGIN, DATE_END, languageName, TRANSLATION_FIELD } from '../globalise/documentFields.ts';
import { countEstimate } from '../globalise/mentions.ts';
import { placeGraph } from '../globalise/places.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';

const TEXT = 'annotatedText';

/** Documents index: number of documents with … */
const DOCUMENT_COUNTS: Record<string, EsQuery> = {
  // Documents without a place of writing have settlement "" rather than no value.
  with_place_of_writing: { bool: { filter: { exists: { field: 'settlement' } }, must_not: { term: { settlement: '' } } } },
  with_document_type: { exists: { field: 'documentTypeIdPaths' } },
  with_profession: { exists: { field: 'professionIdPaths' } },
  // Any word: some documents have an empty translation, which counts as a value.
  with_translation: { wildcard: { [TRANSLATION_FIELD]: { value: '*' } } },
  with_language: { exists: { field: 'language' } },
  with_place_tag: { term: { [TEXT]: annotationToken('Place') } },
  with_linked_place: { prefix: { [TEXT]: 'placeId:' } },
  with_person_tag: { term: { [TEXT]: annotationToken('Person') } },
  with_role_concept: { prefix: { [TEXT]: 'personId:' } },
  with_event_tag: { prefix: { [TEXT]: 'event:' } },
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
  place_tags: { query: { term: { [TEXT]: annotationToken('Place') } }, description: 'mentions tagged as Place' },
  linked_place_tags: { query: { prefix: { [TEXT]: 'placeId:' } }, description: 'Place mentions linked to a place record' },
  person_tags: { query: { term: { [TEXT]: annotationToken('Person') } }, description: 'mentions tagged as Person' },
  role_concept_tags: { query: { prefix: { [TEXT]: 'personId:' } }, description: 'Person mentions with a role/profession concept' },
  event_tags: { query: { prefix: { [TEXT]: 'event:' } }, description: 'mentions tagged as an event' },
};

/** What the indices cannot answer yet, and why. Keep this in step with the indices. */
const NOT_AVAILABLE = [
  'Most-used roles across the corpus: tags are stored inside the text field, which cannot be aggregated. Count one concept at a time with count_mentions or search_reference_data. (Places can be ranked, because their ids are known in advance: see place_records.most_mentioned and analyze_distribution dimension "place".)',
  'Places mentioned in the text that have no record in the place index: their mentions cannot be ranked or put on a map.',
  'Linked mentions of persons, ships, organisations and polities: these are not linked by id in the text yet (only matched by spelling). annotation_tokens lists the tokens the text has now: a later index is announced to add such links.',
  'The 75 event classes of the event typology and the 15 entity classes (commodity, ship type, ...): they are in the annotation pages of the scans, not in the index; the index has 7 entity types and 28 older event types (annotation_tokens shows whether that has changed).',
  'Document-level professions: professionIdPaths is empty in the current index; professions are found through the role concepts on person words.',
  'Pages and languages per page: the index holds documents with a scan count and the languages of each document, not pages.',
];

type Args = { annotation_types?: boolean; annotation_tokens?: boolean; estimate_mentions?: boolean; sample_size?: number };

export function registerCorpusStatistics(server: McpServer) {
  server.registerTool(
    'corpus_statistics',
    {
      title: 'Statistics of the Globalise data',
      description:
        'Live overview figures of the whole dataset: documents, scans, inventories and date range; how many documents have a place of writing, document type, place tags, linked places and role concepts; the number of records per kind of reference data (persons, places, ships, organisations, polities, concepts per vocabulary); person records with occupation/status/identity. Optionally documents per annotation type, and sample-based estimates of the number of tagged and linked mentions. Also lists what cannot be computed yet. Use for "how much is in Globalise" questions and to put other counts in proportion.',
      inputSchema: {
        annotation_types: z.boolean().default(false).describe('Also count documents per annotation type (Place, Person, Payment, Attack, ...).'),
        annotation_tokens: z.boolean().default(false).describe('Also list every kind of token in the annotated text (ner, event, placeId, personId, and any a newer index adds), with example values and how often each occurs in a random sample of documents. Use it to see what the text can be searched by (annotation:<key>:<value>).'),
        estimate_mentions: z.boolean().default(false).describe('Also estimate the number of tagged and linked mentions (not documents) from a random sample; slower.'),
        sample_size: z.number().int().min(50).max(500).default(200).describe('Documents per sample for mention estimates.'),
      },
      annotations: { ...READ_ONLY, title: 'Corpus statistics' },
    },
    safe(async (args: Args) => {
      const documentKeys = Object.keys(DOCUMENT_COUNTS);
      const personKeys = Object.keys(PERSON_COUNTS);
      const types = args.annotation_types ? [...ANNOTATION_TYPES] : [];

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
          ...types.map((type) => ({ index: 'documents' as const, body: countBody({ term: { [TEXT]: annotationToken(type) } }) })),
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
      const byType = types.map((type) => ({ type, documents: next() })).filter((t) => t.documents);
      byType.sort((a, b) => (b.documents ?? 0) - (a.documents ?? 0));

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
        ...(byType.length ? { documents_per_annotation_type: byType } : {}),
        reference_records: reference,
        concepts_per_vocabulary: schemes.sort((a, b) => b.concepts - a.concepts).map((s) => ({ id: s.id, vocabulary: s.label, concepts: s.concepts })),
        person_records: {
          ...persons,
          ...(personsDated ? { date_range: [personsDated.aggregations?.first?.value_as_string ?? null, personsDated.aggregations?.last?.value_as_string ?? null] } : {}),
          note: 'with_place = any place (including GeoNames places of origin); with_place_record = a place with a Globalise place record. Dates are those on the record (birth, death, start and end of a status). Count by occupation, place or decade with analyze_persons.',
        },
        ...(places ? { place_records: places } : {}),
      };

      if (args.annotation_tokens) result.annotation_tokens = await tokenInventory(args.sample_size ?? 200).catch((error: unknown) => ({ error: String(error instanceof Error ? error.message : error) }));

      if (args.estimate_mentions) {
        const sampleSize = args.sample_size ?? 200;
        const estimates: Record<string, unknown> = {};
        for (const [key, def] of Object.entries(MENTION_ESTIMATES)) {
          const docs = countOf((await esMsearch([{ index: 'documents', body: countBody(def.query) }]))[0]);
          const estimate = docs ? await countEstimate(def.query, def.query, docs, sampleSize) : null;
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
          method: `Estimated per figure from a random sample of ${sampleSize} documents containing the tag (mean mentions per document × documents). Mention counts are skewed, so intervals are approximate. Ratios between figures (e.g. linked place tags ÷ place tags) are rough.`,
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
    note: 'linked_in_text = records that at least one text mention is linked to (placeId). Modern administrative regions (NEW_ADMIN_…) are records of their own but are never linked in the text; they are found through the places within them. part_of_another_place is read from the hierarchy paths in the object indices.',
    index_version: graph.indexVersion,
  };
}

/**
 * Every kind of token in the annotated text, from a random sample of documents: what the text can
 * be searched by. Follows the index as it changes (a newer index adds keys), without a code change.
 */
async function tokenInventory(sampleSize: number) {
  const data = await esSearch<{ annotatedText?: string }>('documents', {
    // Whole texts: a few dozen documents, so that a sample with a very long one still fits.
    size: Math.min(sampleSize, 40),
    _source: [TEXT],
    query: { function_score: { query: { match_all: {} }, random_score: { seed: 20_261_209, field: '_seq_no' }, boost_mode: 'replace' } },
  });
  const keys = new Map<string, { words: number; documents: Set<string>; values: Map<string, number> }>();
  let words = 0;
  for (const hit of data.hits.hits) {
    for (const segment of parseWords(String(hit._source.annotatedText ?? ''))) {
      if (typeof segment === 'string') continue;
      words += 1;
      const tokens: Array<[string, string]> = [
        ...segment.types.map((type): [string, string] => [annotationToken(type).split(':')[0], type]),
        ...(segment.placeId ? [['placeId', segment.placeId] as [string, string]] : []),
        ...(segment.roleId ? [['personId', segment.roleId] as [string, string]] : []),
        ...Object.entries(segment.tokens).flatMap(([key, values]) => values.map((value): [string, string] => [key, value])),
      ];
      for (const [key, value] of tokens) {
        const entry = keys.get(key) ?? { words: 0, documents: new Set<string>(), values: new Map<string, number>() };
        entry.words += 1;
        entry.documents.add(hit._id);
        entry.values.set(value, (entry.values.get(value) ?? 0) + 1);
        keys.set(key, entry);
      }
    }
  }
  return {
    sampled_documents: data.hits.hits.length,
    tagged_words_in_sample: words,
    keys: [...keys.entries()]
      .sort((a, b) => b[1].words - a[1].words)
      .map(([key, entry]) => ({
        key,
        tagged_words: entry.words,
        documents_in_sample: entry.documents.size,
        distinct_values: entry.values.size,
        most_frequent_values: [...entry.values.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([value, count]) => ({ value, count })),
      })),
    how_to_search: 'annotation:<key>:<value> in search_documents searches a token as written (case matters; wildcards allowed, e.g. annotation:placeId:GLOB2_*). ner and event values are annotation types: annotation:Place, annotation:Payment.',
  };
}
