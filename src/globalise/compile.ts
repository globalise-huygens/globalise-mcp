// A query tree as an Elasticsearch query on the documents index. A port of
// packages/search/src/indices/documents/compileQuery.server.ts of globalise-research-portal-experimental
// (with indices/queryParts.ts and indices/pills.ts): the same tree gives the same query, so that a
// search finds here what its link finds on globalise.nl/search. `pnpm parity` compares the two.
// Spelling variants are no part of the compiler here: they are written into the tree (variants.ts).
//
// The text and its annotations are one field: an annotation is a token at the position of each of
// its words (documentFields.ts). So "inside a mention", "near" and NOT IN are `intervals` queries
// on that field. The highlighter marks what the query itself asks for in the text: no separate
// highlight query is needed.

import {
  anyTokens,
  classToken,
  conceptToken,
  DATE_BEGIN,
  DATE_END,
  escapeWildcard,
  fieldOf,
  findEventToken,
  hasPart,
  languageCode,
  languageCodes,
  linkToken,
  RECORD_LINKS,
  TEXT_FIELD,
  TRANSLATION_FIELD,
  type EntityClass,
  type FieldSearch,
  type RecordLink,
} from './documentFields.ts';
import type { EntityKind } from './ids.ts';
import { prefixOf, type Node, type Text } from './query.ts';

export type Query = Record<string, unknown>;
type Interval = Record<string, unknown>;
type Entity = Extract<Node, { type: 'entity' }>;
/** The value of a field: words as they are typed, or a picked record. */
type Value = Text | Entity;

/** What the values of a query refer to in the reference data, looked up before compiling (lookup.ts). */
export interface Resolved {
  /** Per concept value: the concepts it names, and those with every concept below them. */
  concepts: Map<string, { ids: string[]; withNarrower: string[] }>;
  /** Per typed name of a field of links (polity:Mataram): the ids of the records with that name. */
  records: Map<string, string[]>;
  /** Per region (within:Kerala): the ids of the places in it. */
  regions: Map<string, string[]>;
}

export const nothingResolved = (): Resolved => ({ concepts: new Map(), records: new Map(), regions: new Map() });

/** The key under which what was looked up for a value is kept. */
export const lookupKey = (field: string, value: Value): string =>
  value.type === 'entity' ? `${field}|record|${value.id}` : `${field}|text|${value.value.toLowerCase()}`;

/** The id of a record as the text has it: place:GLOB2_894 is GLOB2_894. */
export const localIdOf = (id: string): string => id.slice(id.indexOf(':') + 1);

/** A picked record that is none of ours (a GeoNames place) is linked nowhere in the text. */
const isOwnRecord = (id: string): boolean => !id.includes('://');

// --- Parts of a query ---------------------------------------------------------------------

const NO_MATCH: Query = { match_none: {} };

export function oneOf(queries: Query[]): Query {
  if (!queries.length) return NO_MATCH;
  return queries.length === 1 ? queries[0] : { bool: { should: queries, minimum_should_match: 1 } };
}

export const tokenTerm = (token: string): Query => ({ term: { [TEXT_FIELD]: { value: token } } });

// The highlighter joins the values of one `terms` query into one term, which the index refuses
// above 32,766 bytes: the search finds its documents and their snippets fail.
const MAX_TERMS_BYTES = 30_000;

/** Any of these tokens in the text: `terms` queries of at most MAX_TERMS_BYTES each. */
export function anyToken(tokens: readonly string[]): Query {
  const parts: string[][] = [];
  let size = 0;
  for (const token of tokens) {
    const bytes = Buffer.byteLength(token) + 1;
    if (!parts.length || size + bytes > MAX_TERMS_BYTES) {
      parts.push([]);
      size = 0;
    }
    parts.at(-1)!.push(token);
    size += bytes;
  }
  return oneOf(parts.map((part) => ({ terms: { [TEXT_FIELD]: part } })));
}

/** What has dates that overlap the years. */
export function overlapsYears(from?: number, to?: number): Query | null {
  if (from === undefined && to === undefined) return null;
  const year = (value: number) => String(value).padStart(4, '0');
  return {
    bool: {
      filter: [
        ...(to !== undefined ? [{ range: { [DATE_BEGIN]: { lte: `${year(to)}-12-31` } } }] : []),
        ...(from !== undefined ? [{ range: { [DATE_END]: { gte: `${year(from)}-01-01` } } }] : []),
      ],
    },
  };
}

/** Finds the same, but the index marks nothing for it: it marks what a query asks for, not what it excludes. */
const unmarked = (query: Query): Query => ({ bool: { must_not: [{ bool: { must_not: [query] } }] } });

/** A term of only punctuation (`peper - nagelen`) is no word in the index. */
const hasWords = (node: Node): boolean => node.type !== 'term' || /[\p{L}\p{N}]/u.test(node.value);

// The index holds its words in small letters, and a pattern is not analysed. A regular expression
// keeps what follows a `\`: `\S` is not `\s`.
const lower = (value: string) => value.toLowerCase();
const lowerPattern = (pattern: string) => pattern.replace(/\\.|[^\\]+/gs, (part) => (part.startsWith('\\') ? part : lower(part)));

// An annotation token is one exact token in the text.
const token = (value: string): Interval => ({ match: { query: value, analyzer: 'keyword' } });
// A token that no text has.
const NOWHERE = token('ner:');

function anyOf(intervals: Interval[]): Interval {
  if (!intervals.length) return NOWHERE;
  return intervals.length === 1 ? intervals[0] : { any_of: { intervals } };
}

// Every word, in order, with nothing in between; with a slop that far apart, in any order.
const phrase = (value: string, slop?: number): Interval => ({ match: { query: value, max_gaps: slop ?? 0, ordered: slop === undefined } });
const inside = (clause: Interval, container: Interval): Interval => ({ all_of: { intervals: [clause], filter: { overlapping: container } } });
const outside = (clause: Interval, container: Interval): Interval => ({ all_of: { intervals: [clause], filter: { not_overlapping: container } } });
const classTokens = (classes: readonly EntityClass[]): Interval => anyOf(classes.map(classToken).map(token));

// The value of a field when it is a single word, phrase, wildcard or picked record. A word with
// a `~` and a regular expression are no value: the parser refuses them where a value is looked up.
const isValue = (node: Node): node is Value => ['term', 'phrase', 'wildcard', 'entity'].includes(node.type);
const textOf = (value: Value): string => (value.type === 'entity' ? value.label : value.value);
const patternOf = (value: Value): string | undefined => (value.type === 'wildcard' ? value.value : undefined);

/** A word with a wildcard in a text field: the start of a word (`slav*`) as a prefix, anything else as a pattern. */
function wildcardQuery(field: string, pattern: string): Query {
  const prefix = prefixOf(pattern);
  return prefix !== null ? { prefix: { [field]: { value: lower(prefix) } } } : { wildcard: { [field]: { value: lower(pattern) } } };
}
function wildcardInterval(pattern: string): Interval {
  const prefix = prefixOf(pattern);
  return prefix !== null ? { prefix: { prefix: lower(prefix) } } : { wildcard: { pattern: lower(pattern) } };
}

/** A field over the parts of its value: `settlement:(Ternate OR Ambon)` is either settlement. */
function distribute(clause: Node, toQuery: (value: Value) => Query): Query {
  switch (clause.type) {
    case 'and':
      return { bool: { must: clause.clauses.map((part) => distribute(part, toQuery)) } };
    case 'or':
      return oneOf(clause.clauses.map((part) => distribute(part, toQuery)));
    case 'not':
      return { bool: { must_not: [distribute(clause.clause, toQuery)] } };
    default:
      return isValue(clause) ? toQuery(clause) : NO_MATCH;
  }
}

// The values in the value of a field, where each of them is enough.
function values(clause: Node): Value[] {
  if (clause.type === 'and' || clause.type === 'or') return clause.clauses.flatMap(values);
  return isValue(clause) ? [clause] : [];
}

// --- The compiler -------------------------------------------------------------------------

class Compiler {
  private readonly resolved: Resolved;

  constructor(resolved: Resolved) {
    this.resolved = resolved;
  }

  /** A part of the query in a text field: the transcription, or the translation or the title for what is inside their brackets. */
  query(node: Node, field: string): Query {
    switch (node.type) {
      case 'and': {
        const clauses = node.clauses.filter(hasWords);
        return clauses.length ? { bool: { must: clauses.map((clause) => this.query(clause, field)) } } : NO_MATCH;
      }
      case 'or':
        return oneOf(node.clauses.map((clause) => this.query(clause, field)));
      case 'not':
        return { bool: { must_not: [this.query(node.clause, field)] } };
      // As a phrase: the index splits a word at a hyphen or another sign (gouverneur-generaal).
      case 'term':
        return { match_phrase: { [field]: { query: node.value } } };
      case 'phrase':
        return { match_phrase: { [field]: { query: node.value, ...(node.slop !== undefined ? { slop: node.slop } : {}) } } };
      case 'wildcard':
        return wildcardQuery(field, node.value);
      case 'fuzzy':
        return { fuzzy: { [field]: { value: lower(node.value), ...(node.distance !== undefined ? { fuzziness: node.distance } : {}) } } };
      case 'regex':
        return { regexp: { [field]: { value: lowerPattern(node.value) } } };
      // A field between the brackets of title:( … ) or translation:( … ) is refused by the parser.
      case 'field':
        return field === TEXT_FIELD ? this.fieldQuery(node.field, node.clause) : NO_MATCH;
      case 'entity':
        return this.pickedQuery(node);
      case 'any':
        return this.anyQuery(node.field);
      case 'year':
        return overlapsYears(node.from, node.to)!;
      case 'proximity':
        return { intervals: { [field]: this.interval(node) } };
      case 'not-in':
        return { intervals: { [TEXT_FIELD]: this.interval(node) } };
    }
  }

  /** A part of the query as positions in the text, to be near other parts or inside an annotation. */
  private interval(node: Node): Interval {
    switch (node.type) {
      case 'term':
        return phrase(node.value);
      case 'phrase':
        return phrase(node.value, node.slop);
      case 'wildcard':
        return wildcardInterval(node.value);
      case 'fuzzy':
        return { fuzzy: { term: lower(node.value), fuzziness: node.distance ?? 'AUTO' } };
      case 'regex':
        return { regexp: { pattern: lowerPattern(node.value) } };
      case 'or':
        return anyOf(node.clauses.map((clause) => this.interval(clause)));
      case 'and': {
        const clauses = node.clauses.filter(hasWords);
        return clauses.length ? { all_of: { intervals: clauses.map((clause) => this.interval(clause)), ordered: false } } : NOWHERE;
      }
      case 'proximity': {
        const clauses = node.clauses.filter(hasWords).flatMap((clause) => this.eachMention(clause)).map((clause) => this.interval(clause));
        return clauses.length > 1 ? { all_of: { intervals: clauses, max_gaps: node.distance, ordered: false } } : anyOf(clauses);
      }
      case 'field':
        return this.fieldInterval(node.field, node.clause);
      case 'entity':
        return this.pickedInterval(node);
      case 'any':
        return anyOf(anyTokens(fieldOf(node.field).search).map(token));
      case 'not-in':
        return outside(this.interval(node.clause), this.interval(node.container));
      default:
        // `not` and `year` are refused by the parser inside ( … )~N.
        return NOWHERE;
    }
  }

  // Words of a name that all have to be found are a mention each. Near other things
  // (`(person:(jan pietersz) batavia)~5`) each of them is near.
  private eachMention(clause: Node): Node[] {
    if (clause.type !== 'field' || clause.clause.type !== 'and' || fieldOf(clause.field).search.by !== 'mention') return [clause];
    return clause.clause.clauses.filter(hasWords).flatMap((part) => this.eachMention({ ...clause, clause: part }));
  }

  private fieldQuery(name: string, clause: Node): Query {
    const { search } = fieldOf(name);
    switch (search.by) {
      // Words that all have to be found are each a mention of their own: the text has no mark for
      // where a mention starts and ends, so "in one mention" can't be asked.
      case 'mention': {
        if (clause.type !== 'and') return { intervals: { [TEXT_FIELD]: this.fieldInterval(name, clause) } };
        const parts = clause.clauses.filter(hasWords);
        return parts.length ? { bool: { must: parts.map((part) => this.fieldQuery(name, part)) } } : NO_MATCH;
      }
      case 'link':
        return { intervals: { [TEXT_FIELD]: this.fieldInterval(name, clause) } };
      case 'concept':
        return distribute(clause, (value) => this.conceptQuery(name, search, value));
      case 'event':
        return distribute(clause, (value) => oneOf(eventTokens(value).map(tokenTerm)));
      case 'text':
        return this.query(clause, search.field);
      case 'keyword':
        return distribute(clause, (value) => keywordQuery(search, value));
      case 'translation':
        return this.query(clause, TRANSLATION_FIELD);
      // Not in the portal: any place of a region. As one `terms` query: a region has up to thousands of places.
      case 'region':
        return distribute(clause, (value) => anyToken(this.regionTokens(name, value)));
      // `year:` is a node of its own.
      case 'years':
        return NO_MATCH;
    }
  }

  /** A picked record or concept: documents with it. */
  private pickedQuery(record: Entity): Query {
    const { search } = fieldOf(record.field);
    switch (search.by) {
      case 'concept':
        return this.conceptQuery(record.field, search, record);
      // By its id where the index has one, as a part of the archive has; else by its label.
      case 'keyword':
        return search.picked ? { term: { [search.picked]: record.id } } : keywordQuery(search, record);
      case 'text':
        return { match_phrase: { [search.field]: { query: record.label } } };
      case 'translation':
        return { match_phrase: { [TRANSLATION_FIELD]: { query: record.label } } };
      case 'years':
        return NO_MATCH;
      case 'event':
        return this.fieldQuery(record.field, record);
      case 'region':
        return anyToken(this.regionTokens(record.field, record));
      default:
        return { intervals: { [TEXT_FIELD]: this.pickedInterval(record) } };
    }
  }

  private fieldInterval(name: string, clause: Node): Interval {
    const { search } = fieldOf(name);
    switch (search.by) {
      case 'mention':
        return clause.type === 'entity' ? recordInterval(search, clause) : this.mentionInterval(clause, search.classes);
      case 'link':
        return anyOf(values(clause).flatMap((value) => this.linkedRecords(name, search, value)));
      case 'concept':
        return anyOf(values(clause).map((value) => this.conceptInterval(name, search, value)));
      case 'event':
        return anyOf(values(clause).flatMap(eventTokens).map(token));
      case 'region':
        return anyOf(values(clause).flatMap((value) => this.regionTokens(name, value)).map(token));
      // The other fields are not in the text: the parser refuses them inside ( … )~N and next to NOT IN.
      default:
        return NOWHERE;
    }
  }

  /** A picked record or concept: where the text has it. */
  private pickedInterval(record: Entity): Interval {
    const { search } = fieldOf(record.field);
    switch (search.by) {
      case 'mention':
        return recordInterval(search, record);
      case 'link':
        return anyOf(this.linkedRecords(record.field, search, record));
      case 'concept':
        return this.conceptInterval(record.field, search, record);
      case 'event':
      case 'region':
        return this.fieldInterval(record.field, record);
      default:
        return phrase(record.label);
    }
  }

  /**
   * The value of a field of mentions, as words that are each tagged as one of the classes. The
   * words of a phrase follow each other and are each tagged: `place:"van batavia"` is not the
   * untagged *van* before a place. Words that all have to be found are each tagged, wherever
   * they are.
   */
  private mentionInterval(clause: Node, classes: readonly EntityClass[]): Interval {
    const tagged = (words: Interval) => inside(words, classTokens(classes));
    const each = (parts: Node[]) => parts.filter(hasWords).map((part) => this.mentionInterval(part, classes));
    switch (clause.type) {
      case 'term':
      case 'phrase': {
        // As the index splits them: at a space, and at a hyphen or another sign inside a word.
        const words = clause.value.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((word) => tagged(phrase(word)));
        if (!words.length) return NOWHERE;
        const slop = clause.type === 'phrase' ? clause.slop : undefined;
        return words.length === 1 ? words[0] : { all_of: { intervals: words, max_gaps: slop ?? 0, ordered: slop === undefined } };
      }
      case 'or':
        return anyOf(clause.clauses.map((part) => this.mentionInterval(part, classes)));
      case 'and':
        return { all_of: { intervals: each(clause.clauses), ordered: false } };
      case 'proximity':
        return { all_of: { intervals: each(clause.clauses), max_gaps: clause.distance, ordered: false } };
      // A picked record between the brackets of its field.
      case 'entity':
        return this.pickedInterval(clause);
      // A word with a wildcard or a `~`: one word.
      default:
        return tagged(this.interval(clause));
    }
  }

  // Where the text is linked to the records of a field without a class of its own: to the picked
  // record, or to each of the records with the name that is written (lookup.ts).
  private linkedRecords(name: string, { link }: Extract<FieldSearch, { by: 'link' }>, value: Value): Interval[] {
    if (value.type === 'entity') return isOwnRecord(value.id) ? [token(linkToken(link, localIdOf(value.id)))] : [];
    return (this.resolved.records.get(lookupKey(name, value)) ?? []).map((id) => token(linkToken(link, id)));
  }

  // The tokens of the places of a region (lookup.ts).
  private regionTokens(name: string, value: Value): string[] {
    return (this.resolved.regions.get(lookupKey(name, value)) ?? []).map((id) => linkToken('place', id));
  }

  // Documents with the concept or a narrower one: by the paths of concept ids of the document, by
  // the concepts that the words of the text are linked to, and for a value that is written by its
  // words inside a mention of the classes of the field.
  private conceptQuery(name: string, search: Extract<FieldSearch, { by: 'concept' }>, value: Value): Query {
    const { ids, withNarrower } = this.resolved.concepts.get(lookupKey(name, value)) ?? { ids: [], withNarrower: [] };
    const asWords = wordsInside(search, value);
    return oneOf([
      ...(search.paths ?? []).flatMap((path) => ids.map((id) => ({ match_phrase: { [path]: id } }))),
      ...(search.inText && withNarrower.length ? [anyToken(withNarrower.map(conceptToken))] : []),
      ...(asWords ? [{ intervals: { [TEXT_FIELD]: asWords } }] : []),
    ]);
  }

  // Where the text mentions the concept or a narrower one.
  private conceptInterval(name: string, search: Extract<FieldSearch, { by: 'concept' }>, value: Value): Interval {
    const concepts = search.inText ? (this.resolved.concepts.get(lookupKey(name, value))?.withNarrower ?? []) : [];
    const asWords = wordsInside(search, value);
    return anyOf([...concepts.map(conceptToken).map(token), ...(asWords ? [asWords] : [])]);
  }

  // `ship:*`: any mention of the kind of the field, or any document with a value in the field.
  private anyQuery(name: string): Query {
    const { search } = fieldOf(name);
    switch (search.by) {
      case 'text':
        return { exists: { field: search.field } };
      // An empty value is no value.
      case 'keyword':
        return { bool: { must: [{ exists: { field: search.field } }], must_not: [{ term: { [search.field]: '' } }] } };
      case 'years':
        return { exists: { field: DATE_BEGIN } };
      // Any word: some documents have an empty translation, which the index counts as a value.
      // Not marked: the index would mark every word of the translation.
      case 'translation':
        return unmarked({ wildcard: { [TRANSLATION_FIELD]: { value: '*' } } });
      case 'concept':
        if (!search.classes) return oneOf((search.paths ?? []).map((path) => ({ exists: { field: path } })));
        return oneOf(anyTokens(search).map(tokenTerm));
      default:
        return oneOf(anyTokens(search).map(tokenTerm));
    }
  }
}

/**
 * A picked record: the words that the index links to it, whatever they are tagged as. Not the
 * spellings of its record: a name as words is a search of its own (`person:"…"`). A field for one
 * class of mentions (`origin:`) keeps to the links on that class. What is no record of ours (a
 * place outside the gazetteer) is linked nowhere.
 */
function recordInterval({ classes, link, linkedInClasses }: Extract<FieldSearch, { by: 'mention' }>, record: Entity): Interval {
  if (!link || !isOwnRecord(record.id)) return NOWHERE;
  const linked = token(linkToken(link, localIdOf(record.id)));
  return linkedInClasses ? inside(linked, classTokens(classes)) : linked;
}

// The token of the event class or category that a value names; none for another value.
function eventTokens(value: Value): string[] {
  const found = findEventToken(textOf(value));
  return found ? [found.token] : [];
}

// A typed value as words inside a mention of the classes of a concept field: a mention that is
// linked to no concept, or to one with another label. Not for a picked concept.
function wordsInside(search: Extract<FieldSearch, { by: 'concept' }>, value: Value): Interval | null {
  if (!search.classes || value.type === 'entity') return null;
  const pattern = patternOf(value);
  return inside(pattern ? { wildcard: { pattern: lower(pattern) } } : phrase(value.value), classTokens(search.classes));
}

function keywordQuery(search: Extract<FieldSearch, { by: 'keyword' }>, value: Value): Query {
  const { field } = search;
  const pattern = patternOf(value);
  if (search.separator !== undefined) return hasPart(field, pattern ?? textOf(value), search.separator, pattern !== undefined);
  if (pattern) {
    // A language is written by its name or its code: the pattern fits either.
    const codes = search.language ? languageCodes(pattern) : [];
    return oneOf([...(codes.length ? [{ terms: { [field]: codes } }] : []), { wildcard: { [field]: { value: pattern, case_insensitive: true } } }]);
  }
  const text = search.language ? languageCode(textOf(value)) : textOf(value);
  return search.match === 'contains'
    ? { wildcard: { [field]: { value: `*${escapeWildcard(text)}*`, case_insensitive: true } } }
    : { term: { [field]: { value: text, case_insensitive: true } } };
}

/** The Elasticsearch query of a tree; everything for an empty one. */
export function compile(tree: Node | null, resolved: Resolved = nothingResolved()): Query {
  return tree ? new Compiler(resolved).query(tree, TEXT_FIELD) : { match_all: {} };
}

/** Documents whose text is linked to a record or to a concept itself; null for a kind that the text is not linked to. */
export function linkedQuery(kind: EntityKind, id: string): Query | null {
  if (kind === 'thesaurus') return tokenTerm(conceptToken(id));
  return (RECORD_LINKS as readonly string[]).includes(kind) ? tokenTerm(linkToken(kind as RecordLink, id)) : null;
}
