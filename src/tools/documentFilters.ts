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
import { parseId, type EntityKind } from '../globalise/ids.ts';
import { countBody, countOf, esMsearch } from '../globalise/es.ts';
import { recordNames, regionIds, resolveQuery, withNames, type RecordMatching, type Resolution } from '../globalise/lookup.ts';
import { anyPlaceClause, hasRegion, resolveRegion, settlementsIn, type RegionSpec } from '../globalise/places.ts';
import { portalSearch, type PortalSearch } from '../globalise/portalSearch.ts';
import { leaves, marksText, parse, searchesTranslation, type Node } from '../globalise/query.ts';
import { describeRecords, RECORD_PAGES, type RecordContext } from '../globalise/referenceContext.ts';
import { expandableWords, fetchVariants, VARIANTS_SOURCE, withVariants } from '../globalise/variants.ts';
import { CAVEATS } from './common.ts';
import { explainPlaces, type PlaceCriterion } from './placeExplanation.ts';

export const regionShape = z
  .object({
    within: z.string().optional().describe('A place id or name whose places form the region: everything recorded as part of it, at any depth (e.g. NEW_ADMIN_1076 = Kerala, GLOB_405 = Malabar coast, or "Maluku"). Few places have others recorded as part of them: explore_places shows what a place contains, and whether a box or a radius covers more.'),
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
  settlement: z.string().optional().describe('Place of writing (the settlement a document was sent from), by its name in the index, e.g. Batavia, Ceylon, Coromandel, Bengalen, "Kaap de Goede Hoop", Ternate. A document sent from more than one settlement is found by each; "Batavia, Surat" finds the documents sent from both. Wildcards allowed.'),
  language: z.string().optional().describe('Language of the document, by English name or ISO 639-3 code: Dutch/nld (nearly all), French/fra, English/eng, Latin/lat, Malay/msa, Portuguese/por, ... A document can have several.'),
  inventory: z.string().optional().describe('Inventory (volume) number, e.g. 1968.'),
  document_type: z.string().optional().describe('Document type: thesaurus label (e.g. letter, resolution, daily journal) or concept id; narrower types included.'),
  match_records: z
    .enum(['links', 'links_and_names'])
    .default('links')
    .describe(
      'How a record that is given by id (a person, place, ship, organisation or polity, in entities or after its field) is found. links: only the mentions that the Globalise data links to that record, in any spelling; this relies on the automatic linking. links_and_names: also its names (those of its record, and the spellings that the text links to it in a sample of its documents, where they look like one of those names) as words inside a tagged name, linked or not; this finds mentions that were not linked, and other persons, places or ships with the same name. This is the user\'s choice: the answer gives the number of documents for both in record_matching; tell the user and ask which they want.',
    ),
  spelling_variants: z
    .boolean()
    .default(false)
    .describe(
      'Also search every plain word of the query in its spelling variants, as the search page of the portal does (kweepeer: a historical lexicon and word embeddings of the corpus): paard also finds paerd, peerd, paart. Not for a phrase in quotes, a word with a wildcard or ~, or the value of a field. Without it a word is searched as written. The answer lists the variants and the number of documents with and without them (spelling_variants); the variants are suggestions, and some are other words.',
    ),
  region: regionShape.optional(),
  region_applies_to: z
    .enum(['mentions', 'place_of_writing', 'either'])
    .default('mentions')
    .describe('mentions: the text mentions a place in the region (linked place tags); place_of_writing: the document was sent from a settlement whose place is in the region (35 settlements; a third of the documents has none); either.'),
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
  spelling_variants?: boolean;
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
  /** The spelling variants that the plain words were searched with, or that they can be searched with; null without plain words. */
  spellingVariants: Record<string, unknown> | null;
  /** What the reference data says about the records and concepts of the search, with their pages; null without any. */
  referenceData: Record<string, unknown> | null;
  /**
   * What is marked and counted as a mention: the search without its region parameter, which only
   * says which documents are meant. With nothing else to mark, the places of the region.
   */
  markQuery: Query;
  /** The years that the search is limited to, by year_from/year_to or a year: at the top of the query; null without. */
  years: { from: number; to: number } | null;
  /** The same search on globalise.nl/search, for the user to open and check. */
  portal: PortalSearch;
  /** Whether the search has a region, which the portal can't search: its link is the search without it. */
  hasRegion: boolean;
}

/** As many records and concepts of a search as are described for context. */
const MAX_DESCRIBED = 8;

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

/**
 * The query and the other parameters as one tree, each parameter as the field that it is: what
 * the search link holds. Without the lookups, the names and variants, and the region. Pure.
 */
export function treeOfArgs(args: DocumentFilterArgs): { tree: Node | null; notes: string[] } {
  const parsed = parse(args.query ?? '');
  const clauses: Node[] = parsed.tree ? (parsed.tree.type === 'and' ? [...parsed.tree.clauses] : [parsed.tree]) : [];

  const unknown: string[] = [];
  for (const entity of args.entities ?? []) {
    const id = parseId(entity);
    const name = id ? FIELD_OF_KIND[id.kind] : undefined;
    if (!id || !name) unknown.push(entity);
    else clauses.push({ type: 'field', field: name, clause: { type: 'term', value: id.id } });
  }
  if (unknown.length) throw new Error(`Not a place, person, ship, organisation, polity or concept id: ${unknown.join(', ')}. Use search_reference_data to find ids.`);

  // "Batavia, Surat", as an answer shows a document that was sent from both: each of them.
  const settlements = (args.settlement ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  if (settlements.length) clauses.push({ type: 'field', field: 'settlement', clause: settlements.length > 1 ? { type: 'and', clauses: settlements.map(valueOf) } : valueOf(settlements[0]) });
  if (args.language?.trim()) clauses.push(field('language', args.language));
  if (args.inventory?.trim()) clauses.push(field('inventory', args.inventory));
  if (args.document_type?.trim()) clauses.push(field('doctype', args.document_type));
  if (args.year_from !== undefined && args.year_to !== undefined && args.year_from > args.year_to) throw new Error(`year_from (${args.year_from}) is after year_to (${args.year_to}).`);
  if (args.year_from !== undefined || args.year_to !== undefined) clauses.push({ type: 'year', from: args.year_from ?? 1500, to: args.year_to ?? 1900 });
  return { tree: clauses.length > 1 ? { type: 'and', clauses } : (clauses[0] ?? null), notes: parsed.notes };
}

export async function buildFromArgs(args: DocumentFilterArgs): Promise<BuiltDocumentQuery> {
  const given = treeOfArgs(args);
  const { tree: linked, resolved, resolutions } = await resolveQuery(given.tree);
  for (const note of given.notes) resolutions.push({ field: 'query', input: args.query ?? '', method: note });

  // A record that is given by id: by the mentions that are linked to it, or by its names as well.
  const names = await recordNames(linked);
  const matching: RecordMatching = args.match_records ?? 'links';
  const named = linked && names.size ? withNames(linked, names) : linked;
  const chosen = matching === 'links_and_names' ? named : linked;

  // The plain words as written, or in their spelling variants as well (as the portal searches them).
  const words = expandableWords(chosen);
  let variants = new Map<string, string[]>();
  let variantsFailed: string | null = null;
  if (args.spelling_variants && words.length) {
    variants = await fetchVariants(words).catch((error: unknown) => {
      variantsFailed = error instanceof Error ? error.message : String(error);
      return new Map<string, string[]>();
    });
  }
  const spelled = (of: Node | null): Node | null => (of && variants.size ? withVariants(of, variants) : of);
  const tree = spelled(chosen);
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
  // What the link holds in place of a region: the settlements of a region as place of writing.
  let linkedRegion: Node | null = null;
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
        resolved_to: settlements.length ? settlements.join(' | ') : 'no place of writing matches',
        method: 'the settlements (places of writing) whose place record is in the region, or overlaps a place in it; a document that was sent from several settlements is found by each',
      });
      if (scope === 'place_of_writing' && settlements.length) linkedRegion = { type: 'field', field: 'settlement', clause: settlements.length > 1 ? { type: 'or', clauses: settlements.map(valueOf) } : valueOf(settlements[0]) };
    }
    if (mentions) {
      resolutions.push(mentions.resolution);
      for (const id of mentions.ids) searchedPlaces.add(id);
    }
    const inText = mentions ? anyPlaceClause(mentions.ids) : null;
    must.push(inText && written ? { bool: { should: [inText, written], minimum_should_match: 1 } } : (inText ?? written)!);
    // The settlements of a region are a search of the portal too: the link has them.
    if (!linkedRegion) notInLink.push(`region ${JSON.stringify(args.region)}${scope === 'mentions' ? '' : ` (${scope.replace(/_/g, ' ')})`}: the portal has no regions; the link searches without it`);
  }
  const toQuery = (of: Node | null): Query => {
    const all = [...(of ? [compile(of, resolved)] : []), ...must];
    return all.length > 1 ? { bool: { must: all } } : (all[0] ?? { match_all: {} });
  };
  const query = toQuery(tree);
  const markQuery = tree && marksText(tree) ? compile(tree, resolved) : query;
  // The years of the search: every year: that all of it has to be in.
  const yearNodes = (tree?.type === 'and' ? tree.clauses : tree ? [tree] : []).filter((node): node is Extract<Node, { type: 'year' }> => node.type === 'year');
  const years = yearNodes.length ? { from: Math.max(...yearNodes.map((node) => node.from)), to: Math.min(...yearNodes.map((node) => node.to)) } : null;

  // What the other ways would find, so that the user can choose: counted in one request.
  const counted = new Map<string, Node | null>([
    ...(names.size ? ([['links', spelled(linked)], ['links_and_names', spelled(named)]] as const) : []),
    ...(variants.size ? ([['as_written', chosen], ['with_variants', tree]] as const) : []),
  ]);
  const counts = await esMsearch([...counted.values()].map((of) => ({ index: 'documents' as const, body: countBody(toQuery(of)) })));
  const found = (name: string): number | null => {
    const response = counts[[...counted.keys()].indexOf(name)];
    return !response || 'error' in response ? null : countOf(response);
  };

  let recordMatching: Record<string, unknown> | null = null;
  if (names.size) {
    recordMatching = {
      used: matching,
      documents_found: { links: found('links'), links_and_names: found('links_and_names') },
      records: [...names.values()].map((record) => ({
        record: `${record.label} (${localIdOf(record.id)})`,
        field: record.field,
        names_of_the_record: record.recorded,
        spellings_linked_to_it_in_the_text: record.linkedSpellings,
        ...(record.otherLinkedSpellings.length ? { linked_spellings_not_searched: record.otherLinkedSpellings } : {}),
      })),
      what_each_finds: [RECORD_MATCHING.links, RECORD_MATCHING.links_and_names],
      names_note: 'names_of_the_record are those of the reference data. spellings_linked_to_it_in_the_text are how linked mentions of it are written in a random sample of 100 of its documents (most frequent first; those seen once are left out), where the spelling looks like one of its names: with links_and_names each of both is searched as words inside a tagged name. linked_spellings_not_searched are linked to it in that sample too, but are not taken for a name of the record: a wrong link (another place or person), a word derived from the name, a part of a name that many share (a first name), or a spelling that is too far from the names of the record. They are found by the links, not searched by name; to search one, write it yourself (person:"…").',
      ask_the_user: RECORD_MATCHING.ask,
    };
  }

  let spellingVariants: Record<string, unknown> | null = null;
  if (words.length) {
    spellingVariants = !args.spelling_variants
      ? { used: false, note: `The plain words (${words.join(', ')}) were searched as written. With spelling_variants=true each is also searched in its spelling variants, as the search page of the portal does. How many more documents that finds is not known here: the variants are not asked for (the words would go to kweepeer) unless the option is on; a call with spelling_variants=true gives both numbers. Tell the user which of the two this search is; it is their choice.` }
      : {
          used: variants.size > 0,
          source: VARIANTS_SOURCE,
          ...(variantsFailed ? { failed: `The variants could not be asked for (${variantsFailed}): the words were searched as written.` } : {}),
          variants: Object.fromEntries(words.map((word) => [word, variants.get(word.toLowerCase()) ?? []])),
          ...(variants.size ? { documents_found: { as_written: found('as_written'), with_variants: found('with_variants') } } : {}),
          note: 'Each word was searched as written or as any of its variants. The variants are suggestions from a lexicon and from word embeddings, not checked for this query: some are inflections or other words (zadelmaker for zadel). Look at the spellings in the snippets (count_mentions lists them with their numbers); to search a selection, write the words yourself with OR and leave spelling_variants out. Tell the user that variants were searched, and how many documents they add.',
        };
  }

  // What the reference data says about the records and concepts of the search: context, and where to read more.
  const refs: Array<{ kind: EntityKind; id: string }> = [];
  for (const { node } of leaves(linked)) {
    const id = node.type === 'entity' ? parseId(node.id) : null;
    if (id) refs.push({ kind: id.kind, id: id.id });
  }
  for (const { ids } of resolved.concepts.values()) for (const id of ids.slice(0, 3)) refs.push({ kind: 'thesaurus', id });
  const distinct = [...new Map(refs.map((ref) => [`${ref.kind}:${ref.id}`, ref])).values()];
  const described: RecordContext[] = distinct.length ? await describeRecords(distinct.slice(0, MAX_DESCRIBED)).catch(() => []) : [];
  const referenceData = described.length
    ? {
        records: described,
        ...(distinct.length > described.length ? { not_described: `${distinct.length - described.length} more records or concepts of this search; get_record describes any of them.` } : {}),
        use: `What the Globalise reference data records about the persons, places, ships, organisations, polities and concepts of this search. Use it to give context (what a concept means, who or what a record is), and link the user to object_card_url: the page with the definition, names, dates and sources. get_record gives the whole record. ${RECORD_PAGES}`,
      }
    : null;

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
  // The portal adds the variants itself: the link holds the words as they were written.
  const inLink = [chosen, linkedRegion].filter((part): part is Node => part !== null);
  const portal = portalSearch({ tree: inLink.length > 1 ? { type: 'and', clauses: inLink } : (inLink[0] ?? null), notInLink, withVariants: variants.size > 0 });
  return { query, tree, marksText: marksText(tree) || (hasRegion(args.region) && (args.region_applies_to ?? 'mentions') !== 'place_of_writing'), searchesTranslation: translation, resolutions, caveats, placeExplanation, searchedPlaces, recordMatching, spellingVariants, referenceData, markQuery, years, portal, hasRegion: region && !linkedRegion };
}
