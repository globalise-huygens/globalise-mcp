// Parity with the search page of the portal, against the live index. Run with: pnpm parity
// (scripts/parity.config.ts reads the portal's parser, compiler and MANUAL.md from its repository).
//
//   1. The example queries of the portal's MANUAL.md (the tables with a column "Found" under
//      "Query language") find the number of documents that the manual gives.
//   2. Every query is compiled to the same Elasticsearch query as the portal compiles the search
//      link of that query to: what search_on_globalise_nl opens is the search that was run. The
//      public portal can be on another index, so the queries are compared, not only the counts.
//   3. What the portal refuses ("Mistakes in a query"), this server refuses too.
//
// For a next index: GLOBALISE_DOCUMENTS_INDEX=<index> pnpm parity, once the portal has counted its
// manual on that index.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { compile, lookupKey, type Query, type Resolved } from '../src/globalise/compile.ts';
import { esSearch } from '../src/globalise/es.ts';
import { resolveQuery, withNames, type RecordNames } from '../src/globalise/lookup.ts';
import { portalSearch } from '../src/globalise/portalSearch.ts';
import { leaves, parse, toQuery, type Node } from '../src/globalise/query.ts';
import { withVariants } from '../src/globalise/variants.ts';
import { treeOfArgs, type DocumentFilterArgs } from '../src/tools/documentFilters.ts';

const dir = process.env.PARITY_PORTAL_DIR!;

interface PortalParsed {
  query: unknown;
  diagnostics: Array<{ severity: 'error' | 'warning'; message: string }>;
}
interface Portal {
  parseSearchQuery(source: string): PortalParsed;
  compileQuery(query: unknown, options: { resolved?: unknown; expansions?: Record<string, string[]> }): unknown;
  /** Why the portal does not search a query: what its parser can't read, and what the documents can't search. */
  getQueryErrors(source: string): Array<{ message: string }>;
  printQuery(query: unknown): string;
}
const portal = (await import(/* @vite-ignore */ join(dir, 'portal.ts'))) as Portal;
const manual = readFileSync(join(dir, 'MANUAL.md'), 'utf8');

console.log(`Portal: ${process.env.PARITY_PORTAL_REF}. Index: ${config.documentsIndex} at ${config.searchBase}.`);

// --- The manual ---------------------------------------------------------------------------

const cellsOf = (line: string) => line.split('|').slice(1, -1).map((cell) => cell.trim());
const queriesIn = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

/**
 * The rows of the tables with a column "Found", as the portal's manual.live.spec.ts reads them:
 * queries with " · " between them each have their number, the alternatives of a row ("`a` or `b`")
 * find the same.
 */
function countedExamples(): Array<{ query: string; found: number }> {
  const out: Array<{ query: string; found: number }> = [];
  let inTable = false;
  for (const line of manual.split('\n')) {
    if (!line.startsWith('|')) {
      inTable = false;
      continue;
    }
    const cells = cellsOf(line);
    if (cells.at(-1) === 'Found') inTable = true;
    else if (inTable && !/^-+$/.test(cells[0])) {
      const numbers = cells.at(-1)!.split(' · ').map((text) => Number(text.replace(/,/g, '')));
      const parts = cells[0].split(' · ');
      // A number per query, or one number for every way of writing the row.
      if (numbers.length === parts.length) parts.forEach((part, at) => queriesIn(part).slice(0, 1).forEach((query) => out.push({ query, found: numbers[at] })));
      else queriesIn(cells[0]).forEach((query) => out.push({ query, found: numbers[0] }));
    }
  }
  return out;
}

/** The queries of the table "Mistakes in a query": what a user writes wrong, or nearly. */
function mistakes(): string[] {
  const out: string[] = [];
  let inTable = false;
  for (const line of manual.split('\n')) {
    if (!line.startsWith('|')) {
      inTable = false;
      continue;
    }
    const cells = cellsOf(line);
    if (cells[0] === 'You write') inTable = true;
    else if (inTable && !/^-+$/.test(cells[0])) out.push(...queriesIn(cells[0]));
  }
  return out;
}

// --- Both sides ---------------------------------------------------------------------------

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** What was looked up for a query, as the portal's compiler takes it (indices/resolvedQuery.ts). */
const toPortalResolved = (resolved: Resolved) => ({
  concepts: Object.fromEntries(resolved.concepts),
  names: {},
  records: Object.fromEntries([...resolved.records].map(([key, ids]) => [key, ids.map((id) => ({ id: `polity:${id}`, localId: id, identifiers: [] }))])),
  values: {},
});

interface Read {
  /** The query as the search link holds it: every id a pill, without regions. */
  link: string;
  tree: Node | null;
  resolved: Resolved;
  compiled: Query;
}

/** A query as this server reads, looks up and compiles it. Throws for a query that it refuses. */
async function read(query: string): Promise<Read> {
  const { tree, resolved } = await resolveQuery(parse(query).tree);
  return { link: portalSearch({ tree }).query, tree, resolved, compiled: compile(tree, resolved) };
}

/** The Elasticsearch query that the portal compiles a search link to, with the same lookups. */
function portalCompiled({ link, resolved }: Read, expansions?: Record<string, string[]>): unknown {
  const errors = portal.getQueryErrors(link);
  const { query } = portal.parseSearchQuery(link);
  if (errors.length || !query) throw new Error(`The portal does not search the link ${link}: ${errors.map(({ message }) => message).join(' ')}`);
  // The link reads on the portal as the portal itself writes that query.
  expect(portal.printQuery(query)).toBe(link);
  return plain(portal.compileQuery(query, { resolved: toPortalResolved(resolved), expansions }));
}

async function count(query: Query): Promise<number> {
  const response = await esSearch('documents', { size: 0, track_total_hits: true, query });
  return response.hits.total.value;
}

// --- The checks ---------------------------------------------------------------------------

/** The earlier way of writing of the portal, which this server refuses with what to write now. */
const isEarlier = (query: string) => /^(near|containing|notcontaining)\(|(^|[\s(])(type|placeId|personId):/.test(query);

const examples = countedExamples();

// Queries next to those of the manual: every field with an id, the values between brackets, what
// can stand around NOT IN, and escapes. The ids are records and concepts of the reference data.
const MORE = [
  'person:Person_26454', 'place:GLOB2_894', 'origin:GLOB_828', 'ship:gzm_ship0511', 'organisation:ORG_1', 'polity:Polity_96',
  'profession:a9c41960-a8b5-4e96-95bb-68f8f22e35ef', 'concept:a9c41960-a8b5-4e96-95bb-68f8f22e35ef', 'doctype:letter year:1700',
  '(person:Person_26454 event:Arriving)~10', '(place:GLOB2_894 timmerman)~10', 'place:(GLOB2_894 OR batavia)', 'person:(jan pietersz)',
  'person:(jan OR pietersz) ship:"de liefde"', '(person:(jan pietersz) batavia)~5', 'person:swaerd*', 'person:sw?erdecroon', 'place:bata~1',
  'profession:koop*', 'profession:(koopman OR soldaat)', 'commodity:witte', 'status:(slaaf NOT vrijburger)', 'polity:Matar*',
  'polity:(Mataram OR Bantam)', 'event:(Arriving OR Leaving)', 'event:aankomst', 'event:"Being at a place"',
  'batavia NOT IN place:*', 'batavia NOT IN place:GLOB2_894', '(batavia OR jakatra) NOT IN place', 'koopman NOT IN profession', 'slaaf NOT IN status:slaaf',
  '(batavia NOT IN place schip)~10', 'peper NOT (nagelen OR foelie)', 'a AND b OR c', 'NOT paard', 'paard NOT (zadel toom)',
  'settlement:(Ternate OR Ambon)', 'settlement:b*n', 'settlement:"Kaap de Goede Hoop"', 'language:Fren*', 'language:(French OR Latin)', 'inventory:10*',
  'archive:dam', 'title:(missive OR brief)', 'title:"generale missive"', 'title:*', 'year:1680', 'year:*', 'language:*', 'inventory:*',
  'translation:(pepper OR cloves)', 'translation:"spice trade"', 'translation:(pepper* NOT cloves)', 'translation:*',
  'person:* ship:*', 'profession:* commodity:*', 'attribute:* identity:* status:* shiptype:* document:* organisation:* origin:*',
  '"wilde paarden"~2', 'slav*', '*slav', 'sl?ven', 'paerd~', 'paerd~2', '/bata[vf]ia/', 'Comp:s', 'gouverneur-generaal', 'peper - nagelen', '(peper - nagelen)~3',
  'paard\\:zadel', '"een \\"quote\\""', 'p\\*ard', '1680-1690', 'ƒ 100',
];

describe('the examples of the manual', () => {
  it('has examples with a number', () => expect(examples.length).toBeGreaterThan(55));

  it.each(examples.filter(({ query }) => !isEarlier(query)))('$query finds $found documents', async ({ query, found }) => {
    expect(await count((await read(query)).compiled)).toBe(found);
  });

  it.each(examples.filter(({ query }) => isEarlier(query)))('$query (the earlier way of writing) is refused with what to write', ({ query }) => {
    expect(() => parse(query)).toThrow(/write|Write/);
  });
});

describe('compiled as the portal compiles the search link', () => {
  const queries = [...new Set([...examples.map(({ query }) => query).filter((query) => !isEarlier(query)), ...MORE])];

  it.each(queries)('%s', async (query) => {
    const mine = await read(query);
    expect(plain(mine.compiled)).toEqual(portalCompiled(mine));
  });

  // The parameters of a search are fields of its query: the link has them, and compiles to the same.
  it.each<[string, DocumentFilterArgs]>([
    ['entities', { entities: ['GLOB2_894', 'Person_26454', 'ORG_1', 'Polity_96', 'a9c41960-a8b5-4e96-95bb-68f8f22e35ef'] }],
    ['settlement, language, inventory', { query: 'peper OR nagelen', settlement: 'Batavia, Surat', language: 'French', inventory: '1968' }],
    ['document_type and years', { query: '(paard zadel)~5', document_type: 'letter', year_from: 1700, year_to: 1710 }],
  ])('the parameters: %s', async (_name, args) => {
    const { tree, resolved } = await resolveQuery(treeOfArgs(args).tree);
    const mine = { link: portalSearch({ tree }).query, tree, resolved, compiled: compile(tree, resolved) };
    expect(plain(mine.compiled)).toEqual(portalCompiled(mine));
  });

  // A record with its names (match_records: links_and_names) is a query that the portal reads as well.
  it.each(['person:Person_26454', '(person:Person_26454 event:Arriving)~10', 'place:(GLOB2_894 OR bantam)', 'polity:Polity_96 year:1700'])('%s, with the names of the record', async (query) => {
    const { tree, resolved } = await resolveQuery(parse(query).tree);
    const names = new Map<string, RecordNames>();
    for (const { node } of leaves(tree)) {
      if (node.type === 'entity') names.set(lookupKey(node.field, node), { field: node.field, id: node.id, label: node.label, recorded: ['Jan Coen', 'Mataram'], linkedSpellings: ['ian coen', "d'E. Comp:"], otherLinkedSpellings: [] });
    }
    const named = withNames(tree!, names);
    const mine = { link: portalSearch({ tree: named }).query, tree: named, resolved, compiled: compile(named, resolved) };
    expect(mine.link).toContain('Jan Coen');
    expect(plain(mine.compiled)).toEqual(portalCompiled(mine));
  });

  it.each(['paard zadel', '(paard OR ezel zadel)~5', 'paard NOT zadel', '"paard" paard person:paard translation:(paard)', 'paard NOT IN place'])('%s, with spelling variants', async (query) => {
    const variants = { paard: ['paerd', 'peerd'], zadel: ['sadel'] };
    const mine = await read(query);
    const compiled = compile(withVariants(mine.tree!, new Map(Object.entries(variants))), mine.resolved);
    expect(plain(compiled)).toEqual(portalCompiled(mine, variants));
  });
});

describe('refused when the portal refuses', () => {
  const queries = [...new Set([...mistakes(), ...MORE])].filter((query) => !isEarlier(query));

  it.each(queries)('%s', (query) => {
    let refused: string | null = null;
    try {
      parse(query);
    } catch (error) {
      refused = error instanceof Error ? error.message : String(error);
    }
    const errors = portal.getQueryErrors(query).map(({ message }) => message);
    expect(refused ?? 'searched here').toBe(errors.length ? refused ?? `refused by the portal: ${errors.join(' ')}` : 'searched here');
  });
});

// --- Random queries -----------------------------------------------------------------------

// Words, operators, fields and signs of the query language, put together at random: what a user
// can mistype. The same queries every run.
const PIECES = [
  'paard', 'zadel', 'Batavia', '1680', 'a-b', 'ƒ', 'or', 'not', 'IN', 'AND', 'OR', 'NOT', 'NOT IN', 'slav*', '*paard*', 'p?ard', '*', '??',
  'person:', 'place:', 'profession:', 'event:', 'event:Arriving', 'title:', 'year:', 'year:1700', 'year:1700-1710', 'settlement:', 'translation:', 'doctype:', 'polity:',
  'concept:', 'origin:', 'language:', 'inventory:', 'archive:', 'ship:', 'foo:', 'Comp:s',
  '(', ')', '"', '"wilde paarden"', '/', '/pa+rd/', '/.*/', '~', '~2', '~5', '~1001', '^2', '^', ',', '-', '+', '@', '\\', '\\:', ':', '[', ']', '{', '}',
  '@{place|place%3AGLOB2_894|Batavia}', '@{event|x|Arriving}', '@{foo|x|Bar}', '@{profession|thesaurus%3Aabc|koopman}', '@{title|x|Missive}',
  ' ', ' ', ' ', ' ',
];

function randomQueries(count: number, seed = 1): string[] {
  let a = seed;
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(random() * 7) }, () => PIECES[Math.floor(random() * PIECES.length)]).join(random() < 0.5 ? '' : ' '));
}

describe('random queries', () => {
  it('are refused with a sentence or searched, and what is searched is what its link searches on the portal', () => {
    const differences: string[] = [];
    let searched = 0;
    let refusedHere = 0;
    let refusedThere = 0;
    for (const query of randomQueries(5000)) {
      let tree: Node | null;
      try {
        tree = parse(query).tree;
      } catch (error) {
        // An error says what to write: a sentence, not a failure of the parser itself.
        if (!(error instanceof Error) || !/[.…)]$/.test(error.message) || /undefined|null|\[object/.test(error.message)) differences.push(`${query}: no helpful error: ${String(error)}`);
        refusedHere += 1;
        if (!portal.getQueryErrors(query).length) refusedThere -= 1;
        continue;
      }
      if (portal.getQueryErrors(query).length) refusedThere += 1;
      if (!tree) continue;
      searched += 1;
      const link = toQuery(tree);
      if (JSON.stringify(parse(link).tree) !== JSON.stringify(tree)) differences.push(`${query}: written as ${link}, which reads differently here`);
      const errors = portal.getQueryErrors(link);
      const read = portal.parseSearchQuery(link).query;
      if (errors.length || !read) differences.push(`${query}: the portal does not search its link ${link}: ${errors.map(({ message }) => message).join(' ')}`);
      else if (JSON.stringify(plain(compile(tree))) !== JSON.stringify(plain(portal.compileQuery(read, {})))) differences.push(`${query}: its link ${link} compiles differently on the portal`);
    }
    console.log(`Random queries: ${searched} searched, ${refusedHere} refused here; the portal refuses ${Math.abs(refusedThere)} ${refusedThere < 0 ? 'fewer' : 'more'} of them (it reads on after some signs that are refused here).`);
    expect(differences).toEqual([]);
    expect(searched).toBeGreaterThan(500);
  });
});
