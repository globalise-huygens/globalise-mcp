import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config } from '../config.ts';
import { renderFragment, viewerHitQuery, viewerSnippet, type TextFormat } from '../globalise/annotatedText.ts';
import { conceptLabels } from '../globalise/concepts.ts';
import { DATE_BEGIN, dateOf, DOCUMENT_SOURCE, languageName, settlementParts, TRANSLATION_FIELD } from '../globalise/documentFields.ts';
import { esSearch } from '../globalise/es.ts';
import { localId, parseId, recordPage, uriFor, viewerUrlForDocument } from '../globalise/ids.ts';
import { documentTranslations, locateTranslationSnippets } from '../globalise/translations.ts';
import { mentionsForDocuments, topEntries, type MentionTally } from '../globalise/mentions.ts';
import { placeGraph, placesInDocuments, type DocumentPlace, type PlaceGraph } from '../globalise/places.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';
import { buildFromArgs, documentFilterShape, type DocumentFilterArgs } from './documentFilters.ts';

interface DocSource {
  id: string;
  identifier: string;
  title?: string;
  settlement?: string;
  inventoryNumber?: string;
  scanCount?: number;
  dateBegin?: string;
  dateEnd?: string;
  archiveDescription?: string;
  language?: string[] | string;
  /** The document types, as concept URIs. */
  type?: string[] | string;
}

const SORTS = {
  relevance: undefined,
  date_asc: [{ [DATE_BEGIN]: 'asc' }, '_score'],
  date_desc: [{ [DATE_BEGIN]: 'desc' }, '_score'],
} as const;

// The highlighter reads at most a million characters of a text to mark it, and fails the part of
// the index with a longer translation among its hits (losing its results). The transcription is not
// read again (its places are indexed), the translation is: mark only its first 999,999 characters.
const MAX_MARKED_TRANSLATION = 999_999;

// What an answer can do without (the mentions and the places of each document, which read the
// whole text of every document of the page) gets this long. A page with a document of hundreds
// of scans can take longer: then the documents are returned without it, with a note.
const SIDE_TIMEOUT_MS = 10_000;
// Marking every mention in a document of this many scans or more takes the search server many
// seconds (18 s for the places of a document of 916 scans, 0.1 s for one of 148): such a document
// is returned without its mentions and places, and says so.
const LARGE_DOCUMENT_SCANS = 300;
// The search that a viewer link carries, to this length: every result has one.
const MAX_VIEWER_QUERY = 400;

/** The id of a concept given as its URI (the `type` of a document). */
const conceptIdOf = (uri: string): string => parseId(uri)?.id ?? localId(uri);

const asList = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : value ? [String(value)] : []);

type Args = DocumentFilterArgs & {
  sort?: keyof typeof SORTS;
  page?: number;
  page_size?: number;
  snippets_per_document?: number;
  snippet_format?: TextFormat;
  exact_total?: boolean;
  count_mentions?: boolean;
  show_es_query?: boolean;
  places_per_document?: number;
  geojson?: boolean;
};

export function registerSearchDocuments(server: McpServer) {
  server.registerTool(
    'search_documents',
    {
      title: 'Search VOC documents',
      description:
        'Search the Globalise corpus of machine-transcribed VOC documents (mostly 1605–1794), with the query language of globalise.nl/search: by text; by the persons, places, ships, organisations and polities that the text is linked to (by id) or names (by name); by occupations, statuses, commodities, ship types and other thesaurus concepts; by events of the event ontology; by date, place of writing, language, inventory and document type; and (with translation:( … )) by words in the English machine translation. Returns documents with highlighted snippets (matches in «»; a document that is found by its metadata or translation alone has document_start, its first words, in their place), snippets of the translation with the scan each is on, dates, document types, languages, ids and viewer links; when there are text matches, the viewer link opens the scan of the first snippet with the matched words highlighted. The text is early-modern Dutch: search with period spellings and variants. Results are documents, not individual mentions.',
      inputSchema: {
        ...documentFilterShape,
        sort: z.enum(['relevance', 'date_asc', 'date_desc']).default('relevance').describe('By relevance, or by the first date of a document.'),
        page: z.number().int().min(1).max(400).default(1),
        page_size: z.number().int().min(1).max(25).default(10),
        snippets_per_document: z.number().int().min(0).max(5).default(3),
        snippet_format: z.enum(['plain', 'inline']).default('inline').describe('inline keeps the tags as [text]{class links}, e.g. [Specx]{per_name person:Person_26312}, [Coopman]{prf thesaurus:<id>}, [gearriveert]{Arriving}; plain is just the text.'),
        exact_total: z.boolean().default(false).describe('Count all hits exactly (slower for broad queries); otherwise matching_documents above 10,000 is given as "10000+".'),
        count_mentions: z.boolean().default(true).describe('Count the occurrences of the search terms in each returned document (and the spellings matched).'),
        show_es_query: z.boolean().default(false).describe('Include the Elasticsearch query for reproducibility.'),
        places_per_document: z.number().int().min(0).max(50).default(10).describe('List this many linked places per document (most mentioned first), with coordinates and mention counts; 0 = none.'),
        geojson: z.boolean().default(false).describe('Also return the places of this page as a GeoJSON FeatureCollection (points with document ids), e.g. to draw a map. For a map of the whole result set use map_documents.'),
      },
      annotations: { ...READ_ONLY, title: 'Search VOC documents' },
    },
    safe(async (args: Args) => {
      const built = await buildFromArgs(args);
      const pageSize = args.page_size ?? 10;
      const page = args.page ?? 1;
      const from = (page - 1) * pageSize;
      if (from + pageSize > 10_000) throw new Error('Elasticsearch cannot page beyond 10,000 hits; narrow the query (e.g. by year or settlement).');

      const fragments = args.snippets_per_document ?? 3;
      const body: Record<string, unknown> = {
        from,
        size: pageSize,
        track_total_hits: args.exact_total ? true : 10_000,
        _source: DOCUMENT_SOURCE,
        query: built.query,
      };
      const sort = SORTS[args.sort ?? 'relevance'];
      if (sort) body.sort = sort;
      if (fragments > 0) {
        body.highlight = {
          fields: {
            annotatedText: {
              type: 'annotated',
              fragment_size: 240,
              number_of_fragments: fragments,
              no_match_size: 240,
            },
            ...(built.searchesTranslation
              ? {
                  [TRANSLATION_FIELD]: {
                    type: 'unified',
                    fragment_size: 200,
                    number_of_fragments: fragments,
                    pre_tags: ['«'],
                    post_tags: ['»'],
                    max_analyzed_offset: MAX_MARKED_TRANSLATION,
                  },
                }
              : {}),
          },
        };
      }

      const response = await esSearch<DocSource>('documents', body);
      const total = response.hits.total;
      const format = args.snippet_format ?? 'inline';

      // What is added to the documents of the page, each in a request of its own. One that fails or
      // takes too long is left out and named: the documents are the answer.
      const isLarge = (s: DocSource) => (s.scanCount ?? 0) >= LARGE_DOCUMENT_SCANS;
      const uris = response.hits.hits.filter((h) => !isLarge(h._source)).map((h) => h._source.id);
      const leftOut: string[] = [];
      const optional = <T>(what: string, load: Promise<T>, without: T): Promise<T> =>
        load.catch((error: unknown) => {
          leftOut.push(`${what} (${error instanceof Error ? error.message : String(error)})`);
          return without;
        });
      const wantsMentions = args.count_mentions !== false && built.marksText && uris.length > 0;
      const placesPer = response.hits.hits.length ? (args.places_per_document ?? 10) : 0;
      const [mentions, docPlaces, graph, typeLabels, translated] = await Promise.all([
        // Mentions per document: the words that the query marks.
        wantsMentions
          ? optional('the mentions per document: mentions and spellings are missing; count_mentions counts them', mentionsForDocuments(built.query, uris, { timeoutMs: SIDE_TIMEOUT_MS, mark: built.markQuery }).then((found) => found as Map<string, MentionTally> | null), null)
          : null,
        // Linked places per document: the words with a link to a place.
        placesPer > 0
          ? optional('the places per document: places are missing; get_document lists them for one document, or ask for fewer documents', placesInDocuments(uris, { timeoutMs: SIDE_TIMEOUT_MS }).then((found) => found as Map<string, DocumentPlace[]> | null), null)
          : null,
        placesPer > 0 ? placeGraph().catch(() => null) : null,
        // The document types by their labels.
        optional('the labels of the document types: they are given by id', conceptLabels(response.hits.hits.flatMap((hit) => asList(hit._source.type).map(conceptIdOf))), new Map<string, string>()),
        // The snippets of the translation, each on the page of the document whose translation has it.
        translationSnippets(response.hits.hits, leftOut),
      ]);
      const countMentions = mentions !== null;
      const searched = built.searchedPlaces;
      // The viewer runs the search itself on the document, as the links of the portal's result list do, and
      // marks what it finds. A region is no part of that search: then the words that were marked here.
      // Nor a search that is too long for an address (a record with all its names): then also the marked words.
      const viewerQuery = built.hasRegion || built.portal.query.length > MAX_VIEWER_QUERY ? null : built.portal.query;

      const results = response.hits.hits.map((hit) => {
        const s = hit._source;
        const series = s.archiveDescription?.split(' • ');
        const tally = mentions?.get(s.id);
        const documentId = s.identifier ?? hit._id;
        // Without a hit in the transcription the index gives the first words of the document: no snippet of a match.
        const fragments = hit.highlight?.annotatedText ?? [];
        const fragmentsOfHit = fragments.filter((fragment) => fragment.includes('_hit_term='));
        const start = fragmentsOfHit.length ? undefined : fragments[0];
        const translationSnippets = translated.get(hit._id);
        return {
          document_id: s.identifier ?? hit._id,
          title: s.title,
          date: dateOf(s),
          settlement: settlementParts(s.settlement).join(', ') || null,
          ...(asList(s.language).length ? { languages: asList(s.language).map(languageName) } : {}),
          ...(asList(s.type).length ? { document_types: asList(s.type).map((uri) => typeLabels.get(conceptIdOf(uri)) ?? conceptIdOf(uri)) } : {}),
          inventory: s.inventoryNumber,
          scans: s.scanCount,
          archive_series: series && series.length > 2 ? series.slice(-2).join(' • ') : s.archiveDescription,
          score: hit._score,
          ...(tally
            ? { mentions: tally.total, spellings: topEntries(tally.bySurface, 5).map((e) => `${e.key} (${e.count})`) }
            : {}),
          snippets: fragmentsOfHit.map((f) => renderFragment(f, format)),
          ...(start ? { document_start: renderFragment(start, format) } : {}),
          ...(translationSnippets?.length ? { translation_snippets: translationSnippets } : {}),
          ...(docPlaces && !isLarge(s) ? documentPlaces(docPlaces.get(s.id) ?? [], graph, searched, placesPer) : {}),
          ...(isLarge(s) && (wantsMentions || placesPer > 0)
            ? { not_counted: `A document of ${s.scanCount} scans: its mentions and places are not counted in a list of results (that takes too long). count_mentions with inventory and year filters counts its mentions; get_document lists what its text is linked to.` }
            : {}),
          viewer_url: viewerUrlForDocument(documentId, viewerHighlight(fragmentsOfHit, viewerQuery)),
          uri: uriFor('document', s.identifier ?? hit._id),
        };
      });

      return json({
        matching_documents: total.relation === 'gte' ? `${total.value}+` : total.value,
        ...(total.relation === 'gte' ? { matching_documents_note: 'At least this many documents: ask with exact_total=true for the number.' } : {}),
        counts: 'documents (count_mentions counts occurrences)',
        page,
        page_size: pageSize,
        has_more: from + results.length < Math.min(total.value, 10_000),
        search_on_globalise_nl: built.portal,
        query_interpretation: built.resolutions,
        ...(built.recordMatching ? { record_matching: built.recordMatching } : {}),
        ...(built.spellingVariants ? { spelling_variants: built.spellingVariants } : {}),
        ...(built.referenceData ? { reference_data: built.referenceData } : {}),
        ...(built.placeExplanation ? { place_search_explanation: built.placeExplanation } : {}),
        ...(countMentions ? { mentions_on_this_page: [...mentions.values()].reduce((s, t) => s + t.total, 0) } : {}),
        ...(leftOut.length ? { left_out: leftOut.map((what) => `Could not be added to this answer: ${what}.`) } : {}),
        ...(built.searchesTranslation
          ? {
              translation_note:
                'translation_snippets are from the English machine translation (unchecked, made by a language model from the transcription); scan_id and viewer_url give the page whose translation has the snippet (null when it runs over two pages). Quote the Dutch: find the passage with get_scan on that scan, or get_document with locate_quote.',
            }
          : {}),
        results,
        ...(typeLabels.size ? { document_type_records: Object.fromEntries([...typeLabels].map(([id, label]) => [label, recordPage('thesaurus', id)])) } : {}),
        ...(args.geojson && graph ? { geojson: pageGeojson(results, graph) } : {}),
        ...(docPlaces
          ? {
              places_note:
                'places = places linked to mentions anywhere in the document (automatic linking; wrong and missing links occur), most mentioned first; searched = asked for by a place id, within: or region of this search. Places without lat/lon have no coordinates. label = the preferred label of the place record (often a modern name, e.g. Jakarta for Batavia); spellings show what was actually linked: an implausible spelling (e.g. "Jndien" linked to Londen) is a wrong link.',
            }
          : {}),
        ...(results.some((result) => 'document_start' in result)
          ? { document_start_note: 'document_start is the first words of a document in which this search marks nothing in the transcription (it is found by its metadata or its translation): not a passage that matched.' }
          : {}),
        next_steps: results.length
          ? 'Give context from reference_data and link the records and concepts you name to their pages (object_card_url; document_type_records has the page of each document type, where its definition is). Use get_document for full text and tags, get_scan (with quote=…) to verify a passage on the scan, analyze_distribution to see how documents spread over time and places, count_mentions for total occurrences.'
          : 'No hits. Try spelling variants (OR), wildcards (*), fuzzy (~1), fewer filters, a name instead of an id (a record can be linked nowhere, as most organisations and polities are), or an id from search_reference_data.',
        provenance: provenance(
          [`${config.searchBase}/${config.documentsIndex}/_search`],
          [...built.caveats, CAVEATS.verify],
          response.hits.hits.length ? response.hits.hits.map((h) => h._index) : [await indexVersion('documents')],
        ),
        ...(args.show_es_query ? { es_query: body } : {}),
      });
    }),
  );
}

interface TranslationSnippet {
  text: string;
  scan_id: string | null;
  viewer_url: string | null;
}

/**
 * The snippets of the translation of each document of the page, placed on their scans: the
 * record of a document has the translation of each page, and a snippet is on the page whose
 * translation has its text. Without the record the snippets are given without a scan.
 */
async function translationSnippets(hits: Array<{ _id: string; _source: DocSource; highlight?: Record<string, string[]> }>, leftOut: string[]): Promise<Map<string, TranslationSnippet[]>> {
  const out = new Map<string, TranslationSnippet[]>();
  await Promise.all(
    hits.map(async (hit) => {
      const marked = hit.highlight?.[TRANSLATION_FIELD] ?? [];
      if (!marked.length) return;
      const plain = marked.map((fragment) => fragment.replace(/[«»]/g, ''));
      const name = hit._source.identifier ?? hit._id;
      const pages = await documentTranslations(name).catch((error: unknown) => {
        leftOut.push(`the scans of the translation snippets of ${name}: its record could not be read, so scan_id and viewer_url are null (${error instanceof Error ? error.message : String(error)})`);
        return [];
      });
      const located = locateTranslationSnippets(plain, pages);
      out.set(
        hit._id,
        marked.map((fragment, i) => ({ text: collapse(fragment), scan_id: located[i]?.scan_id ?? null, viewer_url: located[i]?.viewer_url ?? null })),
      );
    }),
  );
  return out;
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Highlight for the viewer link: the search to run on the document (without one, the words that
 * were marked here), and the first snippet that has a match.
 */
function viewerHighlight(fragments: string[], query: string | null) {
  const snippet = fragments.map(viewerSnippet).find(Boolean);
  const q = snippet ? query || viewerHitQuery(fragments) : '';
  return q && snippet ? { q, snippet } : null;
}

function documentPlaces(places: DocumentPlace[], graph: PlaceGraph | null, searched: Set<string>, limit: number) {
  return {
    places_total: places.length,
    places: places.slice(0, limit).map((p) => {
      const node = graph?.nodes.get(p.id);
      return {
        id: p.id,
        label: node?.label ?? p.id,
        ...(node?.point ? { lat: node.point.lat, lon: node.point.lon } : {}),
        mentions: p.mentions,
        spellings: p.spellings.slice(0, 4),
        ...(searched.has(p.id) ? { searched: true } : {}),
      };
    }),
  };
}

/** The places on this page as GeoJSON points, with the documents mentioning each. */
function pageGeojson(results: Array<{ document_id: string; places?: Array<{ id: string; mentions: number }> }>, graph: PlaceGraph) {
  const byPlace = new Map<string, { mentions: number; documents: string[] }>();
  for (const result of results) {
    for (const place of result.places ?? []) {
      const entry = byPlace.get(place.id) ?? { mentions: 0, documents: [] };
      entry.mentions += place.mentions;
      entry.documents.push(result.document_id);
      byPlace.set(place.id, entry);
    }
  }
  const features = [...byPlace.entries()].flatMap(([id, v]) => {
    const node = graph.nodes.get(id);
    if (!node?.point) return [];
    return [{
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [node.point.lon, node.point.lat] },
      properties: { id, label: node.label, documents_on_page: v.documents.length, mentions_on_page: v.mentions, document_ids: v.documents, corpus_documents: node.documents },
    }];
  });
  return { type: 'FeatureCollection' as const, features, places_without_coordinates: [...byPlace.keys()].filter((id) => !graph.nodes.get(id)?.point) };
}
