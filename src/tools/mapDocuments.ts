import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { mapViewerToolMeta } from '../apps/mapViewer.ts';
import { config } from '../config.ts';
import { countParts, SETTLEMENT_TABLE_INDEX, settlementPlace } from '../globalise/documentFields.ts';
import { countBody, countOf, esMsearch, esSearch } from '../globalise/es.ts';
import {
  anyPlaceClause,
  DEFAULT_RADIUS_KM,
  hasRegion,
  parsePoint,
  PLACE_SOURCE,
  placeCountsInResult,
  placeGraph,
  regionOf,
  resolvePlace,
  type PlaceGraph,
  type PlaceNode,
  type RegionSpec,
} from '../globalise/places.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';
import { buildFromArgs, documentFilterShape, type DocumentFilterArgs } from './documentFilters.ts';
import { placeDataExplanation } from './placeExplanation.ts';

type Args = DocumentFilterArgs & { max_places?: number; points?: 'places_mentioned' | 'places_of_writing' };

const FILTER_KEYS = Object.keys(documentFilterShape) as Array<keyof DocumentFilterArgs>;

// A map answer is read by the model as well: 100 places are some 39,000 characters, 300 were 97,000.
const DEFAULT_PLACES = 100;

const rate = (count: number, corpus: number) => (corpus ? Math.round((count / corpus) * 10_000) / 10 : 0);

export function registerMapDocuments(server: McpServer) {
  server.registerTool(
    'map_documents',
    {
      title: 'Map the places mentioned in search results',
      description:
        'Puts a search (same filters as search_documents, including region) on a map: for every linked place with coordinates, the number of matching documents that mention it, its corpus count and the rate per 1000, plus the region outline; or, with points="places_of_writing", the settlements the matching documents were sent from. In clients that support MCP Apps this opens an interactive globe/map (click a place to list its documents); otherwise use the returned coordinates to draw a map yourself. The map has the 100 places with most matching documents unless max_places asks for more: when the answer has more_places, tell the user that a denser map can be asked for. Use when the user asks where something happens, wants a map or globe, or to see the geography of a result set.',
      inputSchema: {
        ...documentFilterShape,
        max_places: z.number().int().min(10).max(1000).default(DEFAULT_PLACES).describe(`The places with most matching documents to put on the map (default ${DEFAULT_PLACES}, up to 1000). A search usually mentions many more places: the answer says how many, and that the user can ask for a denser map.`),
        points: z
          .enum(['places_mentioned', 'places_of_writing'])
          .default('places_mentioned')
          .describe('places_mentioned: the places the texts link mentions to. places_of_writing: the settlements the documents were sent from (some 35, by name in the index, placed at the place record their documents name).'),
      },
      annotations: { ...READ_ONLY, title: 'Map documents' },
      _meta: mapViewerToolMeta,
    },
    safe(async (args: Args) => {
      if (args.points === 'places_of_writing') return json(await placesOfWriting(args));
      const [built, graph] = await Promise.all([buildFromArgs(args), placeGraph()]);
      const candidates: PlaceNode[] = hasRegion(args.region) ? regionOf(graph, args.region).linked : [...graph.nodes.values()].filter((n) => n.documents > 0);
      const mappable = candidates.filter((n) => n.point);
      const [counts, [total, withPlace]] = await Promise.all([
        placeCountsInResult(built.query, candidates),
        esMsearch([
          { index: 'documents', body: countBody(built.query) },
          { index: 'documents', body: countBody({ bool: { must: [built.query], filter: [anyPlaceClause(mappable.map((n) => n.id))] } }) },
        ]),
      ]);

      const rows = [...counts.entries()].map(([id, documents]) => ({ node: graph.nodes.get(id)!, documents })).sort((a, b) => b.documents - a.documents);
      const searched = built.searchedPlaces;
      const describe = ({ node, documents }: { node: PlaceNode; documents: number }) => ({
        id: node.id,
        label: node.label,
        ...(node.names.length > 1 ? { also_recorded_as: node.names.filter((n) => n !== node.label).slice(0, 4) } : {}),
        ...(node.point ? { lat: node.point.lat, lon: node.point.lon } : {}),
        documents,
        corpus_documents: node.documents,
        per_1000_corpus_documents: rate(documents, node.documents),
        part_of: node.parents.map((p) => graph.nodes.get(p)?.label ?? p),
        ...(searched.has(node.id) ? { searched: true } : {}),
      });
      const maxPlaces = args.max_places ?? DEFAULT_PLACES;
      const placed = rows.filter((r) => r.node.point);
      const unplaced = rows.filter((r) => !r.node.point);
      const filters = Object.fromEntries(FILTER_KEYS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));

      return json({
        kind: 'globalise-map',
        title: mapTitle(args),
        matching_documents: countOf(total),
        documents_mentioning_a_mapped_place: countOf(withPlace),
        places_on_map: Math.min(placed.length, maxPlaces),
        places_with_coordinates: placed.length,
        ...(placed.length > maxPlaces
          ? {
              more_places: `The map has the ${maxPlaces} places with most matching documents, of the ${placed.length} places with coordinates that these documents mention. Tell the user that the map shows these ${maxPlaces}, and that they can ask for a denser map: max_places takes up to 1000${placed.length < 1000 ? ` (${placed.length} shows all of them)` : ''}.`,
            }
          : {}),
        places: placed.slice(0, maxPlaces).map(describe),
        places_without_coordinates: { total: unplaced.length, top: unplaced.slice(0, 15).map(describe) },
        region_outline: outline(graph, args.region),
        filters,
        search_on_globalise_nl: built.portal,
        query_interpretation: built.resolutions,
        ...(built.recordMatching ? { record_matching: built.recordMatching } : {}),
        ...(built.spellingVariants ? { spelling_variants: built.spellingVariants } : {}),
        ...(built.referenceData ? { reference_data: built.referenceData } : {}),
        ...(built.placeExplanation ? { place_search_explanation: built.placeExplanation } : {}),
        place_data_explanation: placeDataExplanation(true),
        how_to_read:
          'Each point is one place record with coordinates; documents = matching documents whose text links a mention to it (a document mentioning several places counts at each). per_1000_corpus_documents = documents / all documents mentioning the place × 1000: compare places with it, not with raw counts. Documents that mention no linked place with coordinates are not on the map (matching_documents − documents_mentioning_a_mapped_place). The land outline is modern (Natural Earth); points are single coordinates, not boundaries. label = the preferred label of the place record (often a modern name, e.g. Jakarta for Batavia); also_recorded_as = other recorded spellings.',
        provenance: provenance([`${config.searchBase}/${config.documentsIndex}/_search`, PLACE_SOURCE], [...built.caveats, CAVEATS.regions, CAVEATS.coverage], [graph.indexVersion, await indexVersion('documents')]),
      });
    }),
  );
}

/**
 * The settlements that the matching documents were sent from, each at its place: the index has the
 * settlement by name, src/data/settlementPlaces.ts the place its documents name. A document from
 * more than one settlement counts at each.
 */
async function placesOfWriting(args: Args) {
  const [built, graph] = await Promise.all([buildFromArgs(args), placeGraph()]);
  const settlementsOf = async (query: Record<string, unknown>) => {
    const data = await esSearch('documents', {
      size: 0,
      track_total_hits: true,
      query,
      // A document without a place of writing has an empty settlement.
      aggs: { s: { terms: { field: 'settlement', size: 2000 } }, known: { filter: { bool: { must: [{ exists: { field: 'settlement' } }], must_not: [{ term: { settlement: '' } }] } } } },
    });
    const counted = countParts((data.aggregations?.s?.buckets ?? []).map((b: any) => ({ value: String(b.key), count: Number(b.doc_count) })));
    return { total: data.hits.total.value, known: Number(data.aggregations?.known?.doc_count ?? 0), counted };
  };
  const [result, corpus] = await Promise.all([settlementsOf(built.query), settlementsOf({ match_all: {} })]);
  const corpusCount = new Map(corpus.counted.map((c) => [c.value, c.count]));
  const rows = result.counted.map(({ value, count }) => {
    const id = settlementPlace(value);
    const node = id ? graph.nodes.get(id) : undefined;
    const corpusN = corpusCount.get(value) ?? 0;
    return {
      id: id ?? null,
      settlement: value,
      label: value,
      ...(node?.point ? { lat: node.point.lat, lon: node.point.lon } : {}),
      documents: count,
      corpus_documents: corpusN,
      per_1000_corpus_documents: rate(count, corpusN),
      ...(node ? { place_record: `${node.label} (${node.id})` } : {}),
    };
  });
  const placed = rows.filter((r) => 'lat' in r);
  const filters = Object.fromEntries(FILTER_KEYS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
  return {
    kind: 'globalise-map',
    points: 'places_of_writing',
    title: `${mapTitle(args)} · places of writing`,
    matching_documents: result.total,
    documents_with_a_place_of_writing: result.known,
    places_on_map: placed.length,
    places: placed,
    places_without_coordinates: { total: rows.length - placed.length, top: rows.filter((r) => !('lat' in r)).slice(0, 15) },
    region_outline: outline(graph, args.region),
    filters,
    search_on_globalise_nl: built.portal,
    query_interpretation: built.resolutions,
    ...(built.recordMatching ? { record_matching: built.recordMatching } : {}),
    ...(built.spellingVariants ? { spelling_variants: built.spellingVariants } : {}),
    ...(built.referenceData ? { reference_data: built.referenceData } : {}),
    ...(built.placeExplanation ? { place_search_explanation: built.placeExplanation } : {}),
    place_data_explanation: placeDataExplanation(true),
    how_to_read:
      `Each point is a settlement that matching documents were sent from (the settlement field, by name); documents = matching documents sent from it (a document from several settlements counts at each, so the points add up to more than documents_with_a_place_of_writing); per_1000_corpus_documents = documents / all documents sent from it × 1000. The point is the place record that the records of its documents name as where they were made (a table read from those records for the index ${SETTLEMENT_TABLE_INDEX}${SETTLEMENT_TABLE_INDEX === config.documentsIndex ? '' : `; this server searches ${config.documentsIndex}, so a settlement that is new there has no point`}). Documents without a place of writing are not on the map (matching_documents − documents_with_a_place_of_writing).`,
    provenance: provenance([`${config.searchBase}/${config.documentsIndex}/_search`, PLACE_SOURCE], [...built.caveats, CAVEATS.documents, CAVEATS.coverage], [graph.indexVersion, await indexVersion('documents')]),
  };
}

function mapTitle(args: Args): string {
  const parts = [args.query, ...(args.entities ?? []), args.settlement && `written at ${args.settlement}`, args.document_type].filter(Boolean);
  const years = args.year_from || args.year_to ? `${args.year_from ?? '…'}–${args.year_to ?? '…'}` : '';
  return [parts.join(' · ') || 'All documents', years].filter(Boolean).join(', ');
}

/** What to draw around the region: a box or a circle. "within" regions have no outline (places are marked as searched). */
function outline(graph: PlaceGraph, spec: RegionSpec | undefined) {
  if (!spec) return null;
  if (spec.bbox) return { type: 'bbox', ...spec.bbox };
  if (spec.near) {
    const center = parsePoint(spec.near) ?? resolvePlace(graph, spec.near).node.point;
    return center ? { type: 'circle', lat: center.lat, lon: center.lon, radius_km: spec.radius_km ?? DEFAULT_RADIUS_KM } : null;
  }
  return null;
}
