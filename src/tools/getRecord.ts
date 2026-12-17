import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { countBody, countOf, esMsearch } from '../globalise/es.ts';
import { hasRecordPage, manifestUri, parseId, recordPage, uriFor, viewerUrlForDocument, viewerUrlForInventory, type EntityKind } from '../globalise/ids.ts';
import { recordProperty, summariseRecord } from '../globalise/linkedart.ts';
import { variantsFor } from '../globalise/lookup.ts';
import { broaderChains, placeGraph } from '../globalise/places.ts';
import { conceptClause, INDEX_OF_KIND, referenceRecordsAt } from '../globalise/records.ts';
import { indexSummary } from '../globalise/referenceContext.ts';
import { inventoryDocuments, inventoryPlacements, INVENTORY_SET } from '../globalise/inventory.ts';
import { inventoryInfo } from '../globalise/scan.ts';
import { linkedDocuments, LINKED_DOCUMENTS } from '../globalise/usage.ts';
import { fetchJson } from '../util/http.ts';
import { CAVEATS, json, provenance, READ_ONLY, safe } from './common.ts';

type Args = { id: string; property?: string; offset?: number; limit?: number };

/** As many characters as the items of one property are given in. */
const MAX_PROPERTY_CHARS = 40_000;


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
        const offset = args.offset ?? 0;
        const page = recordProperty(record, args.property, offset, args.limit ?? 10);
        // An item of a record can be thousands of lines (a voyage with all its events): to a budget.
        const items: unknown[] = [];
        let used = 0;
        for (const item of page.items) {
          const size = JSON.stringify(item).length;
          if (items.length && used + size > MAX_PROPERTY_CHARS) break;
          items.push(size > MAX_PROPERTY_CHARS ? `${JSON.stringify(item).slice(0, MAX_PROPERTY_CHARS)}… (this item is cut: it is ${size} characters)` : item);
          used += size;
        }
        return json({
          uri: parsed.uri,
          property: args.property,
          total_items: page.count,
          offset,
          items,
          ...(items.length < page.items.length ? { more: `${items.length} of the ${page.items.length} items asked for are given (they are large); go on with offset=${offset + items.length}.` } : {}),
          available_properties: Object.keys(record).filter((k) => !k.startsWith('@')),
        });
      }

      const summary = summariseRecord(record);
      // The Linked Art records label persons "Person Identified by …"; the real names (all
      // spellings) are in the search index, so merge those in.
      // What the search indices add to the record. Without them the record itself is still the answer.
      const index = INDEX_OF_KIND[parsed.kind];
      const notAdded: string[] = [];
      const optional = <T>(what: string, load: Promise<T>, without: T): Promise<T> =>
        load.catch((error: unknown) => {
          notAdded.push(`${what} (${error instanceof Error ? error.message : String(error)})`);
          return without;
        });
      const [indexNames, indexView, usage, place] = await Promise.all([
        index ? optional('the names of the index', variantsFor(index, parsed.id), [] as string[]) : [],
        index && parsed.kind !== 'place' && parsed.kind !== 'thesaurus' ? optional('the view of the search index', indexSummary(index, parsed.id), null) : null,
        optional('the usage in the corpus', usageFor(parsed.kind, parsed.id), null),
        parsed.kind === 'place' ? placeContext(parsed.id) : null,
      ]);
      const recordNames = summary.names.filter((n) => !/ Identified by |^(Person|GLOB|ORG|Polity|gzm|CU)_/.test(n));
      // The index gives the preferred label first (persons: their first recorded name).
      const names = [...new Set([...indexNames, ...recordNames])];

      return json({
        kind: parsed.kind,
        ...summary,
        label: indexNames[0] ?? summary.label,
        names,
        ...(indexView ? { index_view: (({ label: _label, also_recorded_as: _names, ...view }) => view)(indexView) } : {}),
        ...(usage ? { corpus_usage: usage } : {}),
        ...(place ? { place_context: place } : {}),
        ...(notAdded.length ? { not_added: notAdded.map((what) => `Could not be added to this answer: ${what}.`) } : {}),
        // The page of the record on the portal, as every other tool gives it.
        ...(hasRecordPage(parsed.kind) ? { object_card_url: recordPage(parsed.kind, parsed.id) } : {}),
        ...(parsed.kind === 'document' ? { viewer_url: viewerUrlForDocument(parsed.id) } : {}),
        json_ld: parsed.uri,
        tip: 'Follow linkedEntities with get_record; use property=<name> to see a property in full.',
        provenance: provenance([parsed.uri], parsed.kind === 'document' ? [CAVEATS.documents] : [CAVEATS.referenceData]),
      });
    }),
  );
}

/**
 * How often the corpus uses a record: the documents whose text is linked to it (the number that
 * search_documents finds for its id: usage.ts), and the records that name it.
 */
async function usageFor(kind: EntityKind, id: string): Promise<Record<string, unknown> | null> {
  const found = (await linkedDocuments([{ kind, id }])).get(`${kind}:${id}`);
  if (!found) return null;
  if (kind === 'place') {
    const records = await referenceRecordsAt(id).catch(() => null);
    return {
      documents_with_a_linked_mention: found.documents,
      ...(records ? { reference_records_linked_to_it_or_within_it: records } : {}),
      what_is_counted: LINKED_DOCUMENTS.record,
      search_hint: `search_documents with entities=["${id}"]; persons there: analyze_persons or search_reference_data with place="${id}"`,
    };
  }
  if (kind === 'thesaurus') {
    const responses = await esMsearch([
      { index: 'persons', body: countBody(conceptClause('personOccupation', id)) },
      { index: 'persons', body: countBody(conceptClause('personStatus', id)) },
      { index: 'persons', body: countBody(conceptClause('personIdentity', id)) },
      { index: 'places', body: countBody(conceptClause('placeClassification', id)) },
      { index: 'ships', body: countBody(conceptClause('shipClassification', id)) },
    ]);
    const [occupation, status, identity, places, ships] = responses.map(countOf);
    return {
      documents_with_a_linked_mention: found.documents,
      linked_to_this_concept_itself: found.itself,
      documents_of_this_type: found.ofThisType,
      persons_with_occupation: occupation,
      persons_with_status: status,
      persons_with_identity: identity,
      ...(places ? { places_of_this_type: places } : {}),
      ...(ships ? { ships_of_this_type: ships } : {}),
      concepts_below_it: found.conceptsBelow,
      what_is_counted: `${LINKED_DOCUMENTS.concept}. The counts of persons, places and ships include the concepts below it; an occupation is also a status in the person records. browse_concepts shows the paths to the concept and its narrower concepts.`,
      search_hint: `search_documents with entities=["${id}"] (with the concepts below it)`,
    };
  }
  return {
    documents_with_a_linked_mention: found.documents,
    what_is_counted: `${LINKED_DOCUMENTS.record}${kind === 'group' || kind === 'polity' ? '; few mentions of organisations and polities are linked, so also search by name' : ''}`,
    search_hint: `search_documents with entities=["${id}"]`,
  };
}

/** The documents an inventory answer lists; documents_total counts them all. */
const MAX_INVENTORY_DOCUMENTS = 200;

async function inventorySummary(inventory: string) {
  const [info, documents, placements] = await Promise.all([
    inventoryInfo(inventory),
    inventoryDocuments(inventory),
    // Without the inventory set the rest of the answer stands.
    inventoryPlacements(inventory).catch((error: unknown) => (error instanceof Error ? error.message : String(error))),
  ]);
  const listed = documents.slice(0, MAX_INVENTORY_DOCUMENTS);
  const shared = documents.some((doc) => doc.entries.length > 1);
  return {
    kind: 'inventory',
    inventory,
    label: info.label,
    scans: info.scanCount,
    manifest: manifestUri(inventory),
    metadata: info.metadata,
    ...(typeof placements === 'string'
      ? { archive_note: `Its place in the archive could not be read from the inventory set (${placements}).` }
      : placements.length
        ? {
            archive: placements,
            archive_note: `Where the inventory is in the archive (NL-HaNA 1.04.02), from the inventory set${placements.length > 1 ? `: it is in ${placements.length} series` : ''}. series_inventories = the inventories of that series; previous_inventory and next_inventory are its neighbours there (get_record with inventory:<number>).`,
          }
        : { archive_note: 'This inventory is not in the inventory set, so its place in the archive is not known here.' }),
    documents_total: documents.length,
    documents_note: [
      'The documents of the inventory, in the order of its table of contents (the manifest); search_documents and get_document find them by document_id.',
      documents.length > listed.length ? `The first ${listed.length} are listed; search_documents with inventory="${inventory}" pages through all of them.` : '',
      shared ? 'A document with table_of_contents_entries holds more than one item of the table of contents on the same scans: title and date are those of the first; the record of the document and the search results can give another of these items as its title.' : '',
      'date is null where the table of contents gives none; the index (and so the search results) gives such a document the date of the inventory (metadata.Date).',
    ].filter(Boolean).join(' '),
    documents: listed.map((doc) => ({
      document_id: doc.document_id,
      title: doc.entries[0].title,
      date: doc.entries[0].date,
      scans: doc.scans,
      ...(doc.entries.length > 1 ? { table_of_contents_entries: doc.entries } : {}),
    })),
    provenance: provenance([manifestUri(inventory), INVENTORY_SET], [CAVEATS.documents]),
    uri: uriFor('inventory', inventory),
    viewer_url: viewerUrlForInventory(inventory),
  };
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
