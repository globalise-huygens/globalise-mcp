import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config } from '../config.ts';
import { conceptFamily, variantsFor } from '../globalise/lookup.ts';
import { countBody, countOf, esMsearch, esSearch } from '../globalise/es.ts';
import { manifestUri, objectCardUrl, parseId, uriFor, viewerUrlForDocument } from '../globalise/ids.ts';
import { recordProperty, summariseRecord } from '../globalise/linkedart.ts';
import { broaderChains, placeGraph, placeName } from '../globalise/places.ts';
import { conceptClause, INDEX_OF_KIND, recordKey, referenceRecordsAt, yearSpan } from '../globalise/records.ts';
import { conceptLabels } from '../globalise/concepts.ts';
import { wayLeaves } from '../globalise/ids.ts';
import { inventoryInfo } from '../globalise/scan.ts';
import { fetchJson } from '../util/http.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';

type Args = { id: string; property?: string; offset?: number; limit?: number };


export function registerGetRecord(server: McpServer) {
  server.registerTool(
    'get_record',
    {
      title: 'Get a Globalise record',
      description:
        'Fetches the full record behind any Globalise id or URI: person, place, ship, voyage, organisation, polity, thesaurus concept, currency/unit conversion, document or inventory. Returns a summary: names, classifications, dates, statuses, cited sources, every linked record (with its URI, to follow with get_record), the search-index view of the record (years, places, classifications) and usage counts in the corpus. Large records are outlined; use property (+offset/limit) to page through one property in full.',
      inputSchema: {
        id: z.string().min(1).describe('Id or URI, e.g. GLOB2_937, Person_100901, gzm_ship0511, ORG_1, Polity_100, CU_Uijt_1065, a thesaurus uuid, NL-HaNA_1.04.02_1968_0347-0350, inventory:1968, or https://id.globalise.nl/hdl:20.500.14722/…'),
        property: z.string().optional().describe('Return this top-level property in full (pruned JSON), e.g. moved_by, is_classificatory_subject_of, referred_to_by, narrower.'),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(50).default(10),
      },
      annotations: { ...READ_ONLY, title: 'Get record' },
    },
    safe(async (args: Args) => {
      const parsed = parseId(args.id);
      if (!parsed) throw new Error(`Unrecognised Globalise id: ${args.id}`);

      if (parsed.kind === 'scan') {
        return json({ note: `${parsed.id} is a scan (page image). Use get_scan for its transcription, annotations and image.`, uri: parsed.uri });
      }
      if (parsed.kind === 'inventory') return json(await inventorySummary(parsed.id));

      const record = await fetchJson<Record<string, any>>(parsed.uri);

      if (args.property) {
        const page = recordProperty(record, args.property, args.offset ?? 0, args.limit ?? 10);
        return json({
          uri: parsed.uri,
          property: args.property,
          total_items: page.count,
          offset: args.offset ?? 0,
          items: page.items,
          available_properties: Object.keys(record).filter((k) => !k.startsWith('@')),
        });
      }

      const summary = summariseRecord(record);
      // The Linked Art records label persons "Person Identified by …"; the real names (all
      // spellings) are in the search index, so merge those in.
      const index = INDEX_OF_KIND[parsed.kind];
      const [indexNames, indexView] = await Promise.all([
        index ? variantsFor(index, parsed.id) : Promise.resolve([] as string[]),
        index && parsed.kind !== 'place' && parsed.kind !== 'thesaurus' ? indexSummary(index, parsed.id).catch(() => null) : Promise.resolve(null),
      ]);
      const recordNames = summary.names.filter((n) => !/ Identified by |^(Person|GLOB|ORG|Polity|gzm|CU)_/.test(n));
      // The index gives the preferred label first (persons: their first recorded name).
      const names = [...new Set([...indexNames, ...recordNames])];
      const usage = await usageFor(parsed.kind, parsed.id, names);
      const place = parsed.kind === 'place' ? await placeContext(parsed.id) : null;

      return json({
        kind: parsed.kind,
        ...summary,
        label: indexNames[0] ?? summary.label,
        names,
        ...(indexView ? { index_view: indexView } : {}),
        ...(usage ? { corpus_usage: usage } : {}),
        ...(place ? { place_context: place } : {}),
        links: {
          object_card: parsed.kind === 'document' ? undefined : objectCardUrl(parsed.uri),
          viewer: parsed.kind === 'document' ? viewerUrlForDocument(parsed.id) : undefined,
          json_ld: parsed.uri,
        },
        tip: 'Follow linkedEntities with get_record; use property=<name> to see a property in full.',
        provenance: provenance([parsed.uri], parsed.kind === 'document' ? [CAVEATS.documents] : [CAVEATS.referenceData]),
      });
    }),
  );
}

async function usageFor(kind: string, id: string, names: string[]): Promise<Record<string, unknown> | null> {
  if (kind === 'place') {
    const [r] = await esMsearch([{ index: 'documents', body: countBody({ term: { annotatedText: `placeId:${id}` } }) }]);
    const records = await referenceRecordsAt(id).catch(() => null);
    return {
      documents_with_linked_place_tag: countOf(r),
      ...(records ? { reference_records_linked_to_it_or_within_it: records } : {}),
      search_hint: `search_documents with entities=["${id}"]; persons there: analyze_persons or search_reference_data with place="${id}"`,
    };
  }
  if (kind === 'thesaurus') {
    // Person words tagged with the concept or one below it (the document-level paths of professions are empty in the index of 9 December 2026).
    const family = await conceptFamily(id).catch(() => ({ ids: [id], below: 0, left_out: 0 }));
    const responses = await esMsearch([
      { index: 'documents', body: countBody({ term: { annotatedText: `personId:${id}` } }) },
      { index: 'documents', body: countBody({ bool: { should: [{ terms: { annotatedText: family.ids.map((c) => `personId:${c}`) } }, { match_phrase: { professionIdPaths: id } }], minimum_should_match: 1 } }) },
      { index: 'documents', body: countBody({ match_phrase: { documentTypeIdPaths: id } }) },
      { index: 'persons', body: countBody(conceptClause('personOccupation', id)) },
      { index: 'persons', body: countBody(conceptClause('personStatus', id)) },
      { index: 'persons', body: countBody(conceptClause('personIdentity', id)) },
      { index: 'concepts', body: countBody(conceptClause('conceptPath', id)) },
      { index: 'places', body: countBody(conceptClause('placeClassification', id)) },
      { index: 'ships', body: countBody(conceptClause('shipClassification', id)) },
    ]);
    const [role, profession, doctype, occupation, status, identity, below, places, ships] = responses.map(countOf);
    return {
      documents_with_role_tag: role,
      documents_with_role_tag_or_one_below_it: profession,
      ...(family.left_out ? { role_tag_note: `${family.left_out} of the ${family.below} concepts below it (least used by persons) are left out of that count: too many for one search.` } : {}),
      documents_of_this_type: doctype,
      persons_with_occupation: occupation,
      persons_with_status: status,
      persons_with_identity: identity,
      ...(places ? { places_of_this_type: places } : {}),
      ...(ships ? { ships_of_this_type: ships } : {}),
      concepts_below_it: Math.max(0, below - 1),
      note: 'Counts include narrower concepts where the field is hierarchical. browse_concepts shows the paths to the concept and its narrower concepts.',
    };
  }
  if (kind === 'person' || kind === 'ship' || kind === 'group' || kind === 'polity') {
    const spellings = names.filter((n) => n.length > 2).map((n) => n.replace(/^(Ship|Person|Polity|Organisation) /, '')).slice(0, 20);
    if (!spellings.length) return null;
    const [r] = await esMsearch([
      { index: 'documents', body: countBody({ bool: { should: spellings.map((n) => ({ match_phrase: { annotatedText: n } })), minimum_should_match: 1 } }) },
    ]);
    return { documents_containing_a_recorded_name: countOf(r), method: 'phrase match on recorded spellings (approximate)', search_hint: `search_documents with entities=["${id}"]` };
  }
  return null;
}

async function inventorySummary(inventory: string) {
  const [info, docs] = await Promise.all([
    inventoryInfo(inventory),
    esSearch<Record<string, any>>('documents', {
      size: 200,
      _source: ['identifier', 'title', 'dateBegin', 'dateEnd', 'scanCount', 'settlement', 'archiveDescription'],
      query: { term: { inventoryNumber: inventory } },
      sort: [{ dateBegin: 'asc' }],
      track_total_hits: true,
    }),
  ]);
  const first = docs.hits.hits[0]?._source;
  return {
    kind: 'inventory',
    inventory,
    label: info.label,
    scans: info.scanCount,
    manifest: manifestUri(inventory),
    metadata: info.metadata,
    archive_path: first?.archiveDescription,
    documents_total: docs.hits.total.value,
    documents: docs.hits.hits.map((h) => ({
      document_id: h._source.identifier,
      title: h._source.title,
      date: h._source.dateBegin === h._source.dateEnd ? h._source.dateBegin : `${h._source.dateBegin} / ${h._source.dateEnd}`,
      scans: h._source.scanCount,
      settlement: h._source.settlement || null,
    })),
    provenance: provenance([manifestUri(inventory), `${config.searchBase}/${config.documentsIndex}/_search`], [CAVEATS.documents], [await indexVersion('documents')]),
    uri: uriFor('inventory', inventory),
  };
}

/** What the object index has of a record: its years, places and classifications, with labels. */
async function indexSummary(index: NonNullable<(typeof INDEX_OF_KIND)[keyof typeof INDEX_OF_KIND]>, id: string): Promise<Record<string, unknown> | null> {
  const data = await esSearch<Record<string, any>>(index, { size: 1, query: { ids: { values: [recordKey(index, id)] } } });
  const s = data.hits.hits[0]?._source;
  if (!s) return null;
  const years = yearSpan(s);
  const conceptFields = Object.keys(s).filter((k) => k !== 'place' && Array.isArray(s[k]) && s[k].some((v: unknown) => typeof v === 'string' && v.startsWith('thesaurus:')));
  const placeFields = Object.keys(s).filter((k) => Array.isArray(s[k]) && s[k].some((v: unknown) => typeof v === 'string' && /(^|\|)place:/.test(v)));
  const labels = await conceptLabels(conceptFields.flatMap((f) => wayLeaves(s[f])));
  const graph = placeFields.length ? await placeGraph().catch(() => null) : null;
  const out: Record<string, unknown> = {};
  if (years.from) out.years = years.from === years.to ? `${years.from}` : `${years.from}–${years.to}`;
  for (const field of conceptFields) out[field] = wayLeaves(s[field]).map((c) => `${labels.get(c) ?? c} (${c})`);
  for (const field of placeFields) {
    out[field] = wayLeaves(s[field]).filter((p) => !/^https?:/.test(p)).map((p) => (graph?.nodes.has(p) ? placeName(graph, p) : p));
  }
  const geo = (s.place ?? []).filter((p: string) => /^https?:/.test(p));
  if (geo.length) out.places_elsewhere = geo;
  for (const field of ['shipOwner', 'polityRuler', 'polityDynasty', 'personPolity'] as const) if (s[field]?.length) out[field] = s[field];
  out.index = data.hits.hits[0]._index;
  return out;
}

/** Where a place sits among the others: coordinates, part of, contains, overlaps. */
async function placeContext(id: string): Promise<Record<string, unknown> | null> {
  const graph = await placeGraph().catch(() => null);
  const node = graph?.nodes.get(id);
  if (!graph || !node) return null;
  const name = (p: string) => `${graph.nodes.get(p)?.label ?? p} (${p})`;
  return {
    ...(node.point ? { coordinates: node.point } : { coordinates: null }),
    part_of: node.parents.map(name),
    broader_chains: broaderChains(graph, id).map((c) => c.chain.map((n) => `${n.label} (${n.id})`).join(' → ')),
    contains_directly: node.children.length,
    overlaps: node.overlaps.map(name),
    more: `explore_places with place="${id}" lists contained and nearby places with document counts`,
  };
}
