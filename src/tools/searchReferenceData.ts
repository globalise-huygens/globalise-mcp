import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config, INDICES, type IndexKey } from '../config.ts';
import { esSearch, type EsQuery } from '../globalise/es.ts';
import { linkOf, parseWords } from '../globalise/annotatedText.ts';
import { compile } from '../globalise/compile.ts';
import { localId, recordPage, uriFor, wayLeaves, wayLevels, type EntityKind } from '../globalise/ids.ts';
import { labelsFor } from '../globalise/lookup.ts';
import { conceptLabels, conceptRecord, definitionFields, resolveConceptInput } from '../globalise/concepts.ts';
import { allNames, checkYears, conceptClause, namePatternClause, periodClause, placeOrOverlapsClause, yearSpan } from '../globalise/records.ts';
import { linkedDocuments, LINKED_DOCUMENTS } from '../globalise/usage.ts';
import { placeDataExplanation } from './placeExplanation.ts';
import { containedPlaces, normaliseName, placeGraph, placeName, placesMatching, resolvePlace, type PlaceGraph } from '../globalise/places.ts';
import { portalSearch, PORTAL_TABS } from '../globalise/portalSearch.ts';
import type { Pill } from '../globalise/query.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';

const KINDS = {
  persons: { index: 'persons', kind: 'person' },
  places: { index: 'places', kind: 'place' },
  ships: { index: 'ships', kind: 'ship' },
  organisations: { index: 'organisations', kind: 'group' },
  polities: { index: 'polities', kind: 'polity' },
  concepts: { index: 'concepts', kind: 'thesaurus' },
  conversions: { index: 'conversions', kind: 'conversion' },
} as const satisfies Record<string, { index: IndexKey; kind: EntityKind }>;

type KindKey = keyof typeof KINDS;

/** The fields of ways to thesaurus concepts that `classification` filters on, per kind. */
const CLASSIFICATION_FIELDS: Record<KindKey, string[]> = {
  persons: ['personOccupation', 'personStatus', 'personIdentity', 'personRelation'],
  places: ['placeClassification'],
  ships: ['shipClassification'],
  organisations: ['organizationClassification'],
  // As the concept: field of the portal searches the polities tab.
  polities: ['polityType', 'polityDynastyClassification'],
  concepts: ['conceptPath'],
  conversions: ['conversionUnit', 'conversionCommodity'],
};

/** Kinds whose records have dates (dateBegin/dateEnd) and a place field of ways. */
const DATED: KindKey[] = ['persons', 'ships', 'organisations', 'polities', 'conversions'];

type Args = {
  query?: string;
  kinds?: KindKey[];
  limit?: number;
  occupation?: string;
  status?: string;
  identity?: string;
  classification?: string;
  place?: string;
  year_from?: number;
  year_to?: number;
  count_mentions?: boolean;
};

function nameQuery(text: string): EsQuery {
  if (/[*?]/.test(text)) return namePatternClause(text, ['title', 'label']);
  return {
    bool: {
      should: [
        { match: { title: { query: text, operator: 'and', boost: 3 } } },
        { match: { label: { query: text, operator: 'and', boost: 3 } } },
        { match_phrase_prefix: { title: { query: text, max_expansions: 200 } } },
        { match: { title: { query: text, fuzziness: 'AUTO', operator: 'and' } } },
      ],
      minimum_should_match: 1,
    },
  };
}

/** Which places is a spelling actually linked to in the corpus? Place titles are often period spellings. */
async function attestedPlaceIds(text: string): Promise<Map<string, { surface: string; seen: number }>> {
  const pattern = `${text.toLowerCase().replace(/[*?\\]/g, '')}*`;
  if (pattern.length < 4) return new Map();
  const data = await esSearch('documents', {
    size: 25,
    _source: false,
    // The words that fit, inside a tagged place name.
    query: compile({ type: 'field', field: 'place', clause: { type: 'wildcard', value: pattern } }),
    highlight: { fields: { annotatedText: { type: 'annotated', number_of_fragments: 8, fragment_size: 80 } } },
  });
  const seen = new Map<string, { surface: string; seen: number }>();
  for (const hit of data.hits.hits) {
    for (const segment of (hit.highlight?.annotatedText ?? []).flatMap(parseWords)) {
      const id = typeof segment === 'string' || !segment.hit ? undefined : linkOf(segment, 'place');
      if (typeof segment === 'string' || !id) continue;
      const entry = seen.get(id) ?? { surface: segment.surface.trim(), seen: 0 };
      entry.seen += 1;
      seen.set(id, entry);
    }
  }
  return seen;
}

export function registerSearchReferenceData(server: McpServer) {
  server.registerTool(
    'search_reference_data',
    {
      title: 'Find persons, places, ships, organisations, polities, concepts, conversions',
      description:
        'Searches the Globalise reference data by name (any recorded spelling) and/or filters: persons, places, ships, organisations (e.g. VOC), polities (e.g. Mataram), thesaurus concepts (professions, ranks, statuses, identities, document types, commodities; each with its definition) and currency/unit conversions. Filters: classification (a concept; records with it or a narrower one: e.g. a ship type, a place type, an occupation, or for concepts everything below a broader concept), place (records linked to a place or any place within it: persons by place of birth, death, residence or service; ships by places of building and voyages), period (year_from/year_to on the dates of the record). Returns ids to use in search_documents (entities, or after a field: place:<id>, person:<id>, ship:<id>, profession:<id>, concept:<id>) and get_record, with dates, places and classifications, and the number of documents whose text is linked to each: the number that search_documents finds for the id (when count_mentions is on).',
      inputSchema: {
        query: z.string().max(200).optional().describe('Name or term, any spelling; wildcards allowed (e.g. "Coroman*", "koopman", "Pieter Both"). May be left out when filters are given.'),
        kinds: z.array(z.enum(Object.keys(KINDS) as [KindKey, ...KindKey[]])).optional().describe('Which kinds of record to search (default: all; with only filters, the kinds they apply to).'),
        limit: z.number().int().min(1).max(25).default(8).describe('Results per kind.'),
        occupation: z.string().optional().describe('Persons only: occupation concept (id or label; includes narrower).'),
        status: z.string().optional().describe('Persons only: status concept (id or label).'),
        identity: z.string().optional().describe('Persons only: identity concept (id or label).'),
        classification: z.string().optional().describe('A concept (id or label): only records classified with it or a narrower concept (ship, place, organisation or polity type; person occupation/status/identity; conversion unit or commodity; for concepts: concepts below it).'),
        place: z.string().optional().describe('A place (id or name): only records linked to it or to a place within it. For places: the places within it.'),
        year_from: z.number().int().min(1000).max(2000).optional().describe('Only records with a date in or after this year (persons, ships, organisations, polities, conversions).'),
        year_to: z.number().int().min(1000).max(2000).optional().describe('Only records with a date in or before this year.'),
        count_mentions: z.boolean().default(true).describe('Count the documents whose text links a mention to each record (documents_with_a_linked_mention: what search_documents finds for the id; a concept with the concepts below it).'),
      },
      annotations: { ...READ_ONLY, title: 'Search reference data' },
    },
    safe(async (args: Args) => {
      const text = (args.query ?? '').trim();
      checkYears(args.year_from, args.year_to);
      const hasPeriod = args.year_from !== undefined || args.year_to !== undefined;
      const personFilters = !!(args.occupation || args.status || args.identity);
      if (!text && !personFilters && !args.classification && !args.place && !hasPeriod) throw new Error('Give a query (a name or term) or at least one filter (classification, place, year_from/year_to, occupation, status, identity).');
      const kinds = args.kinds?.length
        ? args.kinds
        : personFilters
          ? (['persons'] as KindKey[])
          : (args.place || hasPeriod) && !text
            ? (Object.keys(KINDS) as KindKey[]).filter((k) => (hasPeriod ? DATED.includes(k) : k !== 'concepts'))
            : (Object.keys(KINDS) as KindKey[]);
      const limit = args.limit ?? 8;
      const out: Record<string, unknown[]> = {};
      const versions: string[] = [];
      const resolved: Array<Record<string, unknown>> = [];
      const skipped: string[] = [];

      const concept = async (field: string, input: string | undefined) => {
        if (!input) return null;
        const r = await resolveConceptInput(input);
        resolved.push({ field, input, resolved_to: `${r.label} (${r.id})`, method: r.method, ...(r.alternatives?.length ? { alternatives: r.alternatives } : {}) });
        labelOf.set(r.id, r.label);
        return r.id;
      };
      const labelOf = new Map<string, string>();
      const [occupation, status, identity, classification] = await Promise.all([
        concept('occupation', args.occupation),
        concept('status', args.status),
        concept('identity', args.identity),
        concept('classification', args.classification),
      ]);
      const graph = await placeGraph().catch(() => null);
      const place = args.place && graph ? resolvePlace(graph, args.place) : null;
      if (args.place && !place) throw new Error('The place data could not be loaded, so the place filter cannot be applied.');
      if (place && graph) {
        const overlaps = place.node.overlaps.map((id) => placeName(graph, id));
        resolved.push({ field: 'place', input: args.place, resolved_to: placeName(graph, place.node.id), method: `${place.method}; records linked to it${overlaps.length ? `, to a record that overlaps it (${overlaps.join(', ')})` : ''} or to a place within ${overlaps.length ? 'them' : 'it'}; places: the places within it` });
      }

      await Promise.all(
        kinds.map(async (key) => {
          const { index, kind } = KINDS[key];
          const filter: EsQuery[] = [];
          if (key === 'persons') {
            if (occupation) filter.push(conceptClause('personOccupation', occupation));
            if (status) filter.push(conceptClause('personStatus', status));
            if (identity) filter.push(conceptClause('personIdentity', identity));
          } else if (personFilters) {
            skipped.push(`${key}: occupation/status/identity apply to persons only`);
            return;
          }
          if (classification) filter.push({ bool: { should: CLASSIFICATION_FIELDS[key].map((f) => conceptClause(f, classification)), minimum_should_match: 1 } });
          if (place && graph) {
            if (key === 'concepts') {
              skipped.push('concepts: no place filter');
              return;
            }
            if (key === 'places') filter.push({ ids: { values: [...containedPlaces(graph, place.node.id, false).members].map((id) => `place:${id}`) } });
            else filter.push(placeOrOverlapsClause(place.node));
          }
          if (hasPeriod) {
            if (!DATED.includes(key)) {
              skipped.push(`${key}: no dates`);
              return;
            }
            filter.push(periodClause(args.year_from, args.year_to)!);
          }
          const query: EsQuery = { bool: { ...(text ? { must: [nameQuery(text)] } : {}), filter } };
          const data = await esSearch<Record<string, any>>(index, { size: limit, track_total_hits: true, query });
          versions.push(...data.hits.hits.map((h) => h._index));

          // The name search also takes a spelling that is close: said per result.
          const asked = text && !/[*?]/.test(text) ? normaliseName(text).split(' ').filter(Boolean) : [];
          const hasWords = (names: string[]) => names.some((name) => asked.every((word) => normaliseName(name).split(' ').some((part) => part.startsWith(word))));
          const items = data.hits.hits.map((hit) => {
            const id = localId(hit._id);
            const years = yearSpan(hit._source);
            const names = allNames(index, hit._source);
            return {
              id,
              names,
              ...(asked.length && !hasWords(names) ? { match: `a similar spelling: no name of this record has “${text}”` } : {}),
              ...(years.from ? { years: years.from === years.to ? `${years.from}` : `${years.from}–${years.to}` } : {}),
              uri: uriFor(kind, id),
              object_card_url: recordPage(kind, id),
              _source: hit._source,
            } as Record<string, any>;
          });

          if (key === 'places' && text && !place) {
            // Add places that the corpus tags with this spelling, even if the record title differs.
            const attested = await attestedPlaceIds(text).catch(() => new Map());
            const missing = [...attested.keys()].filter((id) => !items.some((item) => item.id === id));
            const labels = await labelsFor('places', missing);
            for (const id of missing.slice(0, limit)) {
              items.push({
                id,
                names: [labels.get(id) ?? id], // replaced by all spellings in addPlaceContext
                uri: uriFor('place', id),
                object_card_url: recordPage('place', id),
                note: `the corpus tags the spelling "${attested.get(id)?.surface}" with this place`,
              });
            }
            if (graph) {
              // Levels of the hierarchy without a record of their own are never linked in the text.
              for (const node of placesMatching(graph, text, limit).filter((n) => !n.indexed && !items.some((i) => i.id === n.id))) {
                const exact = node.names.some((name) => normaliseName(name) === normaliseName(text));
                items[exact ? 'unshift' : 'push']({
                  id: node.id,
                  names: node.names,
                  uri: uriFor('place', node.id),
                  note: `a region that ${node.children.length} place records are part of (no record of its own, never linked in the text); search inside it with region={"within":"${node.id}"}`,
                });
              }
            }
          }
          if (key === 'places' && graph) addPlaceContext(graph, items);
          await addRecordDetails(key, items, graph);
          for (const item of items) delete item._source;

          if (args.count_mentions !== false && items.length) await addMentionCounts(key, items);
          out[key] = items;
          if (data.hits.total.value > items.length) (out as Record<string, unknown>)[`${key}_total`] = data.hits.total.value;
        }),
      );

      // The same search on the tabs of globalise.nl/search: one link per kind that was searched.
      const pills: Pill[] = [
        ...([['profession', occupation], ['status', status], ['identity', identity], ['concept', classification]] as const)
          .filter(([, id]) => id)
          .map(([field, id]) => ({ field, id: `thesaurus:${id}`, label: labelOf.get(id!) ?? id! })),
        ...(place && graph ? [{ field: 'place', id: `place:${place.node.id}`, label: graph.nodes.get(place.node.id)?.label ?? place.node.id }] : []),
      ];
      const portal = Object.fromEntries(
        await Promise.all(
          // A link for each kind that has results.
          Object.keys(out).filter((key) => PORTAL_TABS.has(key) && out[key].length).map(async (key) => [key, await portalSearch({ pills, text: text || undefined, yearFrom: args.year_from, yearTo: args.year_to, tab: key })] as const),
        ),
      );

      return json({
        ...(text ? { query: text } : {}),
        ...(resolved.length ? { query_interpretation: resolved } : {}),
        ...(Object.keys(portal).length
          ? {
              search_on_globalise_nl: portal,
              search_on_globalise_nl_note:
                'The same search on the tabs of the portal. The portal searches names in its own way (plain words in the names and their spelling variants; no similar spellings as here), and a region that has no record of its own cannot be searched by name there, so its counts can differ from these.',
            }
          : {}),
        results: out,
        ...(skipped.length ? { not_searched: skipped } : {}),
        ...(out.places?.length || place ? { place_data_explanation: placeDataExplanation(false) } : {}),
        how_to_use:
          'Pass ids to search_documents via entities=[…] or after a field (person:<id>, place:<id>): each finds the mentions that the text links to that record, in any spelling (documents_with_a_linked_mention is in how many documents; a record with 0 is linked nowhere, as most organisations and polities are: search it by name). Open a record with get_record. object_card_url is the page of a record on the portal (a concept: its definition and source; a person or ship: names, dates, sources): link the user to it when you name the record. For a place with the places inside or around it, use region={"within": id} or {"near": id, "radius_km": …}; explore_places shows its relations. To count persons by occupation, place or decade, use analyze_persons.',
        provenance: provenance(
          kinds.map((k) => `${config.searchBase}/${INDICES[KINDS[k].index]}/_search`),
          [CAVEATS.referenceData, CAVEATS.links, `Counts are numbers of documents, not of mentions: ${LINKED_DOCUMENTS.record}. A concept: ${LINKED_DOCUMENTS.concept}.`, ...(hasPeriod ? ['Dates are those on the record (persons: birth, death, start and end of a status; ships: building, voyages, ownership): a record without dates is not found by a period.'] : [])],
          versions.length ? [...new Set(versions)] : [await indexVersion('documents')],
        ),
      });
    }),
  );
}

/** Classifications, places and related names of each result, from its index record, with labels. */
async function addRecordDetails(key: KindKey, items: Array<Record<string, any>>, graph: PlaceGraph | null) {
  const sources = items.map((i) => (i._source ?? {}) as Record<string, any>);
  const conceptFields: Record<string, string> = {
    places_types: 'placeClassification',
    persons_occupations: 'personOccupation',
    persons_statuses: 'personStatus',
    persons_identities: 'personIdentity',
    persons_relations: 'personRelation',
    ships_types: 'shipClassification',
    organisations_types: 'organizationClassification',
    polities_types: 'polityType',
    polities_dynasty_types: 'polityDynastyClassification',
    conversions_units: 'conversionUnit',
    conversions_commodities: 'conversionCommodity',
  };
  const wanted = Object.entries(conceptFields).filter(([name]) => name.startsWith(`${key}_`));
  const ids = sources.flatMap((s) => wanted.flatMap(([, field]) => wayLeaves(s[field])));
  const broader = key === 'concepts' ? sources.flatMap((s) => (s.conceptPath ?? []).map((w: string) => wayLevels(w).at(-2)).filter(Boolean)) : [];
  const schemes = key === 'concepts' ? sources.flatMap((s) => wayLeaves(s.conceptScheme)) : [];
  const labels = await conceptLabels([...ids, ...broader, ...schemes]);
  const placeLabel = (id: string) => (graph?.nodes.get(id) ? placeName(graph, id) : id);

  items.forEach((item, i) => {
    const s = sources[i];
    for (const [name, field] of wanted) {
      let values = wayLeaves(s[field]);
      // Occupations are statuses too: list them once.
      if (name === 'persons_statuses') values = values.filter((v) => !wayLeaves(s.personOccupation).includes(v));
      if (values.length) item[name.slice(key.length + 1)] = values.map((v) => `${labels.get(v) ?? v} (${v})`);
    }
    if (key !== 'places' && key !== 'concepts') {
      const places = wayLeaves(s.place);
      if (places.length) item.places = places.slice(0, 8).map(placeLabel).concat(places.length > 8 ? [`… ${places.length - 8} more`] : []);
    }
    if (key === 'ships') {
      for (const [name, field] of [['departures', 'shipDeparture'], ['arrivals', 'shipArrival']] as const) {
        const places = wayLeaves(s[field]);
        if (places.length) item[name] = places.slice(0, 6).map(placeLabel).concat(places.length > 6 ? [`… ${places.length - 6} more`] : []);
      }
      if (s.shipOwner?.length) item.owners = s.shipOwner.slice(0, 5);
    }
    if (key === 'polities') {
      if (s.polityRuler?.length) item.rulers = s.polityRuler.slice(0, 10);
      if (s.polityDynasty?.length) item.dynasties = s.polityDynasty.slice(0, 5);
    }
    if (key === 'persons' && s.personPolity?.length) item.polity = wayLeaves(s.personPolity);
    if (key === 'concepts') {
      const up = [...new Set((s.conceptPath ?? []).map((w: string) => wayLevels(w).at(-2)).filter(Boolean))] as string[];
      if (up.length) item.broader = up.map((b) => `${labels.get(b) ?? b} (${b})`);
      const sch = wayLeaves(s.conceptScheme);
      if (sch.length) item.vocabularies = sch.map((v) => labels.get(v) ?? v);
    }
  });
  // What a concept means, as its record defines it, with where that is from.
  if (key === 'concepts') {
    const records = await Promise.all(items.map((item) => conceptRecord(item.id).catch(() => null)));
    items.forEach((item, i) => Object.assign(item, definitionFields(records[i])));
  }
}

/** The documents that the text links to each record or concept: the number that a search for its id finds (usage.ts). */
async function addMentionCounts(key: KindKey, items: Array<Record<string, any>>) {
  if (key === 'conversions') return;
  const { kind } = KINDS[key];
  const counted = await linkedDocuments(items.map((item) => ({ kind, id: item.id })));
  for (const item of items) {
    const found = counted.get(`${kind}:${item.id}`);
    if (!found) continue;
    item.documents_with_a_linked_mention = found.documents;
    if (key === 'concepts') {
      item.linked_to_this_concept_itself = found.itself;
      if (found.ofThisType) item.documents_of_this_type = found.ofThisType;
      if (found.conceptsBelow) item.concepts_below_it = found.conceptsBelow;
    }
  }
}

/** Coordinates, types and "part of" for place results, from the place graph. */
function addPlaceContext(graph: PlaceGraph, items: Array<Record<string, any>>) {
  const nodes = items.map((item) => graph.nodes.get(item.id));
  items.forEach((item, i) => {
    const node = nodes[i];
    if (!node) return;
    item.label = node.label;
    item.names = node.names;
    if (node.point) item.coordinates = { lat: node.point.lat, lon: node.point.lon };
    if (node.country.length) item.modern_country = node.country;
    if (node.parents.length) item.part_of = node.parents.map((p) => placeName(graph, p));
    if (node.children.length) item.contains_places = node.children.length;
    if (node.overlaps.length) item.overlaps = node.overlaps.map((o) => placeName(graph, o));
  });
}
