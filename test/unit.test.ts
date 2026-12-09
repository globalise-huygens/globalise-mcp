import { describe, expect, it } from 'vitest';
import { parseAnnotated, plainText, renderFragment, summariseEntities } from '../src/globalise/annotatedText.ts';
import { documentContainsScan, documentScanIds, esId, localId, parseId, viewerUrlForDocument, viewerUrlForScan, wayLeaves, wayLevels } from '../src/globalise/ids.ts';
import { periodClause, yearSpan } from '../src/globalise/records.ts';
import { viewerHitQuery, viewerSnippet } from '../src/globalise/annotatedText.ts';
import { buildDocumentQuery, buildHighlightQuery, buildTranslationHighlightQuery, collectChips, fieldsInTranslation, parse, searchesTranslation } from '../src/globalise/query.ts';
import { annotationToken, annotationTypesOf, countParts, hasPart, languageCode, languageName, settlementPlace } from '../src/globalise/documentFields.ts';
import { batchesThatFit } from '../src/globalise/es.ts';
import { bodyFits } from '../src/util/http.ts';
import { tallyFragments } from '../src/globalise/mentions.ts';
import { broaderChains, buildPlaceGraph, distanceKm, inBox, parsePoint, placesInFragments, regionOf, resolvePlace } from '../src/globalise/places.ts';
import { locateInText, locateQuote } from '../src/globalise/scan.ts';
import { RateLimiter } from '../src/util/rateLimit.ts';
import { CAVEATS, provenance } from '../src/tools/common.ts';
import { encodePill, portalSearch, queryMarkdown } from '../src/globalise/portalSearch.ts';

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
    'te [Amsterdam](_hit_term=placeId%3AGLOB2_937&type%3APlace&placeId%3AGLOB2_937) de [Coopman](type%3APerson&personId%3A45598da5-1a81-436e-939c-80f064ea0043) [Ioan Muis](type%3APerson) [getekend klavertje] [ƒ 156](type%3ADimension)';

  it('parses spans and keeps literal brackets', () => {
    const segments = parseAnnotated(sample);
    expect(plainText(segments)).toBe('te Amsterdam de Coopman Ioan Muis [getekend klavertje] ƒ 156');
  });

  it('renders hits and tags compactly', () => {
    expect(renderFragment(sample)).toBe(
      'te «[Amsterdam]{Place place:GLOB2_937}» de [Coopman]{Person role:45598da5-1a81-436e-939c-80f064ea0043} [Ioan Muis]{Person} [getekend klavertje] [ƒ 156]{Dimension}',
    );
  });

  it('summarises entities', () => {
    const summary = summariseEntities(parseAnnotated(sample));
    expect(summary.places).toEqual([{ placeId: 'GLOB2_937', surfaces: ['Amsterdam'], count: 1 }]);
    expect(summary.roles[0].conceptId).toBe('45598da5-1a81-436e-939c-80f064ea0043');
    expect(summary.personNames).toEqual([{ surface: 'Ioan Muis', count: 1 }]);
    expect(summary.annotationTypes.Person).toBe(2);
  });
});

describe('annotated text of the index of 9 December 2026 (a token per word)', () => {
  const words =
    'van [Cabo](ner%3APlace&placeId%3AGLOB_479) [de](ner%3APlace&placeId%3AGLOB_479) [goede](ner%3APlace&placeId%3AGLOB_479) [Hoop](ner%3APlace&placeId%3AGLOB_479) door [Jan](ner%3APerson) [de](ner%3APerson) [la](ner%3APerson) [fontaine](ner%3APerson) [vergadert](event%3ASocialRelationStatus) [bandanis](ner%3APersistentItem&ner%3APlace&placeId%3AGLOB2_899&eventClass%3AArriving)';

  it('merges the words of a name into one mention, and keeps tokens it does not know', () => {
    const segments = parseAnnotated(words);
    expect(plainText(segments)).toBe('van Cabo de goede Hoop door Jan de la fontaine vergadert bandanis');
    const summary = summariseEntities(segments);
    expect(summary.places).toEqual([
      { placeId: 'GLOB_479', surfaces: ['Cabo de goede Hoop'], count: 1 },
      { placeId: 'GLOB2_899', surfaces: ['bandanis'], count: 1 },
    ]);
    expect(summary.personNames).toEqual([{ surface: 'Jan de la fontaine', count: 1 }]);
    expect(summary.annotationTypes).toMatchObject({ Place: 2, Person: 1, SocialRelationStatus: 1, PersistentItem: 1 });
    expect(summary.otherTokens).toEqual({ 'eventClass:Arriving': 1 });
    expect(renderFragment(words)).toContain('[Cabo de goede Hoop]{Place place:GLOB_479}');
    expect(renderFragment(words)).toContain('[bandanis]{PersistentItem+Place place:GLOB2_899 eventClass:Arriving}');
  });

  it('counts a run of hits as one mention, also when a fragment boundary cuts it', () => {
    const hit = (word: string) => `[${word}](_hit_term=placeId%3AGLOB_479&ner%3APlace&placeId%3AGLOB_479)`;
    const tally = tallyFragments([
      `${hit('Cabo')} ${hit('de')} ${hit('goede')} ${hit('Hoop')}.`,
      `en raad van ${hit('Cabo')}`,
      `${hit('de')} ${hit('goede')} ${hit('hoop')} aan haar`,
      `naar ${hit('Caab')} gesonden`,
    ]);
    expect(tally.total).toBe(3);
    expect(tally.bySurface.get('cabo de goede hoop')).toBe(2);
  });

  it('gives a viewer query with the whole name, not its single words', () => {
    const fragment = 'van [Cabo](_hit_term=placeId%3AGLOB_479&ner%3APlace&placeId%3AGLOB_479) [de](_hit_term=placeId%3AGLOB_479&ner%3APlace&placeId%3AGLOB_479) [Hoop](_hit_term=placeId%3AGLOB_479&ner%3APlace&placeId%3AGLOB_479) gesonden';
    expect(viewerHitQuery([fragment])).toBe('"Cabo de Hoop"');
  });
});

describe('fields of the documents index', () => {
  it('writes annotation tokens and reads types, labels and categories', () => {
    expect(annotationToken('Place')).toBe('ner:Place');
    expect(annotationToken('Payment')).toBe('event:Payment');
    expect(annotationTypesOf('betaling')?.types).toEqual(['Payment']);
    expect(annotationTypesOf('Conflict & violence')?.types).toEqual(['Attack']);
    expect(annotationTypesOf('Movement & transport')?.types).toEqual(['Voyage', 'Move', 'PhysicalLocativeStatus']);
  });

  it('reads languages by name or code', () => {
    expect(languageCode('French')).toBe('fra');
    expect(languageCode('NLD')).toBe('nld');
    expect(languageName('nld')).toBe('Dutch');
  });

  it('splits joined settlements and counts each', () => {
    expect(countParts([{ value: 'Batavia', count: 10 }, { value: 'Batavia,Surat', count: 2 }, { value: 'Surat', count: 1 }])).toEqual([
      { value: 'Batavia', count: 12 },
      { value: 'Surat', count: 3 },
    ]);
    expect(JSON.stringify(hasPart('settlement', 'Surat'))).toContain('"*,Surat"');
    expect(settlementPlace('Batavia')).toBe('GLOB2_894_HUM_1');
  });

  it('splits requests to fit the search server', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `id-${i.toString(36)}-${(i * 7919).toString(16)}`);
    const batches = batchesThatFit(ids, (batch) => ({ terms: { annotatedText: batch.map((id) => `personId:${id}`) } }));
    expect(batches.flat()).toEqual(ids);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) expect(bodyFits(JSON.stringify({ terms: { annotatedText: batch.map((id) => `personId:${id}`) } }))).toBe(true);
  });
});

describe('query language', () => {
  it('searches annotation types, event categories and tokens as the index writes them', () => {
    const query = (q: string) => JSON.stringify(buildDocumentQuery(parse(q), []));
    expect(query('annotation:Place')).toContain('"term":{"annotatedText":"ner:Place"}');
    expect(query('annotation:payment')).toContain('"event:Payment"');
    expect(query('event:"Conflict & violence"')).toContain('"event:Attack"');
    expect(query('annotation:eventClass:Arriving')).toContain('"term":{"annotatedText":"eventClass:Arriving"}');
    expect(query('place:Batav*')).toContain('"span_containing"');
  });

  it('searches translation:( … ) in the translation, and marks it separately', () => {
    const tree = parse('nagelen translation:((pepper cloves)~5 OR nutmeg) place:GLOB2_894');
    expect(searchesTranslation(tree)).toBe(true);
    collectChips(tree).forEach((chip) => (chip.id = chip.value));
    expect(collectChips(tree).map((c) => c.fieldKey)).toEqual(['place']);
    const query = JSON.stringify(buildDocumentQuery(tree, []));
    expect(query).toContain('"span_term":{"translation":"pepper"}');
    expect(query).toContain('"default_field":"translation"');
    expect(query).toContain('"default_field":"annotatedText"');
    expect(JSON.stringify(buildHighlightQuery(tree, []))).not.toContain('translation');
    expect(JSON.stringify(buildTranslationHighlightQuery(tree))).toContain('"translation":"cloves"');
    expect(fieldsInTranslation(parse('translation:(pepper place:X)'))).toEqual(['place:X']);
    expect(JSON.stringify(buildDocumentQuery(parse('translation:*'), []))).toContain('"wildcard":{"translation":{"value":"*"}}');
  });

  it('finds a settlement in joined values, a language by name, a profession with the concepts below it', () => {
    const query = (q: string, ids?: string[]) => {
      const tree = parse(q);
      collectChips(tree).forEach((chip) => {
        chip.id = chip.value;
        if (ids) chip.ids = ids;
      });
      return JSON.stringify(buildDocumentQuery(tree, []));
    };
    expect(query('settlement:Jambi')).toContain('"*,Jambi,*"');
    expect(query('language:French')).toContain('"term":{"language":"fra"}');
    const profession = query('profession:A', ['A', 'B']);
    expect(profession).toContain('"terms":{"annotatedText":["personId:A","personId:B"]}');
    expect(profession).toContain('"professionIdPaths":"A"');
  });


  it('parses fields, booleans and proximity', () => {
    const tree = parse('(place:GLOB2_937 timmerman)~10 AND NOT peper year:1700-1710');
    expect(tree?.t).toBe('and');
    expect(collectChips(tree).map((c) => c.fieldKey)).toEqual(['place', 'year']);
  });

  it('compiles a place id to an annotation term inside span_near', () => {
    const tree = parse('(place:GLOB2_937 timmerman)~10');
    collectChips(tree).forEach((chip) => (chip.id = chip.value));
    const query = JSON.stringify(buildDocumentQuery(tree, []));
    expect(query).toContain('"span_near"');
    expect(query).toContain('"placeId:GLOB2_937"');
  });

  it('escapes Lucene syntax in abbreviations such as Comp:s', () => {
    const query = JSON.stringify(buildDocumentQuery(parse('Comp:s'), []));
    expect(query).toContain('Comp\\\\:s');
  });

  it('turns year ranges into overlapping date filters', () => {
    const query = JSON.stringify(buildDocumentQuery(parse('year:1700-1710'), []));
    expect(query).toContain('"dateBegin":{"lte":"1710-12-31"}');
    expect(query).toContain('"gte":"1700-01-01"');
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

  it('returns null when the passage is absent', () => {
    expect(locateQuote(words, 'peper en nagelen')).toBeNull();
  });
});

describe('mention counting', () => {
  it('counts highlighted spans by query term and by spelling', () => {
    const tally = tallyFragments([
      '[Caneel](_hit_term=annotatedText%3Acaneel*&type%3ADimension) en [caneelen](_hit_term=annotatedText%3Acaneel*)',
      '[voor de kamer](_hit_term=voor+de+kamer) te [Amsterdam](_hit_term=placeId%3AGLOB2_937&type%3APlace&placeId%3AGLOB2_937) [peper](type%3ADimension)',
    ]);
    expect(tally.total).toBe(4);
    expect(Object.fromEntries(tally.byTerm)).toEqual({ 'caneel*': 2, 'voor de kamer': 1, 'placeId:GLOB2_937': 1 });
    expect(tally.bySurface.get('caneel')).toBe(1);
    expect(tally.bySurface.get('caneelen')).toBe(1);
  });
});

describe('RateLimiter', () => {
  it('allows a burst, then asks to wait', () => {
    const limiter = new RateLimiter(2, 60_000);
    expect(limiter.take('a', 0)).toBe(0);
    expect(limiter.take('a', 0)).toBe(0);
    expect(limiter.take('a', 0)).toBeGreaterThan(0);
    expect(limiter.take('b', 0)).toBe(0);
    expect(limiter.take('a', 30_000)).toBe(0);
  });
});

describe('viewer highlighting', () => {
  const fragment =
    'atavia](type%3APlace) van de [Coopman](type%3APerson) gesonden naer [Amsterdam](_hit_term=placeId%3AGLOB2_937&type%3APlace&placeId%3AGLOB2_937) met het schip de [Peper](_hit_term=peper) ende andere goederen die men aldaer [verw';

  it('keeps the text of the document exactly in a snippet, line breaks included', () => {
    const snippet = viewerSnippet('de schepen\nnaer  [Amsterdam](_hit_term=amsterdam&type%3APlace) gesonden')!;
    expect(snippet).toBe('de schepen\nnaer  Amsterdam gesonden');
  });

  it('builds q from the matched words and a short snippet around the first hit', () => {
    expect(viewerHitQuery([fragment, '[peper](_hit_term=peper)'])).toBe('"Amsterdam" OR "Peper"');
    const snippet = viewerSnippet(fragment)!;
    expect(snippet).toContain('Amsterdam');
    expect(snippet).not.toMatch(/[[\]()]/);
    expect(snippet.length).toBeLessThan(100);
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

  it('compiles within: to a terms clause, and to span_or inside proximity', () => {
    const tree = parse('(within:Kerala peper)~10 within:Kerala');
    for (const chip of collectChips(tree)) chip.ids = ['CITY', 'FORT'];
    const query = JSON.stringify(buildDocumentQuery(tree, []));
    expect(query).toContain('"terms":{"annotatedText":["placeId:CITY","placeId:FORT"]}');
    expect(query).toContain('"span_or":{"clauses":[{"span_term":{"annotatedText":"placeId:CITY"}}');
  });

  it('reads linked places and their spellings from highlight fragments', () => {
    const fragments = [
      'van [Cochim](_hit_term=annotatedText%3AplaceId%3A*&type%3APlace&placeId%3AGLOB_299) na',
      'tot [cochim](_hit_term=annotatedText%3AplaceId%3A*&type%3APlace&placeId%3AGLOB_299) en',
      '[Ceijlon](_hit_term=annotatedText%3AplaceId%3A*&type%3APlace&placeId%3AGLOB_800) [Coopman](type%3APerson)',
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

  it('writes a picked concept as the portal does', async () => {
    const link = await portalSearch({ tree: parse('(amsterdam apeldoorn)~5'), pills: [carpenter] });
    expect(link.url).toBe(
      'https://globalise.nl/search?q=%28amsterdam+apeldoorn%29%7E5+%40%7Bprofession%7Cthesaurus%253Aa9c41960-a8b5-4e96-95bb-68f8f22e35ef%7Cship%2520carpenter%7D',
    );
    expect(link.query).toBe('(amsterdam apeldoorn)~5 @{profession|thesaurus%3Aa9c41960-a8b5-4e96-95bb-68f8f22e35ef|ship%20carpenter}');
    expect(link.markdown).toBe(`[🔎 \`(amsterdam apeldoorn)~5\` 👤 profession: **ship carpenter**](${link.url})`);
  });

  it('keeps the meaning of OR, where the portal binds a space more loosely', async () => {
    expect((await portalSearch({ tree: parse('a b OR c NOT (d e)') })).query).toBe('a AND b OR c AND NOT (d e)');
    expect((await portalSearch({ tree: parse('peper OR peeper'), yearFrom: 1680, yearTo: 1690 })).query).toBe('(peper OR peeper) year:1680-1690');
  });

  it('maps annotation types and alternatives, and says what it leaves out', async () => {
    expect((await portalSearch({ tree: parse('annotation:Payment annotation:Person') })).query).toBe('event:Payment person:*');
    const link = await portalSearch({ tree: parse('annotation:Dimension zout'), pills: [[carpenter, { ...carpenter, label: 'carpenter' }]], tab: 'persons' });
    expect(link.query).toContain('zout (@{profession|');
    expect(link.url).toContain('&tab=persons');
    expect(link.not_in_link?.[0]).toMatch(/annotation:Dimension/);
    expect(link.differences?.[0]).toMatch(/spelling variants/);
  });

  it('writes the translation, languages and tokens as the portal reads them', async () => {
    expect((await portalSearch({ tree: parse('translation:((pepper cloves)~5) nagelen') })).query).toBe('translation:((pepper cloves)~5) nagelen');
    expect((await portalSearch({ tree: parse('language:fra') })).query).toBe('language:French');
    const link = await portalSearch({ tree: parse('annotation:eventClass:Arriving schip') });
    expect(link.query).toBe('schip');
    expect(link.not_in_link?.[0]).toMatch(/eventClass/);
  });

  it('never leaves one term in a proximity group', async () => {
    const link = await portalSearch({ tree: parse('(within:"Kerala" peper)~10') });
    expect(link.query).toBe('peper');
    expect(link.not_in_link?.some((n) => /proximity/.test(n))).toBe(true);
  });

  it('escapes markdown in labels', () => {
    expect(queryMarkdown([{ pill: { field: 'place', id: 'place:X', label: 'a [b]_c' } }])).toBe('📍 place: **a \\[b\\]\\_c**');
    expect(encodePill({ field: 'person', id: 'person:Person_1', label: 'Jan|Coen' })).toBe('@{person|person%3APerson_1|Jan%7CCoen}');
  });
});
