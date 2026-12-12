// End-to-end check against the live Globalise services: connects an MCP client to the server
// in-process, calls every tool once and checks parts of the answers (search links, translations).
// Run with: pnpm smoke. SMOKE_LINKS=<file> writes every search link it saw to that file, one per line.
import { writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.ts';

const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await createServer().connect(serverTransport);
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(clientTransport);

const tools = await client.listTools();
console.log('tools:', tools.tools.map((t) => t.name).join(', '));

type Check = (result: any) => string | null;

// Checks of the search link that every search tool returns (search_on_globalise_nl).
const links = new Set<string>();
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
  links.add(link.url);
  return null;
}
const documentsLink = (expect?: Parameters<typeof portalLink>[1]): Check => (r) => portalLink(r.search_on_globalise_nl, expect);

function translation(t: any): string | null {
  if (!t) return 'no translation';
  if (t.available !== true) return `translation not available: ${JSON.stringify(t)}`;
  if (!t.made_by || !/machine translation/i.test(t.note ?? '')) return 'translation without made_by or warning';
  if (!String(t.viewer_url ?? '').endsWith('?view=translation')) return `translation viewer_url: ${t.viewer_url}`;
  links.add(t.viewer_url);
  return null;
}

const calls: Array<[string, Record<string, unknown>, Check?]> = [
  ['globalise_about', { topic: 'data_model' }],
  ['search_reference_data', { query: 'Amsterdam', kinds: ['places'], limit: 3 }],
  ['search_reference_data', { query: 'koopman', kinds: ['concepts', 'persons'], limit: 3 }],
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
  ['search_documents', { query: 'batavia NOT IN place origin:javaan', page_size: 1, snippets_per_document: 1 }, (r) => (r.total === 0 ? 'nothing found' : documentsLink({ text: 'batavia NOT IN place:* origin:javaan' })(r))],
  ['count_mentions', { query: 'person:"Hendrick Swaardecroon"', year_from: 1700, year_to: 1702 }, (r) =>
    (r.spellings_found?.some((s: any) => /hendri[c]?k swaardecroon/.test(s.spelling)) ? null : `a name of two words is not one mention: ${JSON.stringify(r.spellings_found?.slice(0, 3))}`)],
  // A record by the links of Globalise, or by its names as well: both are reported, the user chooses.
  ['search_documents', { entities: ['ORG_1'], year_from: 1700, year_to: 1701, page_size: 1, places_per_document: 0 }, (r) =>
    (r.record_matching?.used === 'links' && r.record_matching.documents_found.links_and_names > r.record_matching.documents_found.links && /ask/i.test(r.record_matching.ask_the_user ?? '')
      ? documentsLink({ pills: ['@{organisation|group%3AORG_1|'] })(r)
      : `no choice between links and names: ${JSON.stringify(r.record_matching)?.slice(0, 300)}`)],
  ['count_mentions', { entities: ['ORG_1'], match_records: 'links_and_names', year_from: 1700, year_to: 1700, max_exact_documents: 50, sample_size: 50 }, (r) =>
    (r.record_matching?.used === 'links_and_names' && r.documents_matching === r.record_matching.documents_found.links_and_names
      ? documentsLink({ text: 'organisation:(@{organisation|group%3AORG_1|' })(r)
      : `the search is not the one with names: ${r.documents_matching} ${JSON.stringify(r.record_matching?.documents_found)}`)],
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
    links.add(concept.object_card_url);
    links.add(person.object_card_url);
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
    (typeof r.total === 'number' && r.total > 0) || String(r.total).endsWith('+') ? (r.results?.[0]?.document_types?.length ? null : 'no document_types') : `no letters from Ternate: ${r.total}`],
  ['search_documents', { query: 'compagnie', language: 'French', settlement: 'Jambi', page_size: 1, count_mentions: false }, documentsLink({ text: 'language:French' })],
  ['search_documents', { query: 'profession:"military occupations" batavia', page_size: 1, snippets_per_document: 1 }, (r) =>
    (r.query_interpretation ?? []).some((q: any) => /with the \d+ concept\(s\) below/.test(q.method ?? '')) ? null : 'profession not expanded to narrower concepts'],
  ['count_mentions', { entities: ['GLOB_479'], year_from: 1700, year_to: 1705, top_documents: 2 }],
  ['analyze_distribution', { query: 'slaven', dimensions: ['settlement', 'language'], top: 5 }, (r) =>
    (r.distributions?.language?.[0]?.label === 'Dutch' ? null : `first language is not Dutch: ${JSON.stringify(r.distributions?.language?.[0])}`)],
  ['map_documents', { query: 'peper', points: 'places_of_writing' }, (r) => (r.places?.length > 5 && r.places[0].settlement ? null : 'no places of writing on the map')],
  ['corpus_statistics', { annotation_classes: true }, (r) =>
    (r.documents_per_class?.some((c: any) => c.class === 'per_name') && r.documents_per_event_class?.some((e: any) => e.event === 'Arriving') && r.documents?.with_linked_person?.documents > 0
      ? null
      : `no classes, events or linked persons: ${JSON.stringify(r.documents)?.slice(0, 200)}`)],
  ['analyze_distribution', { query: 'event:aanval', dimensions: ['decade', 'settlement', 'document_type'], top: 5 }, documentsLink({ text: 'event:aanval' })],
  ['count_mentions', { query: 'peper OR peeper', year_from: 1700, year_to: 1710 }, documentsLink({ text: '(peper OR peeper) year:1700-1710' })],
  ['explore_places', { place: 'GLOB2_1010', nearby_km: 20, limit: 5 }],
  ['map_documents', { query: 'slaven', region: { near: 'GLOB2_894', radius_km: 60 }, max_places: 20 }, documentsLink({ text: 'slaven', notInLink: /region/ })],
  ['explore_places', { region: { within: 'Kerala' }, limit: 5 }],
  ['search_documents', { query: 'peper', region: { near: 'GLOB2_894', radius_km: 50 }, year_from: 1700, year_to: 1710, page_size: 2 }],
  ['search_documents', { query: '(within:"Kerala" peper)~10', page_size: 2 }, (r) => (r.search_on_globalise_nl?.query === 'peper' ? portalLink(r.search_on_globalise_nl, { notInLink: /within:Kerala/ }) : `query is not peper: ${r.search_on_globalise_nl?.query}`)],
  ['analyze_distribution', { query: 'peper', region: { bbox: { south: -9, west: 105, north: -5, east: 115 } }, dimensions: ['place'], top: 5 }],
  ['get_record', { id: 'GLOB2_937' }],
  ['get_record', { id: 'Person_100901' }],
  ['get_record', { id: 'e0c5801f-60f4-4a54-bd3b-9f40a8f78e3e' }],
  ['get_record', { id: 'gzm_ship0511', property: 'moved_by', limit: 2 }],
  ['get_record', { id: 'inventory:1968' }],
  ['get_document', { document_id: 'NL-HaNA_1.04.02_1968_0347-0350', max_chars: 600, locate_quote: 'Specificatie van alle soodanige dranken' }],
  ['get_scan', { scan_id: 'NL-HaNA_1.04.02_1968_0347', quote: 'Specificatie van alle soodanige dranken', image: 'quote' }],
  ['get_scan', { scan_id: 'NL-HaNA_1.04.02_2462_1575', text: 'none', annotations: false }, (r) => translation(r.translation)],
  ['get_document', { document_id: 'NL-HaNA_1.04.02_2462_1574-1604', text_format: 'none', translation: 'pages', max_chars: 1500, translation_from_scan: 3 }, (r) =>
    translation(r.translation) ??
    (r.translation.pages?.[0]?.position_in_document !== 3 ? `first translated page is not scan 3: ${JSON.stringify(r.translation.pages?.[0])}` : null) ??
    (r.translation.has_more !== true ? 'no has_more for a long document' : null)],
  ['browse_concepts', { concept: 'steward', limit: 5 }],
  ['browse_concepts', {}],
  ['analyze_persons', { group_by: 'occupation', under: 'steward', cross_with: 'decade', top: 5 }, (r) => portalLink(r.search_on_globalise_nl, { tab: 'persons', pills: ['@{profession|thesaurus%3A'] })],
  ['analyze_persons', { group_by: 'place', under: 'Maluku', year_from: 1700, year_to: 1750, top: 5 }],
  ['search_reference_data', { query: 'Hila', kinds: ['places'], limit: 3 }],
  ['search_reference_data', { kinds: ['ships'], place: 'Batavia', year_from: 1700, year_to: 1710, limit: 3, count_mentions: false }, (r) =>
    portalLink(r.search_on_globalise_nl?.ships, { tab: 'ships', pills: ['@{place|place%3AGLOB2_894|'], text: 'year:1700-1710' })],
  ['search_reference_data', { query: 'Pieter Both', kinds: ['persons'], limit: 2 }, (r) => portalLink(r.search_on_globalise_nl?.persons, { tab: 'persons', text: 'Pieter Both' })],
  ['get_record', { id: 'CU_Uijt_1065' }],
  ['corpus_statistics', {}],
];

let failures = 0;
for (const [name, args, check] of calls) {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string; data?: string }>;
  const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const images = content.filter((c) => c.type === 'image').length;
  let problem: string | null = null;
  if (!result.isError && check) {
    try {
      problem = check(JSON.parse(content.find((c) => c.type === 'text')?.text ?? '{}'));
    } catch (error) {
      problem = `check failed: ${error instanceof Error ? error.message : error}`;
    }
  }
  if (result.isError || problem) failures += 1;
  console.log(`\n=== ${name} ${JSON.stringify(args)} — ${Date.now() - started} ms${result.isError ? ' — ERROR' : ''}${problem ? ` — CHECK FAILED: ${problem}` : check ? ' — checked' : ''}${images ? ` — ${images} image(s)` : ''}`);
  console.log(text.slice(0, Number(process.env.SMOKE_CHARS ?? 1500)));
}

await client.close();
if (process.env.SMOKE_LINKS) writeFileSync(process.env.SMOKE_LINKS, [...links].join('\n') + '\n');

console.log(`\n${calls.length - failures}/${calls.length} calls succeeded${calls.some((c) => c[2]) ? ` (${calls.filter((c) => c[2]).length} with checks)` : ''}`);

// Every link collected above is a page of the portal: it must exist there.
const missing: string[] = [];
for (const link of links) {
  const status = await fetch(link, { headers: { 'user-agent': 'globalise-mcp smoke test' } }).then((r) => r.status, () => 0);
  if (status < 200 || status >= 400) missing.push(`${status} ${link}`);
}
console.log(`\n${links.size - missing.length}/${links.size} links to the portal open${missing.length ? `; not found:\n${missing.join('\n')}` : ''}`);
failures += missing.length;
process.exit(failures ? 1 : 0);
