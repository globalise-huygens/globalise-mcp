import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/config.ts';
import { SERVER_VERSION } from '../src/server.ts';
import { parseAnnotated, plainText, renderFragment, summariseEntities } from '../src/globalise/annotatedText.ts';
import { documentContainsScan, documentScanIds, esId, localId, parseId, recordPage, scanRef, viewerUrlForDocument, viewerUrlForScan, wayLeaves, wayLevels } from '../src/globalise/ids.ts';
import { namePatternClause, periodClause, yearSpan } from '../src/globalise/records.ts';
import { viewerHitQuery, viewerSnippet } from '../src/globalise/annotatedText.ts';
import { anyToken, compile, linkedQuery, lookupKey, nothingResolved, type Resolved } from '../src/globalise/compile.ts';
import { encodePill, leaves, marksText, parse, searchesTranslation, toQuery, type Node } from '../src/globalise/query.ts';
import { resembles, withNames } from '../src/globalise/lookup.ts';
import { definitionFields, readDefinitions } from '../src/globalise/concepts.ts';
import { expandableWords, withVariants } from '../src/globalise/variants.ts';
import { categoryToken, countParts, EVENT_TYPES, FIELDS, findEventToken, findField, hasPart, languageCode, languageCodes, languageName, LEAST_LINKED, settlementPlace } from '../src/globalise/documentFields.ts';
import { encodeBody, fetchJson, toolCall, withUpstreamSlot } from '../src/util/http.ts';
import { tallyFragments } from '../src/globalise/mentions.ts';
import { broaderChains, buildPlaceGraph, distanceKm, inBox, parsePoint, placesInFragments, regionOf, resolvePlace } from '../src/globalise/places.ts';
import { locateInText, locateQuote } from '../src/globalise/scan.ts';
import { archivePlacements, documentTitleAndDate, tableOfContents } from '../src/globalise/inventory.ts';
import { RateLimiter } from '../src/util/rateLimit.ts';
import { LruCache } from '../src/util/cache.ts';
import { Semaphore } from '../src/util/semaphore.ts';
import { clientOf, createMcpFetchHandler } from '../src/fetchHandler.ts';
import { CAVEATS, provenance } from '../src/tools/common.ts';
import { portalSearch, queryMarkdown } from '../src/globalise/portalSearch.ts';
import { treeOfArgs, type DocumentFilterArgs } from '../src/tools/documentFilters.ts';
import { linkedAdvice } from '../src/globalise/usage.ts';
import { SERVER_INSTRUCTIONS, TOPICS } from '../src/knowledge.ts';

describe('ids', () => {
  it('recognises bare ids, prefixed ids and URIs', () => {
    expect(parseId('GLOB2_937')?.kind).toBe('place');
    expect(parseId('Person_100901')?.kind).toBe('person');
    expect(parseId('gzm_ship0511')?.kind).toBe('ship');
    expect(parseId('ORG_1')?.kind).toBe('group');
    expect(parseId('Polity_100')?.kind).toBe('polity');
    expect(parseId('5b2cb1a2-fb88-4958-b94b-d4c66b536cc8')?.kind).toBe('thesaurus');
    expect(parseId('NL-HaNA_1.04.02_1968_0347-0350')?.kind).toBe('document');
    expect(parseId('NL-HaNA_1.04.02_1968_0347')?.kind).toBe('scan');
    expect(parseId('inventory:1968')?.kind).toBe('inventory');
    const uri = parseId('https://data.globalise.huygens.knaw.nl/hdl:20.500.14722/place:GLOB2_937.annotations');
    expect(uri).toMatchObject({ kind: 'place', id: 'GLOB2_937' });
    expect(parseId('https://data.globalise.huygens.knaw.nl/hdl:20.500.14722/canvas:NL-HaNA_1.04.02_1968_0347')?.kind).toBe('scan');
    expect(parseId('https://id.globalise.nl/hdl:20.500.14722/person:Person_100901')).toMatchObject({ kind: 'person', id: 'Person_100901', uri: 'https://id.globalise.nl/hdl:20.500.14722/person:Person_100901' });
    expect(parseId('CU_Uijt_1065')?.kind).toBe('conversion');
    expect(parseId('UC_12')?.kind).toBe('conversion');
    expect(parseId('DAS_ship1003')?.kind).toBe('ship');
    expect(parseId('monsoon_traders_ship12')?.kind).toBe('ship');
    expect(parseId('gzm_ship0511_2')?.kind).toBe('ship');
    expect(parseId('nonsense words')).toBeNull();
  });

  it('goes between object-index keys, ways and bare ids', () => {
    expect(esId('place', 'GLOB2_937')).toBe('place:GLOB2_937');
    expect(esId('thesaurus', 'thesaurus:abc')).toBe('thesaurus:abc');
    expect(localId('thesaurus:165a8310-c23a-4265-bb1b-0c661a62c09a')).toBe('165a8310-c23a-4265-bb1b-0c661a62c09a');
    expect(localId('http://sws.geonames.org/2747373/')).toBe('http://sws.geonames.org/2747373/');
    expect(wayLevels('place:NEW_ADMIN_1161|place:GLOB_479')).toEqual(['NEW_ADMIN_1161', 'GLOB_479']);
    expect(wayLeaves(['thesaurus:a|thesaurus:b', 'thesaurus:c|thesaurus:b', 'thesaurus:d'])).toEqual(['b', 'd']);
  });

  it('expands and tests document scan ranges', () => {
    expect(documentScanIds('NL-HaNA_1.04.02_1968_0347-0350')).toEqual([
      'NL-HaNA_1.04.02_1968_0347',
      'NL-HaNA_1.04.02_1968_0348',
      'NL-HaNA_1.04.02_1968_0349',
      'NL-HaNA_1.04.02_1968_0350',
    ]);
    expect(documentContainsScan('NL-HaNA_1.04.02_1968_0347-0350', 'NL-HaNA_1.04.02_1968_0349')).toBe(true);
    expect(documentContainsScan('NL-HaNA_1.04.02_1968_0347-0350', 'NL-HaNA_1.04.02_1969_0349')).toBe(false);
    expect(viewerUrlForDocument('NL-HaNA_1.04.02_1968_0347-0350')).toBe('https://globalise.nl/hdl:20.500.14722/inventory:1968/0347-0350');
    expect(viewerUrlForScan('NL-HaNA_1.04.02_1968_0347')).toBe('https://globalise.nl/hdl:20.500.14722/inventory:1968/0347');
    const annotation = 'https://id.globalise.nl/hdl:20.500.14722/annotations:entities:NL-HaNA_1.04.02_1968_0347#annotation:743';
    expect(new URL(viewerUrlForScan('NL-HaNA_1.04.02_1968_0347', annotation)!).searchParams.get('annotation')).toBe(annotation);
  });
});

describe('annotated text', () => {
  const sample =
    'te [Amsterdam](_hit_term=place%3AGLOB2_937&ner%3APlace&nerClass%3Aloc_name&place%3AGLOB2_937) de [Coopman](ner%3APerson&thesaurus%3A45598da5-1a81-436e-939c-80f064ea0043&nerClass%3Aprf) [Ioan](ner%3APerson&nerClass%3Aper_name) [Muis](ner%3APerson&nerClass%3Aper_name) [getekend klavertje] [gearriveert](events%3AArriving&eventClass%3Athesaurus%3A1259f09e-5379-4629-beb1-0cc94fb413de) [ƒ](ner%3ADimension)';

  it('parses spans and keeps literal brackets', () => {
    expect(plainText(parseAnnotated(sample))).toBe('te Amsterdam de Coopman Ioan Muis [getekend klavertje] gearriveert ƒ');
  });

  it('renders hits and tags compactly: the class, the event, the ids of what is linked', () => {
    expect(renderFragment(sample)).toBe(
      'te «[Amsterdam]{loc_name place:GLOB2_937}» de [Coopman]{prf thesaurus:45598da5-1a81-436e-939c-80f064ea0043} [Ioan Muis]{per_name} [getekend klavertje] [gearriveert]{Arriving} [ƒ]{Dimension}',
    );
  });

  it('summarises what is linked, and the classes and events', () => {
    const summary = summariseEntities(parseAnnotated(sample));
    expect(summary.linked.place).toEqual([{ id: 'GLOB2_937', surfaces: ['Amsterdam'], count: 1 }]);
    expect(summary.concepts[0].id).toBe('45598da5-1a81-436e-939c-80f064ea0043');
    expect(summary.unlinkedPersonNames).toEqual([{ surface: 'Ioan Muis', count: 1 }]);
    expect(summary.classes).toEqual({ loc_name: 1, prf: 1, per_name: 1 });
    expect(summary.events).toEqual({ Arriving: 1 });
  });
});

describe('annotated text: a token per word', () => {
  const place = 'ner%3APlace&nerClass%3Aloc_name&place%3AGLOB_479';
  const person = 'ner%3APerson&nerClass%3Aper_name&person%3APerson_26312';
  const words = `van [Cabo](${place}) [de](${place}) [goede](${place}) [Hoop](${place}) door [Jacques](${person}) [Specx](${person}) en [Jan](ner%3APerson&nerClass%3Aper_name) [Javaan](ner%3APersistentItem&ner%3APlace&nerClass%3Aloc_adj&place%3AGLOB_828)`;

  it('merges the words of a name into one mention', () => {
    const segments = parseAnnotated(words);
    expect(plainText(segments)).toBe('van Cabo de goede Hoop door Jacques Specx en Jan Javaan');
    const summary = summariseEntities(segments);
    expect(summary.linked.place).toEqual([
      { id: 'GLOB_479', surfaces: ['Cabo de goede Hoop'], count: 1 },
      { id: 'GLOB_828', surfaces: ['Javaan'], count: 1 },
    ]);
    expect(summary.linked.person).toEqual([{ id: 'Person_26312', surfaces: ['Jacques Specx'], count: 1 }]);
    expect(summary.unlinkedPersonNames).toEqual([{ surface: 'Jan', count: 1 }]);
    expect(renderFragment(words)).toContain('[Cabo de goede Hoop]{loc_name place:GLOB_479}');
    expect(renderFragment(words)).toContain('[Jacques Specx]{per_name person:Person_26312}');
  });

  it('counts a run of hits as one mention, also when a fragment boundary cuts it', () => {
    const hit = (word: string) => `[${word}](_hit_term=place%3AGLOB_479&${place})`;
    const tally = tallyFragments([
      `${hit('Cabo')} ${hit('de')} ${hit('goede')} ${hit('Hoop')}.`,
      `en raad van ${hit('Cabo')}`,
      `${hit('de')} ${hit('goede')} ${hit('hoop')} aan haar`,
      `naar ${hit('Caab')} gesonden`,
    ]);
    expect(tally.total).toBe(3);
    expect(tally.bySurface.get('cabo de goede hoop')).toBe(2);
    expect(tally.byTerm.get('place:GLOB_479')).toBe(3);
  });

  it('counts the words of a name that are marked one by one as one mention', () => {
    const tally = tallyFragments(['door [Hendrick](_hit_term=hendrick&ner%3APerson) [Swaardecroon](_hit_term=swaardecroon&ner%3APerson) en [hendrick](_hit_term=hendrick), [Swaardecroon](_hit_term=swaardecroon)']);
    expect(tally.total).toBe(3);
    expect(tally.bySurface.get('hendrick swaardecroon')).toBe(1);
  });

  it('counts as one mention what is one thing, and no more', () => {
    const name = (word: string) => `[${word}](_hit_term=nerClass%3Aper_name&ner%3APerson&nerClass%3Aper_name)`;
    const linked = (word: string, id: string) => `[${word}](_hit_term=person%3A${id}&ner%3APerson&nerClass%3Aper_name&person%3A${id})`;
    const word = (text: string, term = text.toLowerCase()) => `[${text}](_hit_term=${term})`;
    // The same plain word twice is two mentions; the different words of a phrase are one.
    expect(tallyFragments([`${word('paard')} ${word('paard')} en ${word('wilde')} ${word('paarden')}`]).total).toBe(3);
    // Names without a link: one mention on a line, a mention per line in a list.
    expect(tallyFragments([`${name('Jan')} ${name('Pietersz')}\n${name('Claes')} ${name('Jansz')}\n${name('Dirck')}`]).total).toBe(3);
    // Words linked to the same person are one mention, also over a line break; another person is another mention.
    expect(tallyFragments([`${linked('Hendrick', 'Person_1')}\n${linked('Swaardecroon', 'Person_1')} ${linked('Coen', 'Person_2')}`]).total).toBe(2);
    // A word next to a name that the search also asks for is a mention of its own.
    expect(tallyFragments([`${linked('Batavia', 'x').replace(/person/g, 'place')} ${word('timmerman')}`]).total).toBe(2);
    // The text that is shown follows the same rule.
    const unlinked = (text: string) => `[${text}](ner%3APerson&nerClass%3Aper_name)`;
    expect(summariseEntities(parseAnnotated(`${unlinked('Jan')} ${unlinked('Pietersz')}\n${unlinked('Claes')} ${unlinked('Jansz')}`)).unlinkedPersonNames.map((n) => n.surface)).toEqual(['Jan Pietersz', 'Claes Jansz']);
  });

  it('counts a mention of a group under the concept or record that the word is linked to', () => {
    const group = '%28thesaurus%3AA+thesaurus%3AB+thesaurus%3AC%29';
    const hit = (word: string, concept: string) => `[${word}](_hit_term=${group}&ner%3APerson&nerClass%3Aprf&thesaurus%3A${concept})`;
    const tally = tallyFragments([`de ${hit('opper', 'B')} ${hit('coopman', 'B')} en de ${hit('coopman', 'A')}, ${hit('coopman', 'A')}`]);
    expect(Object.fromEntries(tally.byTerm)).toEqual({ 'thesaurus:B': 1, 'thesaurus:A': 2 });
    expect(tally.bySurface.get('opper coopman')).toBe(1);
    // The polities with a name: each by its own record.
    const polity = (word: string, id: string) => `[${word}](_hit_term=polity%3APolity_6+polity%3APolity_104&ner%3AGroup&polity%3A${id})`;
    expect(Object.fromEntries(tallyFragments([`${polity('Mataram', 'Polity_6')} ${polity('Mataram', 'Polity_104')}`]).byTerm)).toEqual({ 'polity:Polity_6': 1, 'polity:Polity_104': 1 });
  });

  it('counts a name of a record that is searched by its names as well as one mention', () => {
    // The index gives the whole search as the term of every word: the link and the names.
    const group = 'nerClass%3Aper_name+hendrick+person%3APerson_1+swaardecroon+nerClass%3Aper_name+zwaardecroon';
    const linked = (word: string) => `[${word}](_hit_term=${group}&ner%3APerson&nerClass%3Aper_name&person%3APerson_1)`;
    const named = (word: string) => `[${word}](_hit_term=${group}&ner%3APerson&nerClass%3Aper_name)`;
    const tally = tallyFragments([`${linked('Hendrick')} ${linked('Swaardecroon')} en ${named('hendrik')} ${named('zwaardecroon')}, ${linked('Swaardecroon')}`]);
    expect(tally.total).toBe(3);
    expect(Object.fromEntries(tally.byTerm)).toEqual({ 'person:Person_1': 2, 'nerClass:per_name': 1 });
  });

  it('gives a viewer query with the whole name, not its single words', () => {
    const fragment = `van [Cabo](_hit_term=place%3AGLOB_479&${place}) [de](_hit_term=place%3AGLOB_479&${place}) [Hoop](_hit_term=place%3AGLOB_479&${place}) gesonden`;
    expect(viewerHitQuery([fragment])).toBe('"Cabo de Hoop"');
  });
});

describe('fields of the documents index', () => {
  it('knows the event ontology: 75 classes, by name or label, and the categories', () => {
    expect(EVENT_TYPES).toHaveLength(75);
    expect(EVENT_TYPES.filter((e) => e.isState)).toHaveLength(18);
    expect(findEventToken('aankomst')?.token).toBe('events:Arriving');
    expect(findEventToken('Being at a place')?.token).toBe('events:BeingAtAPlace');
    expect(findEventToken('Conflict & violence')?.token).toBe(categoryToken('conflict'));
    expect(findEventToken('Payment')).toBeNull();
  });

  it('finds a field by its name or alias', () => {
    expect(findField('inventoryNumber')?.name).toBe('inventory');
    expect(findField('Occupation')?.name).toBe('profession');
    expect(findField('annotation')).toBeUndefined();
  });

  it('reads languages by name, code or pattern', () => {
    expect(languageCode('French')).toBe('fra');
    expect(languageCode('NLD')).toBe('nld');
    expect(languageName('nld')).toBe('Dutch');
    expect(languageCodes('p*')).toEqual(['por', 'fas']);
  });

  it('splits joined settlements and counts each', () => {
    expect(countParts([{ value: 'Batavia', count: 10 }, { value: 'Batavia,Surat', count: 2 }, { value: 'Surat', count: 1 }])).toEqual([
      { value: 'Batavia', count: 12 },
      { value: 'Surat', count: 3 },
    ]);
    expect(JSON.stringify(hasPart('settlement', 'Surat'))).toContain('(.*,)?Surat(,.*)?');
    expect(JSON.stringify(hasPart('settlement', 'b*n', ',', true))).toContain('(.*,)?b[^,]*n(,.*)?');
    expect(settlementPlace('Batavia')).toBe('GLOB2_894_HUM_1');
  });

  it('zips a large request, and keeps the tokens of one terms query under what the highlighter takes', () => {
    const tokens = Array.from({ length: 4000 }, (_, i) => `thesaurus:${i.toString(16).padStart(8, '0')}-c4a5-4e96-95bb-68f8f22e35ef`);
    const query = anyToken(tokens) as { bool: { should: Array<{ terms: { annotatedText: string[] } }> } };
    expect(query.bool.should.flatMap((part) => part.terms.annotatedText)).toEqual(tokens);
    for (const part of query.bool.should) expect(part.terms.annotatedText.join(' ').length).toBeLessThan(32_766);
    expect(encodeBody(JSON.stringify(query)).gzipped).toBe(true);
    expect(encodeBody('{"query":{"match_all":{}}}').gzipped).toBe(false);
  });
});

describe('query language', () => {
  const tree = (q: string) => parse(q).tree;
  const es = (q: string, resolved?: Resolved) => JSON.stringify(compile(tree(q), resolved));

  it('binds NOT, NOT IN, AND, OR and then the space, as the portal does', () => {
    expect(tree('paard OR ezel zadel')).toEqual({ type: 'and', clauses: [{ type: 'or', clauses: [{ type: 'term', value: 'paard' }, { type: 'term', value: 'ezel' }] }, { type: 'term', value: 'zadel' }] });
    expect(tree('a AND b OR c')?.type).toBe('or');
    expect(tree('paard or ezel')).toMatchObject({ type: 'and', clauses: [{ value: 'paard' }, { value: 'or' }, { value: 'ezel' }] });
    expect(tree('a NOT b')).toMatchObject({ type: 'and', clauses: [{ value: 'a' }, { type: 'not', clause: { value: 'b' } }] });
  });

  it('reads every kind of term', () => {
    expect(tree('"wilde paarden"~2')).toEqual({ type: 'phrase', value: 'wilde paarden', slop: 2 });
    expect(tree('paerd~1')).toEqual({ type: 'fuzzy', value: 'paerd', distance: 1 });
    expect(tree('sl?v*')).toEqual({ type: 'wildcard', value: 'sl?v*' });
    expect(tree('/paa?rd(en)?/')).toEqual({ type: 'regex', value: 'paa?rd(en)?' });
    expect(tree('year:1680')).toEqual({ type: 'year', from: 1680, to: 1680 });
    expect(tree('Ship:*')).toEqual({ type: 'any', field: 'ship' });
    expect(tree('occupation:koopman')).toEqual({ type: 'field', field: 'profession', clause: { type: 'term', value: 'koopman' } });
    expect(tree('batavia NOT IN place')).toEqual({ type: 'not-in', clause: { type: 'term', value: 'batavia' }, container: { type: 'any', field: 'place' } });
    expect(tree('@{place|place%3AGLOB2_894|Batavia}')).toEqual({ type: 'entity', field: 'place', id: 'place:GLOB2_894', label: 'Batavia' });
    expect(tree('(place:Batavia event:Arriving)~5')).toMatchObject({ type: 'proximity', distance: 5, clauses: [{ field: 'place' }, { field: 'event' }] });
  });

  it('searches what is no field as text, and says so', () => {
    expect(parse('Comp:s')).toEqual({ tree: { type: 'term', value: 'Comp:s' }, notes: ['“Comp:” is not a field; searched as text.'] });
    expect(es('Comp:s')).toBe('{"match_phrase":{"annotatedText":{"query":"Comp:s"}}}');
    expect(parse('annotation:Payment').notes[0]).toMatch(/not a field/);
  });

  it('refuses what can not be searched, with what to write', () => {
    expect(() => parse('(paard zadel')).toThrow(/bracket is not closed/);
    expect(() => parse('"wilde paarden')).toThrow(/quote is not closed/);
    expect(() => parse('(paard NOT zadel)~5')).toThrow(/NOT can’t be used inside/);
    expect(() => parse('(paard)~5')).toThrow(/at least two terms/);
    expect(() => parse('(title:missive zadel)~5')).toThrow(/“title:” is not marked in the text/);
    expect(() => parse('translation:(pepper place:Batavia)')).toThrow(/“place:” can’t be used inside translation/);
    expect(() => parse('batavia NOT IN schip')).toThrow(/Put a field after NOT IN/);
    expect(() => parse('year:1690-1680')).toThrow(/earlier year first/);
    expect(() => parse('event:feest')).toThrow(/not an event class/);
    expect(() => parse('event:Payment')).toThrow(/not an event class/);
    expect(() => parse('polity:*')).toThrow(/can’t be searched/);
    expect(() => parse('timmerman~5')).toThrow(/2 letters at most/);
    expect(() => parse('settlement:Ternate~1')).toThrow(/takes a word/);
  });

  it('writes a tree as the query it was read from', () => {
    for (const query of [
      '(paard OR ezel) zadel', '(a b) OR c', 'NOT (a b)', '(paard OR paerd zadel)~5', 'person:(jan pietersz)', 'settlement:(Ternate OR Ambon)',
      'translation:((pepper cloves)~5) place:Batavia', 'translation:pepper', 'batavia NOT IN place:*', 'year:1680-1690', '"wilde paarden"~1', 'Comp\\:s',
      'slav*', '*javaans*', 'p\\*ard*', '/paa?rd\\/x/', 'paerd~1', 'paerd~', '\\AND \\IN',
      '(@{person|person%3APerson_26454|Hendrick%20Swaardecroon} event:Arriving)~10',
    ]) {
      expect(toQuery(tree(query))).toBe(query);
      expect(tree(toQuery(tree(query)))).toEqual(tree(query));
    }
    // As the portal writes it: brackets around an OR between other terms, and around an AND inside an OR.
    expect(toQuery(tree('paard OR ezel zadel'))).toBe('(paard OR ezel) zadel');
    expect(toQuery(tree('a AND b OR c'))).toBe('(a b) OR c');
    expect(toQuery(tree('translation:(pepper)'))).toBe('translation:pepper');
  });

  it('searches a name inside a mention of its class, word by word', () => {
    expect(es('person:swaardecroon')).toBe(
      '{"intervals":{"annotatedText":{"all_of":{"intervals":[{"match":{"query":"swaardecroon","max_gaps":0,"ordered":true}}],"filter":{"overlapping":{"match":{"query":"nerClass:per_name","analyzer":"keyword"}}}}}}}',
    );
    const phrase = es('person:"Hendrick Swaardecroon"');
    expect(phrase).toContain('"max_gaps":0,"ordered":true}}}');
    expect(phrase.match(/nerClass:per_name/g)).toHaveLength(2);
    // Words that all have to be found are a mention each, anywhere in the document.
    expect(es('person:(jan pietersz)')).toMatch(/^\{"bool":\{"must":\[\{"intervals".*\{"intervals"/);
  });

  it('searches a picked record by the words that are linked to it', () => {
    const picked = (field: string, id: string): Node => ({ type: 'entity', field, id, label: 'x' });
    const linked = (token: string) => `{"intervals":{"annotatedText":{"match":{"query":"${token}","analyzer":"keyword"}}}}`;
    expect(JSON.stringify(compile(picked('place', 'place:GLOB2_894')))).toBe(linked('place:GLOB2_894'));
    expect(JSON.stringify(compile(picked('person', 'person:Person_26454')))).toBe(linked('person:Person_26454'));
    expect(JSON.stringify(compile(picked('ship', 'ship:gzm_ship0511')))).toBe(linked('ship:gzm_ship0511'));
    expect(JSON.stringify(compile(picked('organisation', 'group:ORG_1')))).toBe(linked('group:ORG_1'));
    expect(JSON.stringify(compile(picked('polity', 'polity:Polity_96')))).toBe(linked('polity:Polity_96'));
    // A word that is derived from a place: the link on that class only.
    expect(JSON.stringify(compile(picked('origin', 'place:GLOB_828')))).toContain('"filter":{"overlapping":{"match":{"query":"nerClass:loc_adj"');
    // A place that is no record of ours is linked nowhere.
    expect(JSON.stringify(compile(picked('place', 'http://sws.geonames.org/2673730/')))).toBe(linked('ner:'));
    expect(linkedQuery('ship', 'gzm_ship0511')).toEqual({ term: { annotatedText: { value: 'ship:gzm_ship0511' } } });
    expect(linkedQuery('conversion', 'CU_1')).toBeNull();
  });

  it('searches a concept with the concepts below it, and a typed value also as a word of its class', () => {
    const resolved = nothingResolved();
    resolved.concepts.set(lookupKey('profession', { type: 'term', value: 'koopman' }), { ids: ['A'], withNarrower: ['A', 'B'] });
    resolved.concepts.set(lookupKey('doctype', { type: 'term', value: 'letter' }), { ids: ['L'], withNarrower: ['L'] });
    const profession = es('profession:koopman', resolved);
    expect(profession).toContain('{"terms":{"annotatedText":["thesaurus:A","thesaurus:B"]}}');
    expect(profession).toContain('"filter":{"overlapping":{"match":{"query":"nerClass:prf"');
    expect(es('doctype:letter', resolved)).toBe('{"match_phrase":{"documentTypeIdPaths":"L"}}');
    expect(es('profession:*')).toBe('{"term":{"annotatedText":{"value":"nerClass:prf"}}}');
    expect(es('commodity:*')).toContain('nerClass:cmty_qual');
  });

  it('searches events, proximity and NOT IN as tokens and intervals', () => {
    expect(es('event:aankomst')).toBe('{"term":{"annotatedText":{"value":"events:Arriving"}}}');
    expect(es('event:"Movement & transport"')).toBe('{"term":{"annotatedText":{"value":"eventClass:thesaurus:1259f09e-5379-4629-beb1-0cc94fb413de"}}}');
    expect(es('(place:batavia event:Arriving)~5')).toContain('"max_gaps":5,"ordered":false');
    expect(es('batavia NOT IN place')).toBe(
      '{"intervals":{"annotatedText":{"all_of":{"intervals":[{"match":{"query":"batavia","max_gaps":0,"ordered":true}}],"filter":{"not_overlapping":{"match":{"query":"nerClass:loc_name","analyzer":"keyword"}}}}}}}',
    );
  });

  it('searches the fields of the document', () => {
    expect(es('settlement:Jambi')).toContain('(.*,)?Jambi(,.*)?');
    expect(es('language:French')).toBe('{"term":{"language":{"value":"fra","case_insensitive":true}}}');
    expect(es('inventory:1053')).toBe('{"term":{"inventoryNumber":{"value":"1053","case_insensitive":true}}}');
    expect(es('archive:"kamer zeeland"')).toContain('"value":"*kamer zeeland*"');
    expect(es('title:missive')).toBe('{"match_phrase":{"title":{"query":"missive"}}}');
    const years = es('year:1700-1710');
    expect(years).toContain('"dateBegin":{"lte":"1710-12-31"}');
    expect(years).toContain('"dateEnd":{"gte":"1700-01-01"}');
    expect(es('settlement:*')).toContain('"exists":{"field":"settlement"}');
  });

  it('searches translation:( … ) in the translation, and marks no word for translation:*', () => {
    const query = 'nagelen translation:((pepper cloves)~5 OR nutmeg) place:batavia';
    expect(searchesTranslation(tree(query))).toBe(true);
    expect(es(query)).toContain('{"intervals":{"translation":{"all_of":{"intervals":[{"match":{"query":"pepper"');
    expect(es(query)).toContain('{"match_phrase":{"translation":{"query":"nutmeg"}}}');
    expect(es('translation:*')).toBe('{"bool":{"must_not":[{"bool":{"must_not":[{"wildcard":{"translation":{"value":"*"}}}]}}]}}');
    expect(leaves(tree(query)).map((leaf) => [leaf.field, leaf.inTranslation])).toEqual([[null, false], ['translation', true], ['translation', true], ['translation', true], ['place', false]]);
  });

  it('searches a picked record by its names as well, when asked', () => {
    const names = (field: string, id: string, recorded: string[], linkedSpellings: string[] = []) =>
      new Map([[lookupKey(field, { type: 'entity', field, id, label: 'x' }), { field, id, label: 'x', recorded, linkedSpellings, otherLinkedSpellings: [] }]]);
    const person = names('person', 'person:Person_1', ['Jan Coen'], ['ian coen']);
    expect(toQuery(withNames(tree('(@{person|person%3APerson_1|x} event:Arriving)~5 year:1700')!, person))).toBe(
      '(person:(@{person|person%3APerson_1|x} OR "Jan Coen" OR "ian coen") event:Arriving)~5 year:1700',
    );
    // Between the brackets of its field the names stand next to the record.
    expect(toQuery(withNames(tree('person:(@{person|person%3APerson_1|x} OR pietersz)')!, person))).toBe('person:(@{person|person%3APerson_1|x} OR "Jan Coen" OR "ian coen" OR pietersz)');
    // An organisation has a class of its own, as a person: its names inside a tagged organisation.
    expect(toQuery(withNames(tree('@{organisation|group%3AORG_1|x}')!, names('organisation', 'group:ORG_1', ['VOC'], ['comp:'])))).toBe('organisation:(@{organisation|group%3AORG_1|x} OR "VOC" OR "comp:")');
    // A polity has no class of its own: its names as an organisation or a place.
    expect(toQuery(withNames(tree('@{polity|polity%3APolity_6|x}')!, names('polity', 'polity:Polity_6', ['Mataram'])))).toBe('@{polity|polity%3APolity_6|x} OR organisation:"Mataram" OR place:"Mataram"');
    // What it writes is read back as the same search, and a record without names stays as it is.
    const written = toQuery(withNames(tree('@{person|person%3APerson_1|x}')!, person));
    expect(JSON.stringify(compile(tree(written)))).toBe(JSON.stringify(compile(withNames(tree('@{person|person%3APerson_1|x}')!, person))));
    expect(JSON.stringify(compile(tree(written)))).toContain('"query":"person:Person_1","analyzer":"keyword"');
    expect(withNames(tree('@{place|place%3AGLOB_1|x}')!, person)).toEqual(tree('@{place|place%3AGLOB_1|x}'));
    // A spelling that the text links to a record is searched by name only when it looks like a name of the record.
    const searched = (names: string[], spellings: string[]) => spellings.filter((spelling) => resembles(spelling, names));
    expect(searched(['Java'], ['java', 'iava', 'Iava', 'japa', 'jappan', 'iafna', 'javaan', 'javaanse', 'javas', 'gane', 'iaar biba', 'groot java'])).toEqual(['java', 'iava', 'Iava', 'javas']);
    expect(searched(['Jakarta', 'Batavia', 'Battavia'], ['batavia', 'bataviase', 'bataviasche', 'ratavia', 'iaccatra'])).toEqual(['batavia', 'ratavia']);
    const swaardecroon = ['Hendrick Swaardecroon', 'Hendricus Zwaardecroon'];
    expect(searched(swaardecroon, ['Zwaerdecroon', 'henric zwaardekroon', 'h: zwaardecroon', 'swaarde croon', 'hendrik', 'Jan Coen'])).toEqual(['Zwaerdecroon', 'henric zwaardekroon', 'h: zwaardecroon', 'swaarde croon']);
    // A first name and a patronymic are not the man: his last name tells him apart.
    expect(searched(['Jan Jansz Lemmet'], ['ian iansz:', 'jan jansz lemmet', 'lemmet', 'ian lemmet'])).toEqual(['jan jansz lemmet', 'lemmet', 'ian lemmet']);
    expect(searched(['Verenigde Oostindische Compagnie', 'VOC'], ['oost jndische comp:', 'oostindische comp=e', 'E. Compagnie', 'oostindische'])).toEqual(['oost jndische comp:', 'oostindische comp=e', 'E. Compagnie']);
    expect(searched(['Heren Zeventien', 'Heren XVII'], ['heeren zeeventhienen', 'heeren seventien', 'heeren'])).toEqual(['heeren zeeventhienen', 'heeren seventien']);
    expect(searched(['Joan Maetsuycker'], ['johan maetsuijcker', 'ioan maetsuijker'])).toEqual(['johan maetsuijcker', 'ioan maetsuijker']);
  });

  it('gives the plain words their spelling variants, and nothing else', () => {
    const query = tree('paard (zadel Peper)~5 "ezel" person:jan slav* 1680 batavia NOT IN place translation:(horse) NOT muil')!;
    expect(expandableWords(query)).toEqual(['paard', 'zadel', 'Peper', 'muil']);
    const variants = new Map([['paard', ['paerd', 'peerd']], ['peper', ['peeper']]]);
    expect(toQuery(withVariants(query, variants))).toBe(
      '(paard OR "paerd" OR "peerd") (zadel Peper OR "peeper")~5 "ezel" person:jan slav* 1680 batavia NOT IN place:* translation:horse NOT muil',
    );
    expect(JSON.stringify(compile(withVariants(tree('paard')!, variants)))).toBe(
      '{"bool":{"should":[{"match_phrase":{"annotatedText":{"query":"paard"}}},{"match_phrase":{"annotatedText":{"query":"paerd"}}},{"match_phrase":{"annotatedText":{"query":"peerd"}}}],"minimum_should_match":1}}',
    );
  });

  it('reads random input without hanging: refused with a sentence, or written back as the same tree', () => {
    const pieces = ['paard', 'Batavia', '1680', 'a-b', 'or', 'IN', 'AND', 'OR', 'NOT', 'NOT IN', 'slav*', '*', 'person:', 'event:', 'event:Arriving', 'title:', 'year:', 'year:1700', 'translation:', 'polity:', 'within:', 'foo:', 'Comp:s',
      '(', ')', '"', '"wilde paarden"', '/', '/pa+rd/', '~', '~2', '~1001', '^2', '^', ',', '-', '+', '@', '\\', ':', '[', '{', '@{place|place%3AGLOB2_894|Batavia}', '@{foo|x|Bar}', 'near(', 'type:place', ' ', ' ', ' '];
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const started = Date.now();
    let searched = 0;
    for (let i = 0; i < 3000; i += 1) {
      const query = Array.from({ length: 1 + Math.floor(random() * 8) }, () => pieces[Math.floor(random() * pieces.length)]).join(random() < 0.5 ? '' : ' ');
      let read: Node | null;
      try {
        read = parse(query).tree;
      } catch (error) {
        expect(error, query).toBeInstanceOf(Error);
        expect((error as Error).message, query).toMatch(/^[^]*[.…)]$/);
        expect((error as Error).message, query).not.toMatch(/undefined|\[object|Cannot read/);
        continue;
      }
      if (!read) continue;
      searched += 1;
      expect(parse(toQuery(read)).tree, `${query} → ${toQuery(read)}`).toEqual(read);
      expect(() => compile(read), query).not.toThrow();
    }
    expect(searched).toBeGreaterThan(300);
    expect(Date.now() - started).toBeLessThan(5000);
    // Long and deep input: read in a time that grows with its length.
    expect(() => parse('('.repeat(2000))).toThrow(/20 deep at most/);
    expect(() => parse('NOT '.repeat(300) + 'a')).toThrow(/20 deep at most/);
    expect(() => parse('*a* '.repeat(31))).toThrow(/30 words with a wildcard/);
    expect(parse(`${'('.repeat(20)}paard${')'.repeat(20)}`).tree).toEqual({ type: 'term', value: 'paard' });
    expect(parse('a OR '.repeat(300) + 'a').tree).toMatchObject({ type: 'or' });
    expect(parse('a '.repeat(1000)).tree).toMatchObject({ type: 'and' });
  });

  it('knows whether a search marks something in the transcription', () => {
    expect(marksText(tree('peper'))).toBe(true);
    expect(marksText(tree('event:Arriving'))).toBe(true);
    expect(marksText(tree('year:1700 settlement:Batavia doctype:letter'))).toBe(false);
    expect(marksText(tree('translation:(pepper)'))).toBe(false);
    expect(marksText(tree('NOT peper'))).toBe(false);
  });
});

describe('every field of the query language, compiled', () => {
  // What the lookups of a search give (lookup.ts), here by hand.
  const resolved = nothingResolved();
  const concept = (field: string, value: string, ids: string[], withNarrower = ids) => resolved.concepts.set(lookupKey(field, { type: 'term', value }), { ids, withNarrower });
  concept('profession', 'koopman', ['K'], ['K', 'K2']);
  for (const field of ['status', 'identity', 'attribute', 'commodity', 'shiptype', 'document', 'concept']) concept(field, 'x', ['C'], ['C', 'C2']);
  concept('doctype', 'letter', ['L']);
  resolved.records.set(lookupKey('polity', { type: 'term', value: 'Mataram' }), ['Polity_6', 'Polity_104']);
  resolved.regions.set(lookupKey('within', { type: 'term', value: 'Kerala' }), ['GLOB_1', 'GLOB_2']);
  const es = (query: string) => JSON.stringify(compile(parse(query).tree, resolved));
  const tagged = (words: string, classes: string) => `{"intervals":{"annotatedText":{"all_of":{"intervals":[${words}],"filter":{"overlapping":${classes}}}}}}`;
  const word = (text: string) => `{"match":{"query":"${text}","max_gaps":0,"ordered":true}}`;
  const token = (text: string) => `{"match":{"query":"${text}","analyzer":"keyword"}}`;
  const anyOf = (...intervals: string[]) => `{"any_of":{"intervals":[${intervals.join(',')}]}}`;
  const linked = (text: string) => `{"intervals":{"annotatedText":${token(text)}}}`;
  const either = (...queries: string[]) => `{"bool":{"should":[${queries.join(',')}],"minimum_should_match":1}}`;
  const pill = (field: string, id: string) => `@{${field}|${encodeURIComponent(id)}|x}`;

  it.each([
    // Words.
    ['paard', '{"match_phrase":{"annotatedText":{"query":"paard"}}}'],
    ['"wilde paarden"~2', '{"match_phrase":{"annotatedText":{"query":"wilde paarden","slop":2}}}'],
    ['Slav*', '{"prefix":{"annotatedText":{"value":"slav"}}}'],
    ['*Paard*', '{"wildcard":{"annotatedText":{"value":"*paard*"}}}'],
    ['p?ard', '{"wildcard":{"annotatedText":{"value":"p?ard"}}}'],
    ['Paerd~1', '{"fuzzy":{"annotatedText":{"value":"paerd","fuzziness":1}}}'],
    ['paerd~', '{"fuzzy":{"annotatedText":{"value":"paerd"}}}'],
    ['/Paa?rd\\S/', '{"regexp":{"annotatedText":{"value":"paa?rd\\\\S"}}}'],
    ['NOT paard', '{"bool":{"must_not":[{"match_phrase":{"annotatedText":{"query":"paard"}}}]}}'],
    ['(paard zadel)~5', `{"intervals":{"annotatedText":{"all_of":{"intervals":[${word('paard')},${word('zadel')}],"max_gaps":5,"ordered":false}}}}`],
    // Names: the words inside a mention of the class of the field.
    ['person:jan', tagged(word('jan'), token('nerClass:per_name'))],
    ['place:batavia', tagged(word('batavia'), token('nerClass:loc_name'))],
    ['origin:javaan', tagged(word('javaan'), token('nerClass:loc_adj'))],
    ['ship:mijdrecht', tagged(word('mijdrecht'), token('nerClass:ship'))],
    ['organisation:compagnie', tagged(word('compagnie'), token('nerClass:org'))],
    ['person:sw?erd*', tagged('{"wildcard":{"pattern":"sw?erd*"}}', token('nerClass:per_name'))],
    ['place:bata~1', tagged('{"fuzzy":{"term":"bata","fuzziness":1}}', token('nerClass:loc_name'))],
    // Picked records: the words that are linked to them.
    [pill('person', 'person:Person_1'), linked('person:Person_1')],
    [pill('place', 'place:GLOB_1'), linked('place:GLOB_1')],
    [pill('ship', 'ship:gzm_ship1'), linked('ship:gzm_ship1')],
    [pill('organisation', 'group:ORG_1'), linked('group:ORG_1')],
    [pill('polity', 'polity:Polity_6'), linked('polity:Polity_6')],
    [pill('origin', 'place:GLOB_1'), `{"intervals":{"annotatedText":{"all_of":{"intervals":[${token('place:GLOB_1')}],"filter":{"overlapping":${token('nerClass:loc_adj')}}}}}}`],
    // A polity by name: every polity with that name, where a word is linked to it.
    ['polity:Mataram', `{"intervals":{"annotatedText":${anyOf(token('polity:Polity_6'), token('polity:Polity_104'))}}}`],
    // Concepts: with the concepts below them, and a typed value as a word of the class.
    ['profession:koopman', either('{"terms":{"annotatedText":["thesaurus:K","thesaurus:K2"]}}', tagged(word('koopman'), token('nerClass:prf')))],
    ['status:x', either('{"terms":{"annotatedText":["thesaurus:C","thesaurus:C2"]}}', tagged(word('x'), token('nerClass:status')))],
    ['identity:x', either('{"terms":{"annotatedText":["thesaurus:C","thesaurus:C2"]}}', tagged(word('x'), token('nerClass:eth_rel')))],
    ['attribute:x', either('{"terms":{"annotatedText":["thesaurus:C","thesaurus:C2"]}}', tagged(word('x'), token('nerClass:per_attr')))],
    ['shiptype:x', either('{"terms":{"annotatedText":["thesaurus:C","thesaurus:C2"]}}', tagged(word('x'), token('nerClass:ship_type')))],
    ['document:x', either('{"terms":{"annotatedText":["thesaurus:C","thesaurus:C2"]}}', tagged(word('x'), token('nerClass:doc')))],
    ['commodity:x', either('{"terms":{"annotatedText":["thesaurus:C","thesaurus:C2"]}}', tagged(word('x'), anyOf(token('nerClass:cmty_name'), token('nerClass:cmty_qual'))))],
    ['concept:x', '{"terms":{"annotatedText":["thesaurus:C","thesaurus:C2"]}}'],
    ['profession:koop*', tagged('{"wildcard":{"pattern":"koop*"}}', token('nerClass:prf'))],
    ['doctype:letter', '{"match_phrase":{"documentTypeIdPaths":"L"}}'],
    // Events.
    ['event:Arriving', '{"term":{"annotatedText":{"value":"events:Arriving"}}}'],
    ['event:(aankomst OR vertrek)', either('{"term":{"annotatedText":{"value":"events:Arriving"}}}', '{"term":{"annotatedText":{"value":"events:Leaving"}}}')],
    // Any.
    ['person:*', '{"term":{"annotatedText":{"value":"nerClass:per_name"}}}'],
    ['commodity:*', either('{"term":{"annotatedText":{"value":"nerClass:cmty_name"}}}', '{"term":{"annotatedText":{"value":"nerClass:cmty_qual"}}}')],
    ['doctype:*', '{"exists":{"field":"documentTypeIdPaths"}}'],
    ['title:*', '{"exists":{"field":"title"}}'],
    ['year:*', '{"exists":{"field":"dateBegin"}}'],
    ['language:*', '{"bool":{"must":[{"exists":{"field":"language"}}],"must_not":[{"term":{"language":""}}]}}'],
    // NOT IN.
    ['batavia NOT IN place:batavia', `{"intervals":{"annotatedText":{"all_of":{"intervals":[${word('batavia')}],"filter":{"not_overlapping":{"all_of":{"intervals":[${word('batavia')}],"filter":{"overlapping":${token('nerClass:loc_name')}}}}}}}}}`],
    // The document.
    ['title:(missive OR brief)', either('{"match_phrase":{"title":{"query":"missive"}}}', '{"match_phrase":{"title":{"query":"brief"}}}')],
    ['year:1680', '{"bool":{"filter":[{"range":{"dateBegin":{"lte":"1680-12-31"}}},{"range":{"dateEnd":{"gte":"1680-01-01"}}}]}}'],
    ['archive:dam', '{"wildcard":{"archiveDescription":{"value":"*dam*","case_insensitive":true}}}'],
    [pill('archive', 'a|b'), '{"term":{"eadIdPaths.tree":"a|b"}}'],
    ['inventory:10*', '{"wildcard":{"inventoryNumber":{"value":"10*","case_insensitive":true}}}'],
    ['settlement:(Ternate OR Ambon)', either('{"regexp":{"settlement":{"value":"(.*,)?Ternate(,.*)?","case_insensitive":true}}}', '{"regexp":{"settlement":{"value":"(.*,)?Ambon(,.*)?","case_insensitive":true}}}')],
    ['language:Fren*', either('{"terms":{"language":["fra"]}}', '{"wildcard":{"language":{"value":"Fren*","case_insensitive":true}}}')],
    ['language:(French NOT Dutch)', '{"bool":{"must":[{"term":{"language":{"value":"fra","case_insensitive":true}}},{"bool":{"must_not":[{"term":{"language":{"value":"nld","case_insensitive":true}}}]}}]}}'],
    ['translation:pepper*', '{"prefix":{"translation":{"value":"pepper"}}}'],
    // Not in the portal: a region.
    ['within:Kerala', '{"terms":{"annotatedText":["place:GLOB_1","place:GLOB_2"]}}'],
    ['(within:Kerala peper)~3', `{"intervals":{"annotatedText":{"all_of":{"intervals":[${anyOf(token('place:GLOB_1'), token('place:GLOB_2'))},${word('peper')}],"max_gaps":3,"ordered":false}}}}`],
  ])('%s', (query, compiled) => expect(es(query)).toBe(compiled));

  it('has a line above for every field', () => {
    // A new field of documentFields.ts gets a line in the table above.
    expect(FIELDS.map((field) => field.name).sort()).toEqual(
      ['archive', 'attribute', 'commodity', 'concept', 'doctype', 'document', 'event', 'identity', 'inventory', 'language', 'organisation', 'origin', 'person', 'place', 'polity', 'profession', 'settlement', 'ship', 'shiptype', 'status', 'title', 'translation', 'within', 'year'],
    );
  });
});

describe('every parameter of a search, as a part of the query', () => {
  const link = (args: DocumentFilterArgs) => toQuery(treeOfArgs(args).tree);

  it('is the field that it is', () => {
    expect(link({ query: 'peper nagelen' })).toBe('peper nagelen');
    expect(link({ entities: ['GLOB2_894', 'Person_26454', 'gzm_ship0511', 'ORG_1', 'Polity_96', 'a9c41960-a8b5-4e96-95bb-68f8f22e35ef'] })).toBe(
      'place:GLOB2_894 person:Person_26454 ship:gzm_ship0511 organisation:ORG_1 polity:Polity_96 concept:a9c41960-a8b5-4e96-95bb-68f8f22e35ef',
    );
    expect(link({ entities: ['https://id.globalise.nl/hdl:20.500.14722/place:GLOB2_894'] })).toBe('place:GLOB2_894');
    expect(link({ settlement: 'Kaap de Goede Hoop' })).toBe('settlement:"Kaap de Goede Hoop"');
    expect(link({ settlement: 'java*' })).toBe('settlement:java*');
    expect(link({ language: 'French' })).toBe('language:French');
    expect(link({ inventory: '1968' })).toBe('inventory:1968');
    expect(link({ document_type: 'daily journal' })).toBe('doctype:"daily journal"');
    expect(link({ year_from: 1700, year_to: 1710 })).toBe('year:1700-1710');
    expect(link({ year_from: 1700 })).toBe('year:1700-1900');
    expect(link({ year_to: 1650 })).toBe('year:1500-1650');
    expect(link({ query: 'peper OR nagelen', settlement: 'Ternate', year_from: 1700, year_to: 1700 })).toBe('(peper OR nagelen) settlement:Ternate year:1700');
    expect(link({})).toBe('');
  });

  it('compiles as that field', () => {
    const es = (args: DocumentFilterArgs) => JSON.stringify(compile(treeOfArgs(args).tree));
    expect(es({ settlement: 'Ternate' })).toBe('{"regexp":{"settlement":{"value":"(.*,)?Ternate(,.*)?","case_insensitive":true}}}');
    expect(es({ language: 'Latin' })).toBe('{"term":{"language":{"value":"lat","case_insensitive":true}}}');
    expect(es({ inventory: '1968' })).toBe('{"term":{"inventoryNumber":{"value":"1968","case_insensitive":true}}}');
    expect(es({ year_from: 1700, year_to: 1710 })).toBe('{"bool":{"filter":[{"range":{"dateBegin":{"lte":"1710-12-31"}}},{"range":{"dateEnd":{"gte":"1700-01-01"}}}]}}');
    // Without its lookup (lookup.ts) a document type finds nothing: no type is a search for everything.
    expect(es({ document_type: 'letter' })).toBe('{"match_none":{}}');
  });

  it('refuses what is no id, or years the wrong way round', () => {
    expect(() => treeOfArgs({ entities: ['Batavia'] })).toThrow(/Not a place, person, ship/);
    expect(() => treeOfArgs({ entities: ['NL-HaNA_1.04.02_1968_0347'] })).toThrow(/Not a place, person, ship/);
    expect(() => treeOfArgs({ year_from: 1710, year_to: 1700 })).toThrow(/is after year_to/);
    expect(() => treeOfArgs({ query: '(paard' })).toThrow(/bracket is not closed/);
  });
});

describe('locateQuote', () => {
  const words = ['Specificatie', 'van', 'alle', 'soodanige', 'dranken', 'als'].map((text, i) => ({
    text,
    box: [100 + i * 100, 200, 90, 40] as [number, number, number, number],
    order: i,
  }));

  it('finds a passage and returns a padded region', () => {
    const found = locateQuote(words, 'van alle soodanige', 10);
    expect(found).toMatchObject({ matchedWords: 3, quoteWords: 3, matchedText: 'van alle soodanige', region: '190,190,310,60' });
  });

  it('tolerates an HTR error in one word', () => {
    expect(locateQuote(words, 'van alle zoodanige dranken')?.matchedWords).toBe(3);
  });

  it('returns null when the passage is absent, or when a part of a short quote is found', () => {
    expect(locateQuote(words, 'peper en nagelen')).toBeNull();
    expect(locateQuote(words, 'alle peper')).toBeNull();
    expect(locateQuote(words, 'alle soodanige')?.matchedWords).toBe(2);
    expect(locateQuote(words, 'alle soodanige peper')).toBeNull();
  });

  it('reads a word that is broken off at the end of a line as one word', () => {
    const line = (texts: string[]) => texts.map((text, i) => ({ text, box: [100 + i * 100, 200, 90, 40] as [number, number, number, number], order: i }));
    const found = locateQuote(line(['Zwaarde', 'Croon', 'Com¬', '„mandeur', 'over', "'T", 'koninkrijck']), "Zwaarde Croon Commandeur over 'T koninkrijck");
    expect(found).toMatchObject({ matchedWords: 6, quoteWords: 6, matchedText: "Zwaarde Croon Com¬ „mandeur over 'T koninkrijck" });
  });
});

describe('mention counting', () => {
  it('counts highlighted spans by query term and by spelling', () => {
    const tally = tallyFragments([
      '[Caneel](_hit_term=annotatedText%3Acaneel*&ner%3ADimension) en [caneelen](_hit_term=annotatedText%3Acaneel*)',
      '[voor de kamer](_hit_term=voor+de+kamer) te [Amsterdam](_hit_term=place%3AGLOB2_937&ner%3APlace&place%3AGLOB2_937) [peper](ner%3ADimension)',
    ]);
    expect(tally.total).toBe(4);
    expect(Object.fromEntries(tally.byTerm)).toEqual({ 'caneel*': 2, 'voor de kamer': 1, 'place:GLOB2_937': 1 });
    expect(tally.bySurface.get('caneel')).toBe(1);
    expect(tally.bySurface.get('caneelen')).toBe(1);
  });
});

describe('the version', () => {
  it('is the same in the server and in package.json', () => {
    // config.VERSION is what serverInfo, /healthz and the User-Agent say: one number, in two files.
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(VERSION).toBe(version);
    expect(SERVER_VERSION).toBe(version);
  });
});

describe('a public server without a login', () => {
  it('allows a burst, then asks to wait; every tool call of a request counts', () => {
    const limiter = new RateLimiter(2, 60_000);
    expect(limiter.take('a', 0)).toBe(0);
    expect(limiter.take('a', 0)).toBe(0);
    expect(limiter.take('a', 0)).toBeGreaterThan(0);
    expect(limiter.take('b', 0)).toBe(0);
    expect(limiter.take('a', 30_000)).toBe(0);
    const calls = new RateLimiter(10, 60_000);
    expect(calls.take('a', 0, 8)).toBe(0);
    expect(calls.take('a', 0, 8)).toBeGreaterThan(0);
    expect(calls.take('a', 0, 2)).toBe(0);
    // More than a whole bucket is never allowed, and asks to wait for a full one at most.
    expect(calls.take('c', 0, 100)).toBe(60_000);
  });

  it('takes the client from the address that the trusted proxy added, not from what the client sent', () => {
    expect(clientOf('1.1.1.1', undefined, 1)).toBe('1.1.1.1');
    expect(clientOf('6.6.6.6, 1.1.1.1', undefined, 1)).toBe('1.1.1.1');
    expect(clientOf('6.6.6.6, 1.1.1.1, 10.0.0.2', undefined, 2)).toBe('1.1.1.1');
    expect(clientOf('6.6.6.6', '2.2.2.2', 0)).toBe('2.2.2.2');
    expect(clientOf(null, '2.2.2.2', 1)).toBe('2.2.2.2');
    expect(clientOf(null, undefined, 1)).toBe('unknown');
  });

  it('answers the requests of the protocol, and refuses what is too large or no JSON', async () => {
    const handle = createMcpFetchHandler({ requestsPerMinute: 3 });
    const post = (body: string, headers: Record<string, string> = {}) =>
      handle(new Request('http://localhost/mcp', { method: 'POST', body, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': '9.9.9.9', ...headers } }));
    const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const listed = await post(list);
    expect(listed.status).toBe(200);
    expect((await listed.json()).result.tools.map((tool: { name: string }) => tool.name)).toContain('search_documents');
    expect((await post('{')).status).toBe(400);
    expect((await post('x'.repeat(1_000_001))).status).toBe(413);
    expect((await handle(new Request('http://localhost/mcp'))).status).toBe(405);
    expect((await handle(new Request('http://localhost/healthz'))).status).toBe(200);
    // Five tool calls in one request are five calls: more than this client has left.
    const call = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'globalise_about', arguments: {} } };
    const many = await post(JSON.stringify([1, 2, 3, 4, 5].map((id) => ({ ...call, id }))), { 'x-forwarded-for': '8.8.8.8' });
    expect(many.status).toBe(429);
    expect(many.headers.get('retry-after')).toBeTruthy();
    expect((await post(JSON.stringify({ ...call, id: 1 }), { 'x-forwarded-for': '8.8.8.8' })).status).toBe(200);
  });

  it('answers within its time, and sends no more requests for a call that was stopped', async () => {
    const stopped = { stopped: true };
    await expect(toolCall.run(stopped, () => fetchJson('https://search.globalise.nl/never-asked'))).rejects.toThrow(/the call that asked for it was stopped/);
    await expect(toolCall.run(stopped, () => withUpstreamSlot('https://service.archief.nl/x', async () => 'sent'))).rejects.toThrow(/was stopped/);
    expect(await toolCall.run({ stopped: false }, () => withUpstreamSlot('https://service.archief.nl/x', async () => 'sent'))).toBe('sent');
  });

  it('takes an id of letters, digits and _ . + - only: nothing else becomes part of an address', () => {
    for (const id of ['place:../../x', 'place:GLOB_1/../x', 'person:Person_1;x=1', 'inventory:1968/../x', 'NL-HaNA_1.04.02_../x_0001', 'place:a b', 'ship:%2e%2e', 'thesaurus:x\\y']) expect(parseId(id), id).toBeNull();
    expect(scanRef('NL-HaNA_1.04.02_../../x_0001')).toBeNull();
    expect(parseId('https://id.globalise.nl/hdl:20.500.14722/place:GLOB2_937#x')?.id).toBe('GLOB2_937');
    expect(parseId('concept:5b2cb1a2-fb88-4958-b94b-d4c66b536cc8')?.kind).toBe('thesaurus');
    expect(parseId('NL-HaNA_1.04.02_11008B_0003')?.kind).toBe('scan');
  });

  it('searches a name with wildcards as values, not as a query string', () => {
    expect(JSON.stringify(namePatternClause('Pieter Bo* OR _exists_:id', ['title']))).toBe(
      '{"bool":{"must":[{"match":{"title":{"query":"Pieter"}}},{"wildcard":{"title":{"value":"bo*","case_insensitive":true}}},{"match":{"title":{"query":"OR"}}},{"match":{"title":{"query":"_exists_:id"}}}]}}',
    );
  });

  it('keeps answers to a budget of size, and no answer larger than the budget', async () => {
    const cache = new LruCache<string>(10, 60_000, 10);
    const sizeOf = (value: string) => value.length;
    await cache.getOrCompute('a', async () => 'aaaa', sizeOf);
    await cache.getOrCompute('b', async () => 'bbbb', sizeOf);
    await cache.getOrCompute('c', async () => 'cccc', sizeOf);
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual([undefined, 'bbbb', 'cccc']);
    await cache.getOrCompute('large', async () => 'x'.repeat(11), sizeOf);
    expect(cache.get('large')).toBeUndefined();
    expect(cache.get('c')).toBe('cccc');
    await expect(cache.getOrCompute('fails', async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(cache.get('fails')).toBeUndefined();
  });

  it('lets a request wait for its turn, but not for ever', async () => {
    const semaphore = new Semaphore(1, 20);
    let release = () => {};
    const first = semaphore.run(() => new Promise<string>((resolve) => (release = () => resolve('first'))));
    await expect(semaphore.run(async () => 'second', () => new Error('busy'))).rejects.toThrow('busy');
    release();
    expect(await first).toBe('first');
    expect(await semaphore.run(async () => 'third')).toBe('third');
  });
});

describe('viewer highlighting', () => {
  const fragment =
    'atavia](type%3APlace) van de [Coopman](type%3APerson) gesonden naer [Amsterdam](_hit_term=place%3AGLOB2_937&ner%3APlace&place%3AGLOB2_937) met het schip de [Peper](_hit_term=peper) ende andere goederen die men aldaer [verw';

  it('keeps the text of the document exactly in a snippet, line breaks included', () => {
    const snippet = viewerSnippet('de schepen\nnaer  [Amsterdam](_hit_term=amsterdam&type%3APlace) gesonden')!;
    expect(snippet).toBe('de schepen\nnaer  Amsterdam gesonden');
  });

  it('builds q from the matched words and a short snippet around the first hit', () => {
    expect(viewerHitQuery([fragment, '[peper](_hit_term=peper)'])).toBe('"Amsterdam" OR "Peper"');
    const snippet = viewerSnippet(fragment)!;
    expect(snippet).toContain('Amsterdam');
    expect(snippet).not.toMatch(/[[\]()]/);
    expect(snippet.length).toBeLessThan(260);
    expect(viewerSnippet('geen [treffer](type%3APlace) hier')).toBeNull();
  });

  it('links the document with the highlight and without a canvas', () => {
    const url = new URL(viewerUrlForDocument('NL-HaNA_1.04.02_1968_0347-0350', { q: '"Amsterdam"', snippet: 'naer Amsterdam met' })!);
    expect(url.pathname).toBe('/hdl:20.500.14722/inventory:1968/0347-0350');
    expect(url.searchParams.get('q')).toBe('"Amsterdam"');
    expect(url.searchParams.get('snippet')).toBe('naer Amsterdam met');
    expect([...url.searchParams.keys()].sort()).toEqual(['q', 'snippet']);
  });
});

describe('places', () => {
  // Each `place` value is the way to a related place, broad to narrow; consecutive levels are "part of".
  const graph = buildPlaceGraph(
    [
      { id: 'place:CITY', source: { label: 'Kozhikode', title: ['Calechut', 'Kozhikode'], place: ['place:KINGDOM|place:CITY_HUM_1', 'place:ADMIN'], geoPoint: { lat: 11.258, lon: 75.777 } } },
      { id: 'CITY_HUM_1', source: { title: ['Kozhikode (kingdom)'], place: ['place:ADMIN|place:CITY', 'place:KINGDOM', 'place:KINGDOM|place:CITY_HUM_1|place:FORT'], geoPoint: { lat: 11.258, lon: 75.777 } } },
      { id: 'FORT', source: { label: 'Chettuva Fort', title: ['Chettuva Fort'], place: ['place:KINGDOM|place:CITY_HUM_1'], geoPoint: { lat: 10.53, lon: 76.05 }, placeCountry: ['India'] } },
      { id: 'FAR', source: { title: ['Batavia'], geoPoint: { lat: -6.13, lon: 106.82 } } },
      { id: 'NOPOINT', source: { title: ['Nowhere'], place: ['place:ADMIN'] } },
    ],
    {
      // Ways from the other object indices; one writes an id in small letters.
      ways: ['place:ADMIN|place:NOPOINT', 'place:KINGDOM|place:far'],
      labels: new Map([['ADMIN', 'Kerala']]),
      documents: new Map([['CITY', 100], ['FORT', 3], ['FAR', 500], ['NOPOINT', 2]]),
    },
  );

  it('builds parents and children from the ways, overlaps from the other related places', () => {
    const admin = graph.nodes.get('ADMIN')!;
    expect(admin).toMatchObject({ label: 'Kerala', indexed: false });
    expect(admin.children.sort()).toEqual(['CITY', 'NOPOINT']);
    expect(graph.nodes.get('CITY')!.parents).toEqual(['ADMIN']);
    expect(graph.nodes.get('CITY')!.overlaps).toEqual(['CITY_HUM_1']);
    expect(graph.nodes.get('CITY_HUM_1')!.overlaps).toEqual(['CITY']);
    expect(graph.nodes.get('CITY_HUM_1')!.children).toEqual(['FORT']);
    expect(graph.nodes.get('FAR')!.parents).toEqual(['KINGDOM']);
    expect(graph.nodes.get('CITY')!.names).toEqual(['Kozhikode', 'Calechut']);
    expect(graph.nodes.get('FORT')!.country).toEqual(['India']);
  });

  it('expands within over the hierarchy and, optionally, overlapping places', () => {
    const region = regionOf(graph, { within: 'Kerala' });
    expect(region.members.map((n) => n.id).sort()).toEqual(['ADMIN', 'CITY', 'CITY_HUM_1', 'FORT', 'NOPOINT']);
    expect(region.linked.map((n) => n.id)).toEqual(['CITY', 'FORT', 'NOPOINT']);
    expect(region.overlapsFollowed).toHaveLength(1);
    const strict = regionOf(graph, { within: 'ADMIN', follow_overlaps: false });
    expect(strict.linked.map((n) => n.id)).toEqual(['CITY', 'NOPOINT']);
  });

  it('selects by box and radius, and intersects criteria', () => {
    expect(regionOf(graph, { bbox: { south: 5, west: 70, north: 15, east: 80 } }).linked.map((n) => n.id)).toEqual(['CITY', 'FORT']);
    expect(regionOf(graph, { near: 'Kozhikode', radius_km: 10 }).linked.map((n) => n.id)).toEqual(['CITY']);
    expect(regionOf(graph, { near: '11.2,75.8', radius_km: 200, within: 'ADMIN', follow_overlaps: false }).linked.map((n) => n.id)).toEqual(['CITY']);
  });

  it('resolves names, ids and URIs; rejects unknown places', () => {
    expect(resolvePlace(graph, 'kozhikode').node.id).toBe('CITY');
    expect(resolvePlace(graph, 'https://id.globalise.nl/hdl:20.500.14722/place:FORT').node.id).toBe('FORT');
    expect(resolvePlace(graph, 'place:FORT').node.id).toBe('FORT');
    expect(() => resolvePlace(graph, 'Atlantis')).toThrow(/No place named/);
  });

  it('walks up the hierarchy from the place and its overlapping senses', () => {
    expect(broaderChains(graph, 'FORT').map((c) => c.chain.map((n) => n.id).join('>'))).toEqual(['FORT>CITY_HUM_1>KINGDOM']);
    expect(broaderChains(graph, 'CITY').map((c) => c.chain.map((n) => n.id).join('>'))).toEqual(['CITY>ADMIN', 'CITY_HUM_1>KINGDOM']);
  });

  it('geometry helpers', () => {
    expect(Math.round(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }))).toBe(111);
    expect(inBox({ lat: 0, lon: 179 }, { south: -1, west: 170, north: 1, east: -170 })).toBe(true);
    expect(inBox({ lat: 0, lon: 0 }, { south: -1, west: 170, north: 1, east: -170 })).toBe(false);
    expect(parsePoint('-6.13, 106.82')).toEqual({ lat: -6.13, lon: 106.82 });
    expect(parsePoint('Batavia')).toBeNull();
  });

  it('compiles within: to the tokens of its places, also inside proximity', () => {
    const { tree } = parse('(within:Kerala peper)~10 within:Kerala');
    const resolved = nothingResolved();
    resolved.regions.set(lookupKey('within', { type: 'term', value: 'Kerala' }), ['CITY', 'FORT']);
    const query = JSON.stringify(compile(tree, resolved));
    expect(query).toContain('{"terms":{"annotatedText":["place:CITY","place:FORT"]}}');
    expect(query).toContain('{"any_of":{"intervals":[{"match":{"query":"place:CITY","analyzer":"keyword"}}');
  });

  it('reads linked places and their spellings from highlight fragments', () => {
    const fragments = [
      'van [Cochim](_hit_term=annotatedText%3Aplace%3A*&ner%3APlace&place%3AGLOB_299) na',
      'tot [cochim](_hit_term=annotatedText%3Aplace%3A*&ner%3APlace&place%3AGLOB_299) en',
      '[Ceijlon](_hit_term=annotatedText%3Aplace%3A*&ner%3APlace&place%3AGLOB_800) [Coopman](ner%3APerson)',
    ];
    expect(placesInFragments(fragments)).toEqual([
      { id: 'GLOB_299', mentions: 2, spellings: ['Cochim', 'cochim'] },
      { id: 'GLOB_800', mentions: 1, spellings: ['Ceijlon'] },
    ]);
  });

  it('recognises admin-region and NR place ids', () => {
    expect(parseId('NEW_ADMIN_1076')?.kind).toBe('place');
    expect(parseId('NR_36')?.kind).toBe('place');
  });
});

describe('object indices', () => {
  it('finds records whose dates touch a period, also with only a begin or end', () => {
    const clause = JSON.stringify(periodClause(1700, 1710));
    expect(clause).toContain('"dateBegin":{"gte":"1700-01-01T00:00:00","lte":"1710-12-31T23:59:59"}');
    expect(clause).toContain('"minimum_should_match":1');
    expect(periodClause()).toBeNull();
  });

  it('reads the year span of a record', () => {
    expect(yearSpan({ dateBegin: ['1754-11-02T00:00:00', '1754-11-02T23:59:59'], dateEnd: ['1756-02-25T00:00:00'] })).toEqual({ from: 1754, to: 1756 });
    expect(yearSpan({ dateBegin: [], dateEnd: [] })).toEqual({ from: null, to: null });
  });
});

describe('locateInText', () => {
  it('finds a passage in the text of a document, tolerant of HTR noise, with its exact offsets', () => {
    const text = 'Specificatie van alle soodanige\ndranken als sub: dato ult:mo October';
    const found = locateInText(text, 'Specificatie van alle soodanige dranken')!;
    expect(text.slice(found.start, found.end)).toBe('Specificatie van alle soodanige\ndranken');
    expect(locateInText(text, 'van alle zoodanige dranken')).toMatchObject({ matchedWords: 3, quoteWords: 4 });
    expect(locateInText(text, 'geheel iets anders')).toBeNull();
  });
});

describe('provenance', () => {
  it('lists each caveat once', () => {
    expect(provenance([], [CAVEATS.regions, CAVEATS.htr, CAVEATS.regions]).caveats).toEqual([CAVEATS.regions, CAVEATS.htr]);
  });
});

describe('search on globalise.nl', () => {
  const carpenter = { field: 'profession', id: 'thesaurus:a9c41960-a8b5-4e96-95bb-68f8f22e35ef', label: 'ship carpenter' };
  const tree = (query: string) => parse(query).tree;

  it('writes a picked concept as the portal does', () => {
    const link = portalSearch({ tree: tree('(amsterdam apeldoorn)~5'), pills: [carpenter] });
    expect(link.url).toBe(
      'https://globalise.nl/search?q=%28amsterdam+apeldoorn%29%7E5+%40%7Bprofession%7Cthesaurus%253Aa9c41960-a8b5-4e96-95bb-68f8f22e35ef%7Cship%2520carpenter%7D',
    );
    expect(link.query).toBe('(amsterdam apeldoorn)~5 @{profession|thesaurus%3Aa9c41960-a8b5-4e96-95bb-68f8f22e35ef|ship%20carpenter}');
    expect(link.markdown).toBe(`[🔎 \`(amsterdam apeldoorn)~5\` 👤 profession: **ship carpenter**](${link.url})`);
  });

  it('is the query as it was searched, with the years and the tab', () => {
    expect(portalSearch({ tree: tree('a b OR c NOT (d e)') }).query).toBe('a (b OR c) NOT (d e)');
    expect(portalSearch({ tree: tree('peper OR peeper'), yearFrom: 1680, yearTo: 1690 }).query).toBe('(peper OR peeper) year:1680-1690');
    // Alternatives are written between brackets, as the portal writes an OR between other terms.
    const link = portalSearch({ tree: tree('zout'), pills: [[carpenter, { ...carpenter, label: 'carpenter' }]], tab: 'persons', text: 'Pieter Both' });
    expect(link.query).toMatch(/^zout \(@\{profession\|[^}]*\} OR @\{profession\|[^}]*\}\) Pieter Both$/);
    expect(link.url).toContain('&tab=persons');
  });

  it('says that the portal adds spelling variants to plain words, and only then', () => {
    expect(portalSearch({ tree: tree('zout') }).differences?.[0]).toMatch(/spelling variants/);
    expect(portalSearch({ tree: tree('"zout" place:batavia event:Arriving translation:(salt)') }).differences).toBeUndefined();
  });

  it('leaves a region out, and never leaves one term in a proximity group', () => {
    const link = portalSearch({ tree: tree('(within:"Kerala" peper)~10') });
    expect(link.query).toBe('peper');
    expect(link.not_in_link?.[0]).toMatch(/within:Kerala/);
    expect(portalSearch({ tree: tree('within:Kerala') }).url).toBe('https://globalise.nl/search');
    expect(portalSearch({ tree: tree('(within:Kerala peper event:Buying)~10 year:1700') }).query).toBe('(peper event:Buying)~10 year:1700');
  });

  it('escapes markdown in labels', () => {
    expect(queryMarkdown([{ pill: { field: 'place', id: 'place:X', label: 'a [b]_c' } }])).toBe('📍 place: **a \\[b\\]\\_c**');
    expect(encodePill({ field: 'person', id: 'person:Person_1', label: 'Jan|Coen' })).toBe('@{person|person%3APerson_1|Jan%7CCoen}');
  });
});

describe('reference data as context', () => {
  it('reads the definitions of a concept from its record: the English ones, each with its source', () => {
    const note = (from: string, source: string, reference: string, end: string) => `\n\n${from}:\n${source}: https://www.zotero.org/x\n${reference}: Vries, M. de. *WNT*.\nWNT: M034874\n${end}`;
    const record = [
      { '@language': 'en', '@value': `The official on board merchant ships [...].${note('Cited from', 'Source', 'Reference', '[Globalise translation]')}` },
      { '@language': 'nl', '@value': `Persoon die het kopen en verkopen als beroep uitoefent.${note('Geparafraseerd uit', 'Bron', 'Referentie', 'Geclassificeerd op: definitie')}` },
      { '@language': 'en', '@value': `Person who practices buying and selling as a profession, who trades.${note('Paraphrased from', 'Source', 'Reference', '[Globalise translation]')}` },
      { '@language': 'en', '@value': 'Classified on: (Primary) source classification' },
    ];
    const read = readDefinitions(record);
    expect(read).toEqual({
      definitionLanguage: 'en',
      definitions: [{ text: 'The official on board merchant ships [...].', source: 'Vries, M. de. *WNT*.' }, { text: 'Person who practices buying and selling as a profession, who trades.', source: 'Vries, M. de. *WNT*.' }],
    });
    // Every tool gives the first with its source, and says that there are more.
    expect(definitionFields(read)).toEqual({
      definition: 'The official on board merchant ships [...].',
      definition_from: 'Vries, M. de. *WNT*.',
      other_definitions: ['Person who practices buying and selling as a profession, who trades. (Vries, M. de. *WNT*.)'],
      definitions_in_all: 2,
    });
    expect(readDefinitions([record[1]])).toMatchObject({ definitionLanguage: 'nl', definitions: [{ text: 'Persoon die het kopen en verkopen als beroep uitoefent.' }] });
    expect(definitionFields(readDefinitions([record[1]]))).toMatchObject({ definition_language: 'nl' });
    expect(readDefinitions([{ '@language': 'en', '@value': 'A double rupee from Surat\n[Globalise definition]' }]).definitions).toEqual([{ text: 'A double rupee from Surat', source: 'Globalise' }]);
    expect(definitionFields(readDefinitions(undefined))).toEqual({ definition: null });
    expect(definitionFields(null).definition_note).toMatch(/could not be read/);
  });

  it('says how to search an organisation or a polity, by the number of documents linked to it', () => {
    // Most organisations and polities are linked nowhere: those by name.
    expect(linkedAdvice('group', 0)).toMatch(/no text is linked to this organisation.*organisation:"…"/);
    expect(linkedAdvice('polity', 0)).toMatch(/no text is linked to this polity.*organisation:"…" or place:"…"/);
    // A linked organisation is not a polity: not "few mentions are linked".
    expect(linkedAdvice('group', 217_937)).toMatch(/^not every mention of an organisation is linked/);
    expect(linkedAdvice('polity', 1168)).toMatch(/^few mentions of polities are linked/);
    // A number that could not be counted says nothing about the record itself.
    expect(linkedAdvice('group', null)).toBe(linkedAdvice('group', 1));
    expect(linkedAdvice('person', 0)).toBe('');
  });

  it('says of every search by id which records are linked least, in the same words', () => {
    expect(CAVEATS.links).toContain(LEAST_LINKED);
    expect(LEAST_LINKED).toMatch(/polities are rarely linked.*large organisations.*linked well.*most other organisations nowhere/);
    // As it was until the index was written again (13–17 December 2026): organisations hardly linked.
    for (const text of [...Object.values(TOPICS), SERVER_INSTRUCTIONS, ...Object.values(CAVEATS)]) expect(text).not.toMatch(/hardly linked|few (mentions|organisations)/i);
  });

  it('gives the page of a record', () => {
    expect(recordPage('thesaurus', 'thesaurus:45598da5-1a81-436e-939c-80f064ea0043')).toBe(
      'https://globalise.nl/hdl:20.500.14722/thesaurus:45598da5-1a81-436e-939c-80f064ea0043',
    );
  });
});

describe('the files of an inventory', () => {
  const D = 'https://id.globalise.nl/hdl:20.500.14722/inventory:2021.manifest/range/';
  const canvas = (n: string) => ({ id: `https://id.globalise.nl/hdl:20.500.14722/canvas:NL-HaNA_1.04.02_2021_${n}`, type: 'Canvas' });
  const meta = (label: string, value: string) => ({ label: { en: [label] }, value: { none: [value] } });
  const manifest = {
    structures: [
      {
        id: `${D}top`,
        type: 'Range',
        items: [
          { id: `${D}NL-HaNA_1.04.02_2021_0005-0005`, type: 'Range', label: { en: ['[Letter]'] }, metadata: [meta('Title', '[Letter]')], items: [canvas('0005')] },
          // Two items of the table of contents on the same scans: one document of the index.
          { id: `${D}NL-HaNA_1.04.02_2021_0642-0643`, type: 'Range', metadata: [meta('Title', 'Generale lijste'), meta('Date', '1725-12-31 / 1725-12-31')], items: [canvas('0642'), canvas('0643')] },
          {
            id: `${D}NL-HaNA_1.04.02_2021_0642-0643`,
            type: 'Range',
            metadata: [meta('Title', 'Idem der volkeren'), meta('Date', '1725-08-01 / 1725-08-31')],
            // A part inside a document is not a document of the index.
            items: [canvas('0642'), { id: `${D}NL-HaNA_1.04.02_2021_0642-0643/0643-0643`, type: 'Range', items: [canvas('0643')] }, canvas('0643')],
          },
        ],
      },
    ],
  };

  it('lists the top-level Ranges as documents, merging two items on the same scans', () => {
    expect(tableOfContents(manifest)).toEqual([
      { document_id: 'NL-HaNA_1.04.02_2021_0005-0005', scans: 1, entries: [{ title: '[Letter]', date: null }] },
      {
        document_id: 'NL-HaNA_1.04.02_2021_0642-0643',
        scans: 2,
        entries: [
          { title: 'Generale lijste', date: '1725-12-31' },
          { title: 'Idem der volkeren', date: '1725-08-01 / 1725-08-31' },
        ],
      },
    ]);
    expect(tableOfContents({})).toEqual([]);
  });

  it('reads the title and date of a document record', () => {
    const timespan = { begin_of_the_begin: '1725-08-31T00:00:00', end_of_the_end: '1725-08-31T23:59:59' };
    expect(documentTitleAndDate({ title: { type: 'Title', content: 'Idem der volkeren' }, produced_by: { timespan } })).toEqual({ title: 'Idem der volkeren', date: '1725-08-31' });
    expect(documentTitleAndDate({ title: { content: '[Unknown document]' }, produced_by: { timespan: null } })).toEqual({ title: '[Unknown document]', date: null });
  });

  it('places each inventory in the archive, in every series it is in', () => {
    const inventory = (n: string) => ({ id: `https://id.globalise.nl/hdl:20.500.14722/inventory:${n}`, type: 'CuratedHolding', identified_by: [{ type: 'Identifier', content: n }] });
    const set = {
      type: 'Set',
      member: [
        {
          type: 'Set',
          _label: '1.04.02 - Inventaris VOC',
          member: [
            { type: 'Set', _label: 'div.nrs.kopie-resoluties-van-gg - Kopie-resoluties', member: [inventory('1053'), inventory('1059')] },
            { type: 'Set', _label: '1053-1055 - Overgekomen brieven', member: [inventory('1053')] },
          ],
        },
      ],
    };
    const placements = archivePlacements(set);
    expect(placements.get('1053')).toEqual([
      { path: '1.04.02 - Inventaris VOC • div.nrs. Kopie-resoluties', series_inventories: 2, previous_inventory: null, next_inventory: '1059' },
      { path: '1.04.02 - Inventaris VOC • 1053-1055 - Overgekomen brieven', series_inventories: 1, previous_inventory: null, next_inventory: null },
    ]);
    expect(placements.get('1059')?.[0].previous_inventory).toBe('1053');
    expect(placements.has('4085')).toBe(false);
  });
});
