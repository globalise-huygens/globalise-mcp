// Parameters shared by search_documents, analyze_distribution, count_mentions and map_documents,
// and how they become one Elasticsearch query. The tools must agree exactly, so that a
// distribution describes the same result set the search returns.
//
// Everything but a region is one query tree in the query language of the portal: the `query`
// itself, and the other parameters as the fields they are (entities as ids, settlement:,
// language:, inventory:, doctype:, year:). So the search link is that tree written out.

import { z } from 'zod';
import { compile, localIdOf, type Query } from '../globalise/compile.ts';
import { FIELD_OF_KIND, fieldOf, hasPart, hasWildcard } from '../globalise/documentFields.ts';
import { parseId } from '../globalise/ids.ts';
import { countBody, countOf, esMsearch } from '../globalise/es.ts';
import { recordNames, regionIds, resolveQuery, withNames, type RecordMatching, type Resolution } from '../globalise/lookup.ts';
import { anyPlaceClause, hasRegion, resolveRegion, settlementsIn, type RegionSpec } from '../globalise/places.ts';
import { portalSearch, type PortalSearch } from '../globalise/portalSearch.ts';
import { leaves, marksText, parse, searchesTranslation, type Node } from '../globalise/query.ts';
import { CAVEATS } from './common.ts';
import { explainPlaces, type PlaceCriterion } from './placeExplanation.ts';

export const regionShape = z
  .object({
    within: z.string().optional().describe('A place id or name whose places form the region: everything recorded as part of it, at any depth (e.g. NEW_ADMIN_1076 = Kerala, GLOB_405 = Malabar coast, or "Ceylon"). explore_places shows what a place contains.'),
    bbox: z
      .object({ south: z.number().min(-90).max(90), west: z.number().min(-180).max(180), north: z.number().min(-90).max(90), east: z.number().min(-180).max(180) })
      .optional()
      .describe('A box in decimal degrees; places whose coordinates fall inside.'),
    near: z.string().optional().describe('A centre: place id or name, or "lat,lon"; with radius_km.'),
    radius_km: z.number().min(0.1).max(3000).optional().describe('Radius around near (default 25 km).'),
    follow_overlaps: z.boolean().default(true).describe('within: also include places recorded as overlapping a place in the region (other senses of a name: the city, kingdom and Company settlement of the same name). Text mentions are usually linked to only one of these.'),
  })
  .describe('Limit to a geographic region. Criteria given together are intersected.');

export const documentFilterShape = {
  query: z
    .string()
    .max(2000)
    .optional()
    .describe(
      'Search expression in the query language of globalise.nl/search (see globalise_about topic query_syntax): words, "phrases", wildcards*, fuzzy~1, AND/OR/NOT, (a b)~5 proximity, x NOT IN place, and fields for what the text tags: person: place: origin: ship: organisation: polity: (a name finds the words in a tagged name; an id finds every mention linked to that record, e.g. place:GLOB2_937, person:Person_26454), profession: status: identity: attribute: commodity: shiptype: document: concept: (a label or id of a thesaurus concept, with the concepts below it), event:Arriving or event:"Conflict & violence", field:* for any; and for the document: title: year:1680-1690 doctype: archive: inventory: settlement: language:. within:<place> is any place in a region. translation:( … ) searches the English machine translation instead (words as written: no stemming). Write the transcription part in period Dutch; include spelling variants with OR.',
    ),
  entities: z
    .array(z.string())
    .max(10)
    .optional()
    .describe('Ids or URIs of reference records that must be mentioned (all of them): places (GLOB2_…), persons (Person_…), ships (gzm_ship…), organisations (ORG_…), polities (Polity_…) or thesaurus concepts (uuid). Each is found where the text links a mention to that record, in any spelling (a concept with the concepts below it). For the places inside or around a place use region.'),
  year_from: z.number().int().min(1500).max(1900).optional().describe('Earliest year (documents whose date range overlaps).'),
  year_to: z.number().int().min(1500).max(1900).optional().describe('Latest year.'),
  settlement: z.string().optional().describe('Place of writing (the settlement a document was sent from), by its name in the index, e.g. Batavia, Ceylon, Coromandel, Bengalen, "Kaap de Goede Hoop", Ternate. A document sent from more than one settlement is found by each. Wildcards allowed.'),
  language: z.string().optional().describe('Language of the document, by English name or ISO 639-3 code: Dutch/nld (nearly all), French/fra, English/eng, Latin/lat, Malay/msa, Portuguese/por, ... A document can have several.'),
  inventory: z.string().optional().describe('Inventory (volume) number, e.g. 1968.'),
  document_type: z.string().optional().describe('Document type: thesaurus label (e.g. letter, resolution, daily journal) or concept id; narrower types included.'),
  match_records: z
    .enum(['links', 'links_and_names'])
    .default('links')
    .describe(
      'How a record that is given by id (a person, place, ship, organisation or polity, in entities or after its field) is found. links: only the mentions that the Globalise data links to that record, in any spelling; this relies on the automatic linking. links_and_names: also its names (those of its record, and the spellings that the text links to it elsewhere) as words inside a tagged name, linked or not; this finds mentions that were not linked, and other persons, places or ships with the same name. This is the user\'s choice: the answer gives the number of documents for both in record_matching; tell the user and ask which they want.',
    ),
  region: regionShape.optional(),
  region_applies_to: z
    .enum(['mentions', 'place_of_writing', 'either'])
    .default('mentions')
    .describe('mentions: the text mentions a place in the region (linked place tags); place_of_writing: the settlement field names a place in the region (name match); either.'),
};

export type DocumentFilterArgs = {
  query?: string;
  entities?: string[];
  year_from?: number;
  year_to?: number;
  settlement?: string;
  language?: string;
  inventory?: string;
  document_type?: string;
  match_records?: RecordMatching;
  region?: RegionSpec;
  region_applies_to?: 'mentions' | 'place_of_writing' | 'either';
};

export interface BuiltDocumentQuery {
  query: Query;
  /** The whole search but its region, as one query tree with every id looked up. */
  tree: Node | null;
  /** Whether the search asks for something that the index marks in the transcription: words, mentions, events. */
  marksText: boolean;
  /** Whether the search asks for words in the English translation. */
  searchesTranslation: boolean;
  resolutions: Resolution[];
  caveats: string[];
  /** Which place data and mentions the search used, what it left out, limitations; null without places. */
  placeExplanation: Record<string, unknown> | null;
  /** The ids of the places that a place, a within: or a region of this search asks for. */
  searchedPlaces: Set<string>;
  /** How the records that the search gives by id were found, and what the other way finds; null without such records. */
  recordMatching: Record<string, unknown> | null;
  /** The same search on globalise.nl/search, for the user to open and check. */
  portal: PortalSearch;
}

const RECORD_MATCHING = {
  links:
    'links: only the mentions that the Globalise data links to the record, in any spelling. It relies on the automatic linking: mentions that were not linked are missed (organisations and polities are hardly linked), wrong links are included.',
  links_and_names:
    'links_and_names: also the names of the record and the spellings that the text links to it elsewhere, as words inside a tagged name (of a person, place, ship or organisation), linked or not. It finds mentions that were not linked, and also other persons, places or ships with the same name; a surname alone finds everyone of that name.',
  ask: 'This is the user\'s choice, not yours. Unless the user has already chosen, tell them which of the two this search used and how many documents each finds, and ask whether to rely on the links of Globalise only or to include mentions by name and spelling as well; then pass match_records. Say in your answer which one a finding rests on.',
} as const;

/** The value of a parameter as the value of its field. */
const valueOf = (text: string): Node => (hasWildcard(text) ? { type: 'wildcard', value: text } : /[^\p{L}\p{N}_.-]/u.test(text) ? { type: 'phrase', value: text } : { type: 'term', value: text });
const field = (name: string, text: string): Node => ({ type: 'field', field: name, clause: valueOf(text.trim()) });

export async function buildFromArgs(args: DocumentFilterArgs): Promise<BuiltDocumentQuery> {
  const parsed = parse(args.query ?? '');
  const clauses: Node[] = parsed.tree ? [parsed.tree] : [];

  const unknown: string[] = [];
  for (const entity of args.entities ?? []) {
    const id = parseId(entity);
    const name = id ? FIELD_OF_KIND[id.kind] : undefined;
    if (!id || !name) unknown.push(entity);
    else clauses.push({ type: 'field', field: name, clause: { type: 'term', value: id.id } });
  }
  if (unknown.length) throw new Error(`Not a place, person, ship, organisation, polity or concept id: ${unknown.join(', ')}. Use search_reference_data to find ids.`);

  if (args.settlement?.trim()) clauses.push(field('settlement', args.settlement));
  if (args.language?.trim()) clauses.push(field('language', args.language));
  if (args.inventory?.trim()) clauses.push(field('inventory', args.inventory));
  if (args.document_type?.trim()) clauses.push(field('doctype', args.document_type));
  if (args.year_from !== undefined || args.year_to !== undefined) clauses.push({ type: 'year', from: args.year_from ?? 1500, to: args.year_to ?? 1900 });

  const { tree: linked, resolved, resolutions } = await resolveQuery(clauses.length > 1 ? { type: 'and', clauses } : (clauses[0] ?? null));
  for (const note of parsed.notes) resolutions.push({ field: 'query', input: args.query ?? '', method: note });

  // A record that is given by id: by the mentions that are linked to it, or by its names as well.
  const names = await recordNames(linked);
  const matching: RecordMatching = args.match_records ?? 'links';
  const named = linked && names.size ? withNames(linked, names) : linked;
  const tree = matching === 'links_and_names' ? named : linked;
  if (matching === 'links_and_names') {
    for (const record of names.values()) {
      const resolution = resolutions.find((r) => r.field === record.field && r.input === localIdOf(record.id));
      if (resolution) resolution.method = `by identity and by name (match_records=links_and_names): the words that the text links to this record, and its ${record.recorded.length + record.linkedSpellings.length} names and spellings as words inside a tagged name, linked or not (record_matching lists them); homonyms are found too`;
    }
  }

  // A region is no part of the query language: it is a clause next to the query.
  const must: Query[] = [];
  const searchedPlaces = new Set<string>([...resolved.regions.values()].flat());
  let regionSettlements: string[] | undefined;
  const notInLink: string[] = [];
  if (hasRegion(args.region)) {
    const scope = args.region_applies_to ?? 'mentions';
    const mentions = scope === 'place_of_writing' ? null : await regionIds(args.region);
    let written: Query | null = null;
    if (scope !== 'mentions') {
      const settlements = await settlementsIn((await resolveRegion(args.region)).members);
      regionSettlements = settlements;
      written = settlements.length ? { bool: { should: settlements.map((name) => hasPart('settlement', name)), minimum_should_match: 1 } } : { match_none: {} };
      resolutions.push({
        field: 'region (place of writing)',
        input: JSON.stringify(args.region),
        resolvedTo: settlements.length ? settlements.join(' | ') : 'no place of writing matches',
        method: 'places of writing (settlement field, by name) whose place record is in the region, or whose name equals a spelling of a place in it (homonyms can match); documents sent from several settlements count for each',
      });
    }
    if (mentions) {
      resolutions.push(mentions.resolution);
      for (const id of mentions.ids) searchedPlaces.add(id);
    }
    const inText = mentions ? anyPlaceClause(mentions.ids) : null;
    must.push(inText && written ? { bool: { should: [inText, written], minimum_should_match: 1 } } : (inText ?? written)!);
    notInLink.push(`region ${JSON.stringify(args.region)}${scope === 'mentions' ? '' : ` (${scope.replace(/_/g, ' ')})`}: the portal has no regions; the link searches without it`);
  }
  const toQuery = (of: Node | null): Query => {
    const all = [...(of ? [compile(of, resolved)] : []), ...must];
    return all.length > 1 ? { bool: { must: all } } : (all[0] ?? { match_all: {} });
  };
  const query = toQuery(tree);

  // What the other way would find, so that the user can choose.
  let recordMatching: Record<string, unknown> | null = null;
  if (names.size) {
    const [byLinks, byNames] = (await esMsearch([linked, named].map((of) => ({ index: 'documents' as const, body: countBody(toQuery(of)) })))).map((r) => ('error' in r ? null : countOf(r)));
    recordMatching = {
      used: matching,
      documents_found: { links: byLinks, links_and_names: byNames },
      records: [...names.values()].map((record) => ({
        record: `${record.label} (${localIdOf(record.id)})`,
        field: record.field,
        names_of_the_record: record.recorded,
        spellings_linked_to_it_in_the_text: record.linkedSpellings,
      })),
      what_each_finds: [RECORD_MATCHING.links, RECORD_MATCHING.links_and_names],
      names_note: 'names_of_the_record are those of the reference data; spellings_linked_to_it_in_the_text are how linked mentions of it are written in a random sample of 100 of its documents (most frequent first; those seen once are left out). With links_and_names each is searched as words inside a tagged name.',
      ask_the_user: RECORD_MATCHING.ask,
    };
  }

  // What the search is about: its values as they were given, without the names added for a record.
  const values = leaves(linked).filter((leaf) => leaf.field !== null && !leaf.inTranslation);
  const by = (leaf: (typeof values)[number]) => fieldOf(leaf.field!).search.by;
  const criteria: PlaceCriterion[] = [];
  for (const leaf of values) {
    const { name, search } = fieldOf(leaf.field!);
    const isPlace = (search.by === 'mention' && search.link === 'place') || search.by === 'region' || name === 'settlement';
    if (!isPlace || leaf.node.type === 'any' || leaf.node.type === 'year') continue;
    const id = leaf.node.type === 'entity' ? localIdOf(leaf.node.id) : undefined;
    if (id && search.by === 'mention') searchedPlaces.add(id);
    criteria.push({ field: name as PlaceCriterion['field'], text: leaf.node.type === 'entity' ? leaf.node.label : leaf.node.value, ...(id ? { id } : {}) });
  }

  const translation = searchesTranslation(tree);
  const region = hasRegion(args.region) || values.some((leaf) => by(leaf) === 'region');
  const caveats: string[] = [CAVEATS.htr, CAVEATS.documents];
  if (values.some((leaf) => ['mention', 'link'].includes(by(leaf)))) caveats.push(CAVEATS.links);
  if (values.some((leaf) => ['mention', 'link', 'concept', 'event', 'region'].includes(by(leaf)) && leaf.field !== 'doctype') || hasRegion(args.region)) caveats.push(CAVEATS.annotations);
  if (region) caveats.push(CAVEATS.regions);
  if (values.some((leaf) => by(leaf) === 'concept' && leaf.field !== 'doctype')) caveats.push(CAVEATS.concepts);
  if (translation) caveats.push(CAVEATS.translationSearch);

  const placeExplanation = await explainPlaces({ criteria, region: args.region, scope: args.region_applies_to, regionSettlements, withNames: matching === 'links_and_names' });
  const portal = portalSearch({ tree, notInLink });
  return { query, tree, marksText: marksText(tree) || (hasRegion(args.region) && (args.region_applies_to ?? 'mentions') !== 'place_of_writing'), searchesTranslation: translation, resolutions, caveats, placeExplanation, searchedPlaces, recordMatching, portal };
}
