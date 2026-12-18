// End-to-end check against the live Globalise services: connects an MCP client to the server
// in-process, calls every tool and checks parts of the answers. Then:
//   - one record, one number: a record or concept by its id has the same number of documents in
//     search_documents, get_record, search_reference_data and browse_concepts;
//   - the links: one of every kind of link to the portal that the answers have is opened, and for
//     the page of a record the record behind it is asked for (the portal answers 200 for any id);
//   - the size of the answers, with the largest.
// Run with: pnpm smoke. SMOKE_LINKS=<file> writes every link it opened to that file, one per line.
import { writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { config } from '../src/config.ts';
import { createServer } from '../src/server.ts';

const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await createServer().connect(serverTransport);
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(clientTransport);

const toolNames = (await client.listTools()).tools.map((t) => t.name);
console.log('tools:', toolNames.join(', '));

type Check = (result: any) => string | null;

// Every link to the portal in the answers, by its kind.
const PORTAL = `${config.portalBase}/`;
const RECORD_KINDS = ['place', 'person', 'ship', 'group', 'polity', 'thesaurus', 'conversion'];
const linksByKind = new Map<string, Set<string>>();
function kindOfLink(link: string): string {
  const url = new URL(link);
  if (url.pathname === '/search') return `search: ${url.searchParams.get('tab') ?? 'documents'}`;
  const record = /^\/hdl:20\.500\.14722\/([a-z]+):([^/]+)(?:\/([0-9A-Za-z]+)(-[0-9A-Za-z]+)?)?$/.exec(decodeURIComponent(url.pathname));
  if (!record) return `other: ${url.pathname}`;
  if (record[1] !== 'inventory') return `record: ${record[1]}`;
  if (!record[3]) return 'viewer: inventory';
  const what = record[4] ? 'document' : 'scan';
  return `viewer: ${what}${url.searchParams.has('annotation') ? ' with an annotation' : url.searchParams.has('view') ? ' with its translation' : url.searchParams.has('snippet') ? ' at a hit' : ''}`;
}
function collectLinks(value: unknown): void {
  if (typeof value === 'string') {
    for (const [link] of value.matchAll(/https:\/\/globalise\.nl\/[^\s"'<>\\)\]]*/g)) {
      // An address with <kind>:<id> in a note is a pattern, not a link.
      if (!link.startsWith(PORTAL) || /[/:]$/.test(link)) continue;
      const kind = kindOfLink(link);
      linksByKind.set(kind, (linksByKind.get(kind) ?? new Set()).add(link));
    }
  } else if (Array.isArray(value)) value.forEach(collectLinks);
  else if (value && typeof value === 'object') Object.values(value).forEach(collectLinks);
}
// The kinds that the calls below must give at least one link of.
const EXPECTED_KINDS = [
  'search: documents', 'search: persons', 'search: places', 'search: ships', 'search: concepts',
  'viewer: inventory', 'viewer: scan', 'viewer: scan with an annotation', 'viewer: scan with its translation', 'viewer: document', 'viewer: document at a hit',
  ...RECORD_KINDS.map((kind) => `record: ${kind}`),
];

// Checks of the search link that every search tool returns (search_on_globalise_nl).
function portalLink(link: any, expect: { pills?: string[]; tab?: string; text?: string; notInLink?: RegExp } = {}): string | null {
  if (!link || typeof link.url !== 'string') return 'no search_on_globalise_nl';
  const url = new URL(link.url);
  if (url.origin !== 'https://globalise.nl' || url.pathname !== '/search') return `not a search url: ${link.url}`;
  if ((url.searchParams.get('q') ?? '') !== link.query) return `q of the url (${url.searchParams.get('q')}) is not the query (${link.query})`;
  if (!link.markdown?.startsWith('[🔎 ') || !link.markdown.endsWith(`](${link.url})`)) return `markdown is not a link to the url: ${link.markdown}`;
  for (const pill of expect.pills ?? []) if (!link.query.includes(pill)) return `query has no ${pill}: ${link.query}`;
  if (expect.tab && url.searchParams.get('tab') !== expect.tab) return `tab is ${url.searchParams.get('tab')}, not ${expect.tab}`;
  if (expect.text && !link.query.includes(expect.text)) return `query has no ${expect.text}: ${link.query}`;
  if (expect.notInLink && !(link.not_in_link ?? []).some((n: string) => expect.notInLink!.test(n))) return `not_in_link does not mention ${expect.notInLink}`;
  return null;
}
const documentsLink = (expect?: Parameters<typeof portalLink>[1]): Check => (r) => portalLink(r.search_on_globalise_nl, expect);

function translation(t: any): string | null {
  if (!t) return 'no translation';
  if (t.available !== true) return `translation not available: ${JSON.stringify(t)}`;
  if (!t.made_by || !/machine translation/i.test(t.note ?? '')) return 'translation without made_by or warning';
  if (!String(t.viewer_url ?? '').endsWith('?view=translation')) return `translation viewer_url: ${t.viewer_url}`;
  return null;
}

/** A call that must be refused, with a message that says what to do. */
const refused = (message: RegExp): Check => Object.assign((() => null) as Check, { refused: message });
const has = (...paths: string[]): Check => (r) => {
  for (const path of paths) {
    const value = path.split('.').reduce((at: any, key) => at?.[key], r);
    if (value === undefined || value === null || (Array.isArray(value) && !value.length)) return `no ${path}`;
  }
  return null;
};

const calls: Array<[string, Record<string, unknown>, Check?]> = [
  ['globalise_about', { topic: 'data_model' }, (r) => (/PORTAL LINKS/.test(r.text) && /nerClass|per_name/.test(r.text) ? null : 'no data model')],
  ['globalise_about', { topic: 'query_syntax' }, (r) => (/event:Arriving/.test(r.text) && /Being at a place/.test(r.text) && !/annotation:|role:/.test(r.text) ? null : 'the query syntax is not that of the server')],
  ['search_reference_data', { query: 'Amsterdam', kinds: ['places'], limit: 3 }, (r) => (r.results?.places?.[0]?.id === 'GLOB2_937' && r.results.places[0].documents_with_a_linked_mention > 0 ? null : `Amsterdam is not the first place: ${JSON.stringify(r.results?.places?.[0])?.slice(0, 200)}`)],
  ['search_reference_data', { query: 'koopman', kinds: ['concepts', 'persons'], limit: 3 }, has('results.concepts', 'results.persons', 'search_on_globalise_nl.concepts.url')],
  // What can't be searched is refused with what to write; an id that does not exist is no record.
  ['search_documents', { query: 'near(paard, zadel, 5)' }, refused(/\(paard zadel\)~5/)],
  ['search_documents', { query: 'type:place' }, refused(/place:\*/)],
  ['search_documents', { query: '(paard zadel' }, refused(/bracket is not closed/)],
  ['search_documents', { query: 'event:Payment' }, refused(/not an event class/)],
  ['search_documents', { query: 'person:Person_999999999' }, refused(/no record with the id Person_999999999.*search_reference_data/)],
  ['search_documents', { entities: ['Batavia'] }, refused(/Not a place, person, ship.*search_reference_data/)],
  ['search_documents', { query: 'place:Person_26454' }, refused(/is the id of a person.*person:Person_26454/)],
  ['analyze_persons', { year_from: 1750, year_to: 1700 }, refused(/is after year_to/)],
  // A pill has the label of its record, whatever it says; a place outside the reference data is said to find nothing.
  ['search_documents', { query: '@{place|place%3AGLOB2_894|Wrong label}', page_size: 1, places_per_document: 0, snippets_per_document: 0, sort: 'date_desc', snippet_format: 'plain', show_es_query: true }, (r) =>
    (/Jakarta \(GLOB2_894\)/.test(r.query_interpretation?.[0]?.resolved_to ?? '') && r.es_query?.query && r.results?.[0]?.date >= '1790' ? null : `the pill is not looked up, or not the latest first: ${JSON.stringify(r.query_interpretation?.[0])} ${r.results?.[0]?.date}`)],
  ['search_documents', { query: 'slaven', settlement: 'Batavia, Surat', page_size: 2, snippets_per_document: 1, snippet_format: 'plain', geojson: true }, (r) =>
    (r.matching_documents > 0 && r.results[0].settlement === 'Batavia, Surat' && r.geojson?.features?.length && !/\]\{/.test(r.results[0].snippets.join('')) ? null : `no documents from both settlements, or no geojson: ${r.matching_documents}`)],
  ['get_record', { id: 'Person_999999999' }, refused(/no record, scan or inventory with this id/)],
  ['get_record', { id: 'place:../../x' }, refused(/Unrecognised Globalise id/)],
  ['get_document', { document_id: 'NL-HaNA_1.04.02_1968_9990-9999' }, refused(/not in the documents index/)],
  ['get_scan', { scan_id: 'NL-HaNA_1.04.02_1968_9999' }, refused(/no record, scan or inventory with this id/)],
  ['count_mentions', { year_from: 1700, year_to: 1701 }, refused(/Nothing in this search occurs in the text/)],
  ['explore_places', { place: 'Atlantis' }, refused(/No place named/)],
  // A note for what is read in another way than it is written.
  ['search_documents', { query: 'paard or ezel -zadel', page_size: 1, places_per_document: 0, snippets_per_document: 0 }, (r) =>
    ((r.query_interpretation ?? []).some((q: any) => /“or” is searched as a word/.test(q.method)) && (r.query_interpretation ?? []).some((q: any) => /The - before “zadel” is ignored/.test(q.method)) ? null : `no note for or and -: ${JSON.stringify(r.query_interpretation)}`)],
  // A document that is found by its metadata has no snippet of a match.
  ['search_documents', { settlement: 'Jambi', year_from: 1680, year_to: 1700, page_size: 1, places_per_document: 0 }, (r) =>
    (r.results?.[0]?.document_start && !r.results[0].snippets.length && r.document_start_note ? null : `no document_start: ${JSON.stringify(r.results?.[0])?.slice(0, 200)}`)],
  ['search_documents', { query: '(place:GLOB2_937 timmerman)~10', page_size: 2, snippets_per_document: 2 }, documentsLink({ pills: ['@{place|place%3AGLOB2_937|'], text: 'timmerman)~10' })],
  // A typed label stays as it is typed; an id is the record itself, as a pill of the portal.
  ['search_documents', { query: '(amsterdam apeldoorn)~5 profession:scheepstimmerman', page_size: 1 }, (r) =>
    r.search_on_globalise_nl?.url === 'https://globalise.nl/search?q=%28amsterdam+apeldoorn%29%7E5+profession%3Ascheepstimmerman'
      ? portalLink(r.search_on_globalise_nl)
      : `url differs from the portal's own: ${r.search_on_globalise_nl?.url}`],
  ['search_documents', { query: 'profession:a9c41960-a8b5-4e96-95bb-68f8f22e35ef', page_size: 1 }, documentsLink({ pills: ['@{profession|thesaurus%3Aa9c41960-a8b5-4e96-95bb-68f8f22e35ef|ship%20carpenter}'] })],
  ['search_documents', { query: 'peper', settlement: 'Malabar', year_from: 1700, year_to: 1710, page_size: 2, sort: 'date_asc' }, documentsLink({ text: 'peper settlement:Malabar year:1700-1710' })],
  ['search_documents', { entities: ['gzm_ship0511'], page_size: 2 }, documentsLink({ pills: ['@{ship|ship%3Agzm_ship0511|'] })],
  // The documents index of 10 December 2026: mentions linked to persons, classes, the event ontology, NOT IN.
  ['search_documents', { query: 'person:Person_26454', page_size: 2, snippets_per_document: 2 }, (r) =>
    documentsLink({ pills: ['@{person|person%3APerson_26454|Hendrick%20Swaardecroon}'] })(r) ??
    (r.results?.some((d: any) => d.snippets?.some((t: string) => /«\[[^\]]+\]\{per_name person:Person_26454\}»/.test(t))) ? null : `no marked mention of the person: ${JSON.stringify(r.results?.[0]?.snippets)}`)],
  ['search_documents', { query: '(person:Person_26454 event:Arriving)~10 commodity:nagelen', page_size: 1 }, documentsLink({ text: 'event:Arriving)~10 commodity:nagelen' })],
  ['search_documents', { query: 'batavia NOT IN place origin:javaan', page_size: 1, snippets_per_document: 1 }, (r) => (r.matching_documents === 0 ? 'nothing found' : documentsLink({ text: 'batavia NOT IN place:* origin:javaan' })(r))],
  ['count_mentions', { query: 'person:"Hendrick Swaardecroon"', year_from: 1700, year_to: 1702 }, (r) =>
    (r.spellings_found?.some((s: any) => /hendri[c]?k swaardecroon/.test(s.spelling)) ? null : `a name of two words is not one mention: ${JSON.stringify(r.spellings_found?.slice(0, 3))}`)],
  // A record by the links of Globalise, or by its names as well: both are reported, the user chooses.
  ['search_documents', { entities: ['ORG_1'], year_from: 1700, year_to: 1701, page_size: 1, places_per_document: 0 }, (r) =>
    (r.record_matching?.used === 'links' && r.record_matching.documents_found.links_and_names > r.record_matching.documents_found.links && /ask/i.test(r.record_matching.ask_the_user ?? '')
      ? documentsLink({ pills: ['@{organisation|group%3AORG_1|'] })(r)
      : `no choice between links and names: ${JSON.stringify(r.record_matching)?.slice(0, 300)}`)],
  ['count_mentions', { entities: ['ORG_1'], match_records: 'links_and_names', year_from: 1700, year_to: 1700, max_exact_documents: 50, sample_size: 50 }, (r) =>
    (r.record_matching?.used === 'links_and_names' && r.matching_documents === r.record_matching.documents_found.links_and_names
      ? documentsLink({ text: 'organisation:(@{organisation|group%3AORG_1|' })(r)
      : `the search is not the one with names: ${r.matching_documents} ${JSON.stringify(r.record_matching?.documents_found)}`)],
  // Plain words as written, or with their spelling variants as the portal searches them.
  ['search_documents', { query: '(paard zadel)~5', spelling_variants: true, page_size: 1, places_per_document: 0 }, (r) =>
    (r.spelling_variants?.used === true && r.spelling_variants.variants?.paard?.includes('paerd') && r.spelling_variants.documents_found.with_variants > r.spelling_variants.documents_found.as_written
      ? (r.search_on_globalise_nl?.query === '(paard zadel)~5' ? null : `the link is not the words as written: ${r.search_on_globalise_nl?.query}`)
      : `no spelling variants: ${JSON.stringify(r.spelling_variants)?.slice(0, 300)}`)],
  // The reference data as context: the definition of a concept and the page where a user reads it.
  ['search_documents', { query: 'profession:koopman person:Person_26454', page_size: 1, places_per_document: 0 }, (r) => {
    const records = r.reference_data?.records ?? [];
    const concept = records.find((x: any) => x.kind === 'concept');
    const person = records.find((x: any) => x.kind === 'person');
    if (!concept?.definition || !/^https:\/\/globalise\.nl\/hdl:20\.500\.14722\/thesaurus:/.test(concept.object_card_url ?? '')) return `no definition or page of the concept: ${JSON.stringify(concept)?.slice(0, 300)}`;
    if (!person?.years || !person.object_card_url) return `no context of the person: ${JSON.stringify(person)?.slice(0, 300)}`;
    return r.spelling_variants === undefined ? null : 'spelling_variants for a query without plain words';
  }],
  ['search_reference_data', { query: 'koopman', kinds: ['concepts'], limit: 2, count_mentions: false }, (r) => (r.results?.concepts?.some((c: any) => c.definition && c.object_card_url) ? null : 'no definition of a concept')],
  ['get_record', { id: 'Person_26454' }, (r) => (r.corpus_usage?.documents_with_a_linked_mention > 0 ? null : `no linked mentions: ${JSON.stringify(r.corpus_usage)}`)],
  // The translation, languages, joined settlements, document types, narrower occupations.
  ['search_documents', { query: 'translation:((pepper cloves)~5) place:GLOB2_894', page_size: 3, snippets_per_document: 2 }, (r) =>
    documentsLink({ text: 'translation:((pepper cloves)~5)' })(r) ??
    (!r.results?.some((d: any) => d.translation_snippets?.some((t: any) => /«/.test(t.text))) ? 'no marked translation snippet' : null) ??
    (!r.results?.some((d: any) => d.translation_snippets?.some((t: any) => String(t.viewer_url ?? '').endsWith('?view=translation'))) ? 'no translation snippet placed on its scan' : null)],
  ['search_documents', { query: 'doctype:letter settlement:Ternate slav*', page_size: 2 }, (r) =>
    (typeof r.matching_documents === 'number' && r.matching_documents > 0) || String(r.matching_documents).endsWith('+') ? (r.results?.[0]?.document_types?.length ? null : 'no document_types') : `no letters from Ternate: ${r.matching_documents}`],
  ['search_documents', { query: 'compagnie', language: 'French', settlement: 'Jambi', page_size: 1, count_mentions: false }, documentsLink({ text: 'language:French' })],
  ['search_documents', { query: 'profession:"military occupations" batavia', page_size: 1, snippets_per_document: 1 }, (r) =>
    (r.query_interpretation ?? []).some((q: any) => /with the \d+ concept\(s\) below/.test(q.method ?? '')) ? null : 'profession not expanded to narrower concepts'],
  ['count_mentions', { entities: ['GLOB_479'], year_from: 1700, year_to: 1705, top_documents: 2 }, (r) =>
    (r.mentions?.total > 0 || r.mentions?.estimate > 0) && r.by_query_term?.[0]?.term === 'place:GLOB_479' && r.by_query_term[0].label && /one thing/.test(r.what_counts) ? null : `no mentions of the Cape: ${JSON.stringify(r.mentions)} ${JSON.stringify(r.by_query_term?.[0])}`],
  // A region as place of writing is the settlements in it, and the link has them.
  ['search_documents', { query: 'peper', region: { near: 'GLOB2_894', radius_km: 50 }, region_applies_to: 'place_of_writing', page_size: 1, places_per_document: 0, snippets_per_document: 0 }, (r) =>
    (r.search_on_globalise_nl?.query === 'peper settlement:Batavia' && !r.search_on_globalise_nl.not_in_link ? portalLink(r.search_on_globalise_nl) : `the link is not the settlements of the region: ${r.search_on_globalise_nl?.query}`)],
  ['analyze_distribution', { query: 'slaven', dimensions: ['settlement', 'language'], top: 5 }, (r) =>
    (r.distributions?.language?.[0]?.label === 'Dutch' ? null : `first language is not Dutch: ${JSON.stringify(r.distributions?.language?.[0])}`)],
  ['map_documents', { query: 'peper', points: 'places_of_writing' }, (r) => (r.places?.length > 5 && r.places[0].settlement ? null : 'no places of writing on the map')],
  ['corpus_statistics', { annotation_classes: true }, (r) =>
    (r.documents_per_class?.some((c: any) => c.class === 'per_name') && r.documents_per_event_class?.some((e: any) => e.event === 'Arriving') && r.documents?.with_linked_person?.documents > 0
      ? null
      : `no classes, events or linked persons: ${JSON.stringify(r.documents)?.slice(0, 200)}`)],
  ['analyze_distribution', { query: 'event:aanval', dimensions: ['decade', 'settlement', 'document_type'], top: 5 }, documentsLink({ text: 'event:aanval' })],
  ['count_mentions', { query: 'peper OR peeper', year_from: 1700, year_to: 1710 }, documentsLink({ text: '(peper OR peeper) year:1700-1710' })],
  ['explore_places', { place: 'GLOB2_1010', nearby_km: 20, limit: 5 }, has('place.object_card_url', 'relations.part_of', 'relations.overlaps', 'how_to_search.including_contained_places', 'place_data_explanation')],
  ['map_documents', { query: 'slaven', region: { near: 'GLOB2_894', radius_km: 60 }, max_places: 20 }, documentsLink({ text: 'slaven', notInLink: /region/ })],
  ['explore_places', { region: { near: 'GLOB2_894', radius_km: 30 }, include_unlinked: true, sort: 'distance', limit: 5 }, (r) => (r.region?.places?.length === 5 && r.region.places_in_region > r.region.places_linked_in_text ? null : 'no unlinked places around Batavia')],
  ['explore_places', { region: { within: 'Kerala' }, limit: 5 }, (r) => (r.region?.places_linked_in_text > 0 && r.region.documents_mentioning_any > 0 && r.region.places?.length === 5 ? null : `no places in Kerala: ${JSON.stringify(r.region)?.slice(0, 200)}`)],
  ['search_documents', { query: 'peper', region: { near: 'GLOB2_894', radius_km: 50 }, year_from: 1700, year_to: 1710, page_size: 2 }, (r) =>
    documentsLink({ text: 'peper year:1700-1710', notInLink: /region/ })(r) ?? (r.place_search_explanation?.taken_into_account?.length && r.results?.[0]?.places?.some((p: any) => p.searched) ? null : 'no explanation of the region, or no place of it in the first document')],
  ['search_documents', { query: '(within:"Kerala" peper)~10', page_size: 2 }, (r) => (r.search_on_globalise_nl?.query === 'peper' ? portalLink(r.search_on_globalise_nl, { notInLink: /within:Kerala/ }) : `query is not peper: ${r.search_on_globalise_nl?.query}`)],
  ['analyze_distribution', { query: 'peper', region: { bbox: { south: -9, west: 105, north: -5, east: 115 } }, dimensions: ['place'], top: 5 }, (r) =>
    (r.distributions?.place?.length === 5 && r.distributions.place[0].corpus_count >= r.distributions.place[0].count ? null : `no places in the box: ${JSON.stringify(r.distributions?.place?.[0])}`)],
  // The corpus to compare with is that of the years of the search: a decade at the edge is not compared with all of it.
  ['analyze_distribution', { query: 'slaven', dimensions: ['year', 'decade', 'archive_series'], year_from: 1700, year_to: 1705, top: 3, archive_depth: 5 }, (r) => {
    const decade = r.distributions?.decade?.find((d: any) => d.key === '1700');
    const years = (r.distributions?.year ?? []).filter((y: any) => y.key >= '1700' && y.key <= '1705');
    const sum = years.reduce((total: number, y: any) => total + y.corpus_count, 0);
    return decade && decade.corpus_count === sum && r.corpus_is && r.distributions.archive_series?.length ? null : `the decade is compared with ${decade?.corpus_count} documents, its years with ${sum}`;
  }],
  ['get_record', { id: 'GLOB2_937' }, has('object_card_url', 'place_context.coordinates', 'corpus_usage.documents_with_a_linked_mention')],
  ['get_record', { id: 'Person_100901' }, has('object_card_url', 'names', 'index_view')],
  ['get_record', { id: 'e0c5801f-60f4-4a54-bd3b-9f40a8f78e3e' }, has('object_card_url', 'concept.prefLabels', 'corpus_usage.what_is_counted')],
  ['get_record', { id: 'gzm_ship0511' }, has('object_card_url', 'index_view')],
  ['get_record', { id: 'gzm_ship0511', property: 'moved_by', limit: 2 }, has('items', 'total_items')],
  // The Company is linked in most documents: its record does not say to search it by name, as that of a polity does.
  ['get_record', { id: 'ORG_1' }, (r) =>
    has('object_card_url', 'corpus_usage.documents_with_a_linked_mention')(r) ??
    (r.corpus_usage.documents_with_a_linked_mention > 100_000 && /not every mention of an organisation is linked/.test(r.corpus_usage.what_is_counted) ? null : `the Company is not linked as it was: ${JSON.stringify(r.corpus_usage)}`)],
  ['get_record', { id: 'Polity_96' }, (r) => has('object_card_url')(r) ?? (/polit/.test(r.corpus_usage?.what_is_counted ?? '') ? null : `nothing on how little polities are linked: ${JSON.stringify(r.corpus_usage)}`)],
  ['get_record', { id: 'inventory:1968' }, has('viewer_url', 'documents', 'scans', 'archive', 'documents_total')],
  ['get_record', { id: 'NL-HaNA_1.04.02_1968_0347-0350' }, has('viewer_url', 'json_ld')],
  ['get_document', { document_id: 'NL-HaNA_1.04.02_1968_0347-0350', max_chars: 600, locate_quote: 'Specificatie van alle soodanige dranken' }, (r) =>
    (r.located_quote?.in_document_text?.found && r.located_quote.matches?.[0]?.scan_id === 'NL-HaNA_1.04.02_1968_0347' && r.tagged_entities?.totals?.places >= r.tagged_entities.places.length && r.text?.content
      ? null
      : `the quote is not found on its scan, or no totals: ${JSON.stringify(r.located_quote)?.slice(0, 300)}`)],
  ['get_document', { document_id: 'NL-HaNA_1.04.02_1968_0347-0350', text_format: 'inline', offset: 200, max_chars: 500 }, (r) => (r.text?.format === 'inline' && r.text.offset === 200 && /\]\{/.test(r.text.content) ? null : 'no inline tags')],
  ['get_scan', { scan_id: 'NL-HaNA_1.04.02_1968_0347', quote: 'Specificatie van alle soodanige dranken', image: 'quote' }, (r) =>
    (r.quote_location?.found && r.quote_location.matched_words === 5 && r.image?.quote_crop && r.annotations?.length && r.annotations.some((a: any) => a.viewer_url) && r.navigation?.next_scan === 'NL-HaNA_1.04.02_1968_0348'
      ? null
      : `the quote is not on the page, or no annotations: ${JSON.stringify(r.quote_location)}`)],
  ['get_scan', { scan_id: 'NL-HaNA_1.04.02_1968_0347', text: 'both', image: 'page', image_width: 300, translation: false }, has('text_normalized', 'text_diplomatic', 'viewer_url', 'document.document_id', 'document.title')],
  // A passage that is narrower than the image asked for, with a word broken off at the end of a line.
  ['get_scan', { scan_id: 'NL-HaNA_1.04.02_1593_0332', quote: "Zwaarde Croon Commandeur over 'T koninkrijck Jaffanapatnam", image: 'quote', annotations: false, text: 'none', translation: false }, (r) =>
    (r.quote_location?.found && r.quote_location.matched_words === 7 && /,\d+\/\d+,\/0\/default\.jpg$/.test(r.image?.quote_crop ?? '') ? null : `the passage is not found whole: ${JSON.stringify(r.quote_location)}`)],
  ['get_scan', { scan_id: 'NL-HaNA_1.04.02_2462_1575', text: 'none', annotations: false }, (r) => translation(r.translation)],
  ['get_document', { document_id: 'NL-HaNA_1.04.02_2462_1574-1604', text_format: 'none', translation: 'pages', max_chars: 1500, translation_from_scan: 3 }, (r) =>
    translation(r.translation) ??
    (r.translation.pages?.[0]?.position_in_document !== 3 ? `first translated page is not scan 3: ${JSON.stringify(r.translation.pages?.[0])}` : null) ??
    (r.translation.has_more !== true ? 'no has_more for a long document' : null)],
  ['browse_concepts', { concept: 'steward', limit: 5 }, has('concept.object_card_url', 'concept.definition', 'concept.paths_from_top_concept', 'concept.usage.documents.documents_with_a_linked_mention', 'narrower')],
  ['browse_concepts', {}, (r) => (r.vocabularies?.length > 5 && r.vocabularies[0].concepts > 0 ? null : 'no vocabularies')],
  ['browse_concepts', { concept: 'commodities', offset: 2, limit: 3 }, (r) => (r.narrower?.length === 3 && r.offset === 2 && r.narrower_total > 3 ? null : `no page of narrower concepts: ${r.narrower?.length} of ${r.narrower_total}`)],
  ['analyze_persons', { group_by: 'occupation', under: 'steward', cross_with: 'decade', top: 5 }, (r) => portalLink(r.search_on_globalise_nl, { tab: 'persons', pills: ['@{profession|thesaurus%3A'] })],
  ['analyze_persons', { group_by: 'place', under: 'Maluku', year_from: 1700, year_to: 1750, top: 5 }, (r) => (r.persons_matching > 0 && r.groups?.length && r.sample_persons?.[0]?.object_card_url ? null : `no persons in Maluku: ${r.persons_matching}`)],
  ['analyze_persons', { group_by: 'status', occupation: ['soldaat'], name: 'Jan*', cross_with: 'decade', cross_top: 2, sample: 1, top: 3 }, has('groups', 'query_interpretation', 'search_on_globalise_nl.url', 'sample_persons')],
  // A relation has no field on the portal: the link has it as a concept.
  ['analyze_persons', { group_by: 'relation', under: 'relationship', cross_with: 'occupation', cross_under: 'Militaire beroepen', top: 3, sample: 0 }, (r) => portalLink(r.search_on_globalise_nl, { tab: 'persons', pills: ['@{concept|thesaurus%3A'] })],
  ['analyze_persons', { group_by: 'decade', place: ['GLOB2_894'], status: ['Contractant'], top: 3, sample: 0 }, (r) => (r.persons_matching >= 0 && r.query_interpretation?.length === 2 ? null : 'no place or status resolved')],
  ['search_reference_data', { query: 'Hila', kinds: ['places'], limit: 3 }, has('results.places', 'place_data_explanation')],
  ['search_reference_data', { query: 'Mataram', kinds: ['polities', 'organisations', 'conversions'], limit: 2 }, has('results.polities')],
  ['search_reference_data', { kinds: ['persons'], occupation: 'soldaat', status: 'Contractant', classification: 'soldaat', year_from: 1700, year_to: 1701, limit: 2, count_mentions: false }, has('results.persons', 'query_interpretation')],
  ['search_reference_data', { kinds: ['ships'], place: 'Batavia', year_from: 1700, year_to: 1710, limit: 3, count_mentions: false }, (r) =>
    portalLink(r.search_on_globalise_nl?.ships, { tab: 'ships', pills: ['@{place|place%3AGLOB2_894|'], text: 'year:1700-1710' })],
  ['search_reference_data', { query: 'Pieter Both', kinds: ['persons'], limit: 2 }, (r) => portalLink(r.search_on_globalise_nl?.persons, { tab: 'persons', text: 'Pieter Both' })],
  ['get_record', { id: 'CU_Uijt_1065' }, has('object_card_url', 'index_view')],
  ['map_documents', { query: 'slaven', year_from: 1700, year_to: 1710, max_places: 10 }, (r) => (r.places?.length === 10 && r.places[0].lat !== undefined && r.matching_documents >= r.documents_mentioning_a_mapped_place ? null : 'no places on the map')],
  // By default the 100 places with most documents, and a word that a denser map can be asked for.
  ['map_documents', { query: 'slaven', year_from: 1700, year_to: 1710 }, (r) =>
    (r.places?.length === 100 && r.places_with_coordinates > 100 && /ask for a denser map/.test(r.more_places ?? '') ? null : `not 100 places with a note: ${r.places?.length} ${r.more_places}`)],
  ['corpus_statistics', {}, (r) => (r.corpus?.documents > 300_000 && r.reference_records?.persons > 0 && r.documents?.with_linked_place?.percent_of_documents > 90 && r.not_available_yet?.length ? null : `no figures: ${JSON.stringify(r.corpus)}`)],
  ['corpus_statistics', { estimate_mentions: true, sample_size: 50 }, has('mentions.linked_places.mentions_estimate', 'mentions.method')],
];

let failures = 0;
const sizes: Array<{ call: string; chars: number }> = [];
for (const [name, args, check] of calls) {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string; data?: string }>;
  const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const images = content.filter((c) => c.type === 'image').length;
  const mustBeRefused = (check as { refused?: RegExp } | undefined)?.refused;
  let problem: string | null = null;
  if (mustBeRefused) problem = !result.isError ? 'not refused' : mustBeRefused.test(text) ? null : `refused, but not with ${mustBeRefused}: ${text}`;
  else if (!result.isError) {
    const first = content.find((c) => c.type === 'text')?.text ?? '{}';
    try {
      // The documentation is text; every other answer is JSON.
      const answer = name === 'globalise_about' ? { text: first } : JSON.parse(first);
      collectLinks(answer);
      if (check) problem = check(answer);
    } catch (error) {
      problem = `check failed: ${error instanceof Error ? error.message : error}`;
    }
  }
  if ((result.isError && !mustBeRefused) || problem) failures += 1;
  sizes.push({ call: `${name} ${JSON.stringify(args)}`, chars: text.length });
  console.log(`\n=== ${name} ${JSON.stringify(args)} — ${Date.now() - started} ms — ${text.length} chars${result.isError ? (mustBeRefused ? ' — refused' : ' — ERROR') : ''}${problem ? ` — CHECK FAILED: ${problem}` : check ? ' — checked' : ''}${images ? ` — ${images} image(s)` : ''}`);
  console.log(text.slice(0, Number(process.env.SMOKE_CHARS ?? 1500)));
}

// One record, one number: what a search for an id finds is what the other tools say of the record.
const answerOf = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text?: string }>).find((c) => c.type === 'text')?.text ?? '{}';
  if (result.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
};
// A record is counted the same by its links and with its names, where every mention is linked.
console.log('\n=== one mention, one count');
try {
  const count = async (match_records: string) => (await answerOf('count_mentions', { entities: ['Person_26454'], inventory: '1422', match_records, top_documents: 1 })).top_documents?.[0];
  const [byLinks, withNames] = [await count('links'), await count('links_and_names')];
  const same = byLinks?.mentions > 0 && byLinks.document_id === withNames?.document_id && byLinks.mentions === withNames.mentions;
  if (!same) failures += 1;
  console.log(`${same ? 'the same' : 'DIFFERENT'}: ${JSON.stringify({ links: byLinks?.mentions, links_and_names: withNames?.mentions, document: byLinks?.document_id })}`);
} catch (error) {
  failures += 1;
  console.log(`FAILED: ${error instanceof Error ? error.message : error}`);
}

console.log('\n=== one record, one number');
for (const [id, kind, name] of [['Person_26454', 'persons', 'Swaardecroon'], ['GLOB2_894', 'places', 'Batavia'], ['ORG_1', 'organisations', 'Compagnie'], ['45598da5-1a81-436e-939c-80f064ea0043', 'concepts', 'merchant']] as const) {
  try {
    const numbers: Record<string, unknown> = {
      search_documents: (await answerOf('search_documents', { entities: [id], exact_total: true, page_size: 1, places_per_document: 0, snippets_per_document: 0, count_mentions: false })).matching_documents,
      get_record: (await answerOf('get_record', { id })).corpus_usage?.documents_with_a_linked_mention,
      search_reference_data: (await answerOf('search_reference_data', { query: name, kinds: [kind], limit: 25 })).results?.[kind]?.find((item: any) => item.id === id)?.documents_with_a_linked_mention,
      ...(kind === 'concepts' ? { browse_concepts: (await answerOf('browse_concepts', { concept: id, limit: 1 })).concept?.usage?.documents?.documents_with_a_linked_mention } : {}),
    };
    const same = new Set(Object.values(numbers)).size === 1 && typeof numbers.search_documents === 'number' && numbers.search_documents > 0;
    if (!same) failures += 1;
    console.log(`${same ? 'the same' : 'DIFFERENT'}: ${id} ${JSON.stringify(numbers)}`);
  } catch (error) {
    failures += 1;
    console.log(`FAILED: ${id}: ${error instanceof Error ? error.message : error}`);
  }
}

await client.close();

const checked = calls.filter((c) => c[2]).length;
console.log(`\n${calls.length - failures}/${calls.length} calls succeeded (${checked} with checks${checked < calls.length ? `, ${calls.length - checked} WITHOUT` : ''})`);
const called = new Set(calls.map(([name]) => name));
const notCalled = toolNames.filter((name) => !called.has(name));
if (notCalled.length) {
  failures += 1;
  console.log(`Tools without a call: ${notCalled.join(', ')}`);
}

// The size of the answers: what a model has to read.
sizes.sort((a, b) => b.chars - a.chars);
console.log(`\nAnswers: ${sizes.reduce((sum, { chars }) => sum + chars, 0)} characters in ${sizes.length} calls; the largest:\n${sizes.slice(0, 5).map(({ call, chars }) => `  ${chars} ${call.slice(0, 140)}`).join('\n')}`);

// One link of every kind (three at most) is opened on the portal. The portal answers 200 for any
// id, so for the page of a record or scan the data behind it is asked for as well.
const agent = { 'user-agent': 'globalise-mcp smoke test' };
const statusOf = (url: string, headers: Record<string, string> = agent) => fetch(url, { headers, redirect: 'follow' }).then((r) => r.status, () => 0);
const behind = (link: string): string | null => {
  const path = decodeURIComponent(new URL(link).pathname);
  const record = /^\/hdl:20\.500\.14722\/([a-z]+):([^/]+)(?:\/([0-9A-Za-z]+))?/.exec(path);
  if (!record) return null;
  if (record[1] !== 'inventory') return `${config.dataBase}/${record[1]}:${record[2]}`;
  return record[3] ? `${config.dataBase}/annotations:transcriptions:NL-HaNA_1.04.02_${record[2]}_${record[3]}` : `${config.dataBase}/inventory:${record[2]}.manifest`;
};
const opened: string[] = [];
const missing: string[] = [];
for (const kind of EXPECTED_KINDS) if (!linksByKind.has(kind)) missing.push(`no link of the kind "${kind}" in any answer`);
for (const [kind, found] of [...linksByKind].sort()) {
  if (kind.startsWith('other')) missing.push(`a link of no known kind: ${[...found][0]}`);
  for (const link of [...found].slice(0, 3)) {
    opened.push(link);
    const status = await statusOf(link);
    if (status < 200 || status >= 400) missing.push(`${status} ${link}`);
    const data = behind(link);
    const dataStatus = data ? await statusOf(data, { ...agent, accept: 'application/ld+json' }) : 200;
    if (dataStatus < 200 || dataStatus >= 400) missing.push(`${dataStatus} for the data behind ${link} (${data})`);
  }
}
console.log(`\nLinks to the portal: ${[...linksByKind.values()].reduce((sum, found) => sum + found.size, 0)} in the answers, of ${linksByKind.size} kinds:\n${[...linksByKind].sort().map(([kind, found]) => `  ${found.size} ${kind}`).join('\n')}`);
console.log(`${opened.length - missing.filter((m) => /^\d/.test(m)).length}/${opened.length} opened links are there, with the data behind them${missing.length ? `; problems:\n${missing.join('\n')}` : ''}`);
if (process.env.SMOKE_LINKS) writeFileSync(process.env.SMOKE_LINKS, [...opened].join('\n') + '\n');
failures += missing.length;
process.exit(failures ? 1 : 0);
