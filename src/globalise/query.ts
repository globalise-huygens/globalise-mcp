// The query language of the search page of the Globalise portal (globalise.nl/search), read into
// a query tree. A port of packages/searchfield/src/lucene of globalise-research-portal-experimental
// (lucene.grammar, ast/parseQuery.ts, ast/validateQuery.ts, ast/printQuery.ts) and of
// packages/search/src/indices/documents/queryMessages.ts, after "Query language" in its MANUAL.md.
// `pnpm parity` compares the two on the queries of that manual. Pure functions: no network.
//
//   words, "exact phrases", "loose phrases"~2, wildcards (slav*, p?ard), fuzzy (paerd~1), /regex/
//   AND, OR, NOT and brackets; terms next to each other all have to be found
//   ( … )~N: terms within N words of each other, also fields: (place:Batavia event:Arriving)~5
//   field:value, field:"a phrase", field:(a OR b), field:* (any)
//   x NOT IN field: a word where it is not tagged as one
//   @{field|id|label}: a record picked in the search bar of the portal (a "pill")
//
// The operators bind, from tight to loose: NOT, NOT IN, AND, OR, and then the space between terms,
// so `paard OR ezel zadel` is `(paard OR ezel) AND zadel`. The fields and how the index searches
// them are in documentFields.ts; compile.ts turns a tree into an Elasticsearch query.
//
// Not as the portal: a boost (^2) is left out with a note (it only changes the order by
// relevance), and the portal's earlier way of writing (near( … ), containing( … ), type:,
// placeId:, personId:), which it keeps for old links, is refused with what to write now.

import { fieldOf, findEventToken, findField, isPositional, type FieldSearch } from './documentFields.ts';

export type Node =
  | { type: 'term'; value: string }
  | { type: 'phrase'; value: string; slop?: number }
  /** A word with `*` or `?`: the value is the pattern, with `\*`, `\?` and `\\` for those signs themselves. */
  | { type: 'wildcard'; value: string }
  | { type: 'fuzzy'; value: string; distance?: number }
  | { type: 'regex'; value: string }
  | { type: 'and' | 'or'; clauses: Node[] }
  | { type: 'not'; clause: Node }
  | { type: 'field'; field: string; clause: Node }
  /** `ship:*`: any mention of the kind of the field, or any document with a value in it. */
  | { type: 'any'; field: string }
  | { type: 'year'; from: number; to: number }
  /** A specific record or concept: its key in its index (place:GLOB2_894, thesaurus:<id>) and its label. */
  | { type: 'entity'; field: string; id: string; label: string }
  | { type: 'proximity'; clauses: Node[]; distance: number }
  | { type: 'not-in'; clause: Node; container: Node };

export type Text = Extract<Node, { type: 'term' | 'phrase' | 'wildcard' | 'fuzzy' | 'regex' }>;

export interface Parsed {
  tree: Node | null;
  /** What was read in another way than it is written (searched, with a note). */
  notes: string[];
}

// What the search server takes: a word can differ two letters at most, and a distance or a boost
// beyond these is a slip of the hand.
const MAX_FUZZY = 2;
const MAX_DISTANCE = 1000;
const MAX_BOOST = 1000;
// More brackets or NOTs inside each other than anyone writes; deeper is refused, not followed
// (the search server takes queries of 30 levels).
const MAX_DEPTH = 20;
// Each wildcard, ~ and regular expression is looked up in every word of the index: a query has a few.
const MAX_PATTERNS = 30;

// A character of a word: anything but white space and the signs of the language.
const WORD = String.raw`[^ \t\n\r()\[\]{}"/~^:\\@,]`;
const WORD_RE = new RegExp(String.raw`^(?:${WORD}|\\[\s\S])+`);
const IN_RE = new RegExp(String.raw`^[ \t\n\r]+IN(?!${WORD})`);
// White space may stand before a `~`, a `^` and the `:` of a field, as between any two signs.
const SPACE = String.raw`[ \t\n\r]*`;
const TILDE_RE = new RegExp(String.raw`^${SPACE}~(\d*)`);
const BOOST_RE = new RegExp(String.raw`^${SPACE}\^(\d+(?:\.\d+)?)`);
const COLON_RE = new RegExp(String.raw`^${SPACE}:${SPACE}`);
const PILL_RE = /^@\{([^|}]+)\|([^|}]+)\|([^}]+)\}/;

// Fields of this server before it took the query language of the portal: what to write now.
const FORMER_FIELDS: Record<string, string> = {
  annotation: 'For an event write event:<class>; for any mention of a kind person:*, place:*, ship:*.',
  role: 'For an occupation write profession:<label or id>; also status:, identity:, attribute:.',
};

// The earlier way of writing of the portal, which it reads for old links. Not here: what to write.
const EARLIER_FIELDS: Record<string, string> = {
  type: '“type:” is the earlier way of writing. Write the field with a *: place:* OR origin:* for any word of a place, person:* for any name of a person, ship:*, event:* or event:<class>.',
  placeid: '“placeId:” is the earlier way of writing. Write place:<id>, as in place:GLOB2_894.',
  personid: '“personId:” is the earlier way of writing. Write person:<id> for a person, as in person:Person_26454, or concept:<id> for a concept.',
};
const EARLIER_FUNCTIONS: Record<string, string> = {
  near: 'near( … ) is the earlier way of writing. Write the terms between brackets with the number of words behind them, as in (paard zadel)~5.',
  containing: 'containing( … ) is the earlier way of writing. Write the field before the word, as in person:adriaan or place:batavia.',
  notcontaining: 'notcontaining( … ) is the earlier way of writing. Write NOT IN, as in batavia NOT IN place.',
};

// What to write instead of an operator in small letters.
const OPERATOR_WORDS: Record<string, string> = {
  or: 'For either of two terms, write OR in capitals.',
  and: 'Terms next to each other are all searched already; the operator is AND in capitals.',
  not: 'To leave a term out, write NOT in capitals.',
};

const unescape = (text: string) => text.replace(/\\([\s\S])/g, '$1');

/** A literal text inside a wildcard pattern. */
export const escapePattern = (text: string): string => text.replace(/[*?\\]/g, '\\$&');

/** A pattern of wildcards alone (`*`, `??`) fits every word of the index. */
const isBareWildcard = (pattern: string) => !/[^*?]/.test(pattern);

/** A regular expression of "any character" alone (`.*`, `.+`) fits every word of the index. */
const isBareRegex = (pattern: string) => /^(?:[.*+?]|\{\d*,?\d*\})*$/.test(pattern);

/**
 * The text before the `*` of a pattern that is a start of a word and nothing else (`slav*`): such a
 * pattern is searched as a prefix. Null for any other pattern (`*javaans*`, `j?cob`).
 */
export function prefixOf(pattern: string): string | null {
  let text = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') text += pattern[(i += 1)] ?? '';
    else if (ch === '?') return null;
    else if (ch === '*') return i === pattern.length - 1 && text ? text : null;
    else text += ch;
  }
  return null;
}

// A word as written, with `*` and `?` as wildcards unless they follow a `\`.
function readWord(raw: string): Extract<Node, { type: 'term' | 'wildcard' }> {
  let text = '';
  let pattern = '';
  let wildcards = 0;
  for (let i = 0; i < raw.length; i += 1) {
    let ch = raw[i];
    if (ch === '\\') {
      ch = raw[(i += 1)];
      text += ch;
      pattern += escapePattern(ch);
    } else {
      if (ch === '*' || ch === '?') wildcards += 1;
      else text += ch;
      pattern += ch;
    }
  }
  return wildcards ? { type: 'wildcard', value: pattern } : { type: 'term', value: text };
}

/** Clauses under one operator; a clause with the same operator is taken up in it. */
function join(type: 'and' | 'or', clauses: Node[]): Node | null {
  if (clauses.length < 2) return clauses[0] ?? null;
  return { type, clauses: clauses.flatMap((clause) => (clause.type === type ? clause.clauses : [clause])) };
}

type Operator = 'AND' | 'OR' | 'NOT' | 'NOT IN';

class Parser {
  private i = 0;
  private depth = 0;
  readonly notes: string[] = [];
  private readonly src: string;

  constructor(src: string) {
    this.src = src;
  }

  private rest(): string {
    return this.src.slice(this.i);
  }

  // White space, and commas, which are ignored.
  private skip(): void {
    for (; this.i < this.src.length && /[ \t\n\r,]/.test(this.src[this.i]); this.i += 1) {
      if (this.src[this.i] === ',') this.notes.push('A comma is ignored; the words around it are searched.');
    }
  }

  // The operator at this place; for NOT IN also where its NOT ends.
  private operator(): { op: Operator; end: number; notEnd: number } | null {
    this.skip();
    const word = WORD_RE.exec(this.rest())?.[0];
    if (word !== 'AND' && word !== 'OR' && word !== 'NOT') return null;
    const end = this.i + word.length;
    const into = word === 'NOT' ? IN_RE.exec(this.src.slice(end)) : null;
    return into ? { op: 'NOT IN', end: end + into[0].length, notEnd: end } : { op: word, end, notEnd: end };
  }

  private take(op: Operator): boolean {
    const found = this.operator();
    if (found?.op !== op) return false;
    this.i = found.end;
    return true;
  }

  /** The whole query. */
  query(): Node | null {
    const tree = join('and', this.expressions());
    if (this.i < this.src.length) throw new Error('A closing bracket has no opening bracket.');
    return tree;
  }

  /** Terms after each other, up to a closing bracket or the end: all of them. */
  private expressions(): Node[] {
    const clauses: Node[] = [];
    for (;;) {
      this.skip();
      if (this.i >= this.src.length || this.src[this.i] === ')') break;
      const before = this.i;
      const node = this.or();
      if (node) clauses.push(node);
      if (this.i === before) throw new Error(`“${this.src[this.i]}” can’t be read here. To search for the sign itself, write \\${this.src[this.i]}.`);
    }
    // `or`, `and` and `not` are operators in capitals only; in small letters they are words.
    clauses.forEach((clause, at) => {
      const advice = clause.type === 'term' ? OPERATOR_WORDS[clause.value.toLowerCase()] : undefined;
      if (advice && clause.type === 'term' && clauses[at + 1] && (at > 0 || clause.value.toLowerCase() === 'not')) this.notes.push(`“${clause.value}” is searched as a word. ${advice}`);
    });
    return clauses;
  }

  // What is inside brackets or after NOT, to a depth.
  private deeper<T>(read: () => T): T {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) throw new Error(`Brackets and NOT can be ${MAX_DEPTH} deep at most.`);
    try {
      return read();
    } finally {
      this.depth -= 1;
    }
  }

  // The term after an operator. What was read and left out (a `//`) is no missing term.
  private after(op: Operator, read: () => Node | null): Node | null {
    this.skip();
    const before = this.i;
    const node = read();
    if (!node && this.i === before) throw new Error(`Put a term after ${op}.`);
    return node;
  }

  private binary(type: 'and' | 'or', op: 'AND' | 'OR', next: () => Node | null): Node | null {
    let left = next();
    while (this.take(op)) {
      if (!left) throw new Error(`Put a term before ${op}.`);
      const right = this.after(op, next);
      left = right ? join(type, [left, right]) : left;
    }
    return left;
  }

  private or(): Node | null {
    return this.binary('or', 'OR', () => this.and());
  }

  private and(): Node | null {
    return this.binary('and', 'AND', () => this.notIn());
  }

  private notIn(): Node | null {
    let left = this.not();
    while (this.take('NOT IN')) {
      if (!left) throw new Error('Put a term before NOT IN, as in batavia NOT IN place.');
      left = { type: 'not-in', clause: left, container: this.container() };
    }
    return left;
  }

  // What follows NOT IN: a field by its name (place), any of it (place:*) or with a value.
  private container(): Node {
    this.skip();
    const word = WORD_RE.exec(this.rest());
    const field = word && !COLON_RE.test(this.src.slice(this.i + word[0].length)) ? findField(unescape(word[0])) : undefined;
    if (field) {
      this.i += word![0].length;
      return { type: 'any', field: field.name };
    }
    const node = this.not();
    if (!node || (node.type !== 'any' && node.type !== 'field' && node.type !== 'entity')) throw new Error('Put a field after NOT IN, as in batavia NOT IN place.');
    return node;
  }

  // NOT before a term. `NOT IN` is one operator after a term only: here its IN is a word.
  private not(): Node | null {
    const found = this.operator();
    if (found?.op !== 'NOT' && found?.op !== 'NOT IN') return this.primary();
    this.i = found.notEnd;
    const clause = this.after('NOT', () => this.deeper(() => this.not()));
    return clause && { type: 'not', clause };
  }

  // One term of the query, with its boost when it has one: `peper^2`.
  private primary(): Node | null {
    this.skip();
    const node = this.primitive();
    const boost = node ? BOOST_RE.exec(this.rest()) : null;
    if (boost) {
      if (Number(boost[1]) > MAX_BOOST) throw new Error(`A boost can be ${MAX_BOOST} at most, as in peper^2.`);
      this.i += boost[0].length;
      this.notes.push(`^${boost[1]} (a boost) is left out: it only changes the order by relevance, which here is that of the search without it.`);
    }
    return node;
  }

  private primitive(): Node | null {
    const ch = this.src[this.i];
    if (ch === '(') return this.group();
    if (ch === '"') return this.phrase();
    if (ch === '/') return this.regex();
    if (ch === '@') return this.pill();
    const word = WORD_RE.exec(this.rest())?.[0];
    if (!word || word === 'AND' || word === 'OR' || word === 'NOT') return null;
    const next = this.src.slice(this.i + word.length);
    if (COLON_RE.test(next)) return this.fieldClause(word);
    if (EARLIER_FUNCTIONS[word] && /^[ \t\n\r]*\(/.test(next)) throw new Error(EARLIER_FUNCTIONS[word]);
    return this.termClause();
  }

  // `~` with an optional number, right after a term: null without a `~`, undefined without a number.
  private tilde(): number | undefined | null {
    const match = TILDE_RE.exec(this.rest());
    if (!match) return null;
    this.i += match[0].length;
    return match[1] ? Number(match[1]) : undefined;
  }

  // The number of words behind a `~`.
  private distance(example: string): number | null {
    const distance = this.tilde();
    if (distance === undefined) throw new Error(`Say how many words apart, as in ${example}.`);
    if (distance !== null && distance > MAX_DISTANCE) throw new Error(`Words can be ${MAX_DISTANCE} words apart at most.`);
    return distance;
  }

  // Brackets: `( … )` groups its terms, `( … )~N` asks for them near each other.
  private group(): Node | null {
    this.i += 1;
    const clauses = this.deeper(() => this.expressions());
    if (this.src[this.i] !== ')') throw new Error('A bracket is not closed.');
    this.i += 1;
    const distance = this.distance('(paard zadel)~5');
    if (distance === null) {
      if (!clauses.length) throw new Error('Put a term between the brackets.');
      return join('and', clauses);
    }
    // `(a b)~5` and `(a AND b)~5` are the same: each term is one of the things to be near.
    const terms = clauses.flatMap((clause) => (clause.type === 'and' ? clause.clauses : [clause]));
    if (terms.length < 2) throw new Error('Put at least two terms in ( … )~N to search for them near each other.');
    return { type: 'proximity', clauses: terms, distance };
  }

  // A phrase in quotes, with the number of words its words may be apart: "slaven Batavia"~5.
  private phrase(): Node {
    const match = /^"((?:[^"\\]|\\[\s\S])*)"/.exec(this.rest());
    if (!match) throw new Error('A quote is not closed.');
    this.i += match[0].length;
    const slop = this.distance('"slaven Batavia"~5');
    return { type: 'phrase', value: unescape(match[1]), ...(slop !== null ? { slop } : {}) };
  }

  private regex(): Node | null {
    const match = /^\/((?:[^/\\]|\\[\s\S])*)\//.exec(this.rest());
    if (!match) {
      this.i += 1;
      this.notes.push('A / is ignored. For a regular expression, put a second / after it, as in /pa+rd/. To search for a /, write \\/.');
      return null;
    }
    const before = this.src[this.i - 1] ?? '';
    this.i += match[0].length;
    // Two slashes with nothing between them, as in a pasted address.
    if (match[0] === '//') {
      this.notes.push('// is ignored; the words around it are searched.');
      return null;
    }
    // `12/3/1700` is not meant as a regular expression between two numbers.
    if (/[\p{L}\p{N}]/u.test(before)) this.notes.push(`“${match[0]}” is read as a regular expression. To search for a /, write \\/.`);
    // The escapes of the regular expression itself stay (`\d`); only `\/` is of the query language.
    const value = match[1].replace(/\\\//g, '/');
    if (isBareRegex(value)) throw new Error('Add letters to the regular expression, as in /pa+rd/.');
    return { type: 'regex', value };
  }

  // A picked record, `@{field|id|label}`, with each part encoded as in a url.
  private pill(after?: string): Node | null {
    const match = PILL_RE.exec(this.rest());
    if (!match) return null;
    this.i += match[0].length;
    let type: string;
    let id: string;
    let label: string;
    try {
      [type, id, label] = [match[1], match[2], match[3]].map(decodeURIComponent);
    } catch {
      throw new Error(`${match[0]} is not a picked record: write it as @{field|id|label}, each part encoded as in a url.`);
    }
    const field = findField(type);
    if (!field) {
      // After a field it is no value of that field: its label would be searched as something else.
      if (after) throw new Error(`${match[0]} is a picked record of “${type}”, which is not a field, so it can’t be the value of “${after}:”. Write the words, as in ${after}:"${label}".`);
      this.notes.push(`“${type}” is not a field; “${label}” is searched as text.`);
      return { type: 'phrase', value: label };
    }
    return { type: 'entity', field: field.name, id: id.slice(id.lastIndexOf('/') + 1) || id, label };
  }

  // A word: plain, with a wildcard, or with a `~` for letters that may differ.
  private termClause(): Text | null {
    const match = WORD_RE.exec(this.rest());
    if (!match) return null;
    this.i += match[0].length;
    const word = readWord(this.withoutSign(match[0]));
    if (word.type === 'wildcard' && isBareWildcard(word.value)) throw new Error('Add letters to the wildcard, as in slav*.');
    const distance = this.tilde();
    if (distance === null) return word;
    if (word.type !== 'term') throw new Error('A word with a wildcard can’t also have a ~. Write one of the two.');
    if (distance !== undefined && distance > MAX_FUZZY) throw new Error(`A word can differ ${MAX_FUZZY} letters at most: write ~1 or ~2.`);
    return { type: 'fuzzy', value: word.value, ...(distance !== undefined ? { distance } : {}) };
  }

  // `-word` and `+word` leave a word out or ask for it in other search engines. Here the sign is
  // not read and the word is searched, with a note. A number keeps its sign.
  private withoutSign(text: string): string {
    const [, sign, word] = /^([-+])(.*\p{L}.*)$/u.exec(text) ?? [];
    if (sign === '-') this.notes.push(`The - before “${word}” is ignored: the word is searched. To leave it out, write NOT ${word}.`);
    if (sign === '+') this.notes.push(`The + before “${word}” is ignored: every word of a query has to be found already.`);
    return sign ? word : text;
  }

  // `field:value`: the fields say whether the name is one.
  private fieldClause(rawName: string): Node | null {
    const written = unescape(rawName);
    const field = findField(written);
    this.i += rawName.length;
    this.i += COLON_RE.exec(this.rest())![0].length;
    const ch = this.src[this.i];
    // An operator is no value.
    const read = ch === undefined ? undefined : WORD_RE.exec(this.rest())?.[0];
    const word = read === 'AND' || read === 'OR' || read === 'NOT' ? undefined : read;
    const missing = () => new Error(`Put a value after “${written}:”, as in ${field && field.search.by !== 'region' ? `${field.name}:${field.search.by === 'translation' ? '(pepper cloves)' : field.search.by === 'years' ? '1680-1690' : 'value'}` : 'place:Batavia'}.`);
    if (read !== word) throw missing();

    if (field && word === '*' && this.src[this.i + 1] !== '~') {
      this.i += 1;
      return { type: 'any', field: field.name };
    }
    if (field?.search.by === 'years') {
      const match = word && this.src[this.i + word.length] !== '~' ? /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(word) : null;
      if (!match) throw new Error(`“${field.name}:” takes a year or a period, as in ${field.name}:1680 or ${field.name}:1680-1690.`);
      const [from, to] = [Number(match[1]), Number(match[2] ?? match[1])];
      if (from > to) throw new Error(`Put the earlier year first, as in ${field.name}:${to}-${from}.`);
      this.i += word!.length;
      return { type: 'year', from, to };
    }

    const value = ch === '(' ? this.group() : ch === '"' ? this.phrase() : ch === '/' ? this.regex() : ch === '@' ? this.pill(written) : this.termClause();
    if (!value) throw missing();
    if (!field) {
      const earlier = EARLIER_FIELDS[written.toLowerCase()];
      if (earlier) throw new Error(earlier);
      const former = FORMER_FIELDS[written.toLowerCase()];
      this.notes.push(`“${written}:” is not a field; searched as text.${former ? ` ${former}` : ''}`);
      return asText(written, value);
    }
    // A picked record of the field itself is that record. Not in a text of the document (title:), whose value is words.
    const isOwnPill = value.type === 'entity' && value.field === field.name && field.search.by !== 'text';
    return isOwnPill ? value : { type: 'field', field: field.name, clause: value };
  }
}

// `Comp:s` is no field: it is searched the way it is written in the texts.
function asText(prefix: string, value: Node): Node {
  switch (value.type) {
    case 'term':
    case 'fuzzy':
      return { ...value, value: `${prefix}:${value.value}` };
    case 'wildcard':
      return { ...value, value: `${escapePattern(prefix)}:${value.value}` };
    default:
      return join('and', [{ type: 'term', value: prefix }, value])!;
  }
}

/** Reads a query. Throws, with what to write instead, for a query that can't be searched. */
export function parse(input: string): Parsed {
  const parser = new Parser(input ?? '');
  const tree = parser.query();
  if (tree) {
    validate(tree);
    checkSearchable(tree);
    const patterns = leaves(tree).filter(({ node }) => node.type === 'wildcard' || node.type === 'fuzzy' || node.type === 'regex').length;
    if (patterns > MAX_PATTERNS) throw new Error(`A query can have ${MAX_PATTERNS} words with a wildcard, a ~ or a regular expression at most; this one has ${patterns}.`);
  }
  return { tree, notes: [...new Set(parser.notes)] };
}

// --- What can't be searched ---------------------------------------------------------------

const TEXT_TYPES = new Set(['term', 'phrase', 'wildcard', 'fuzzy', 'regex']);

interface Inside {
  /** Inside ( … )~N: only what has a position in the text. */
  proximity?: boolean;
  /** Inside translation:( … ): a text without annotations. */
  translation?: boolean;
}

/** A field with a value, an "any" or a picked record. */
type FieldNode = Extract<Node, { type: 'field' | 'any' | 'entity' }>;
const isPill = (node: Node): node is FieldNode => node.type === 'field' || node.type === 'any' || node.type === 'entity';

// The rules that depend on where a part of the query is: what can be inside `( … )~N`, inside
// `translation:( … )` and on either side of NOT IN (validateQuery.ts of the portal).
function validate(node: Node, inside: Inside = {}): void {
  const pill = (name: string, search?: FieldSearch): void => {
    if (inside.translation) throw new Error(`“${name}” can’t be used inside translation:( … ), because the translation isn’t annotated. Put it outside the brackets.`);
    if (inside.proximity && search?.by === 'translation') throw new Error('translation:( … ) is another text, so it can’t be inside ( … )~N. Put the ~N inside it: translation:((pepper cloves)~5).');
    if (inside.proximity && search && !isPositional(search)) throw new Error(`“${name}” is not marked in the text, so it can’t be inside ( … )~N.`);
  };
  switch (node.type) {
    case 'and':
    case 'or':
      node.clauses.forEach((clause) => validate(clause, inside));
      return;
    case 'not':
      if (inside.proximity) throw new Error('NOT can’t be used inside ( … )~N. Put it outside the brackets: (a b)~5 NOT c.');
      return validate(node.clause, inside);
    case 'proximity':
      node.clauses.forEach((clause) => validate(clause, { ...inside, proximity: true }));
      return;
    case 'field': {
      const { search } = fieldOf(node.field);
      pill(`${node.field}:`, search);
      return validate(node.clause, search.by === 'translation' ? { translation: true } : inside);
    }
    case 'any':
    case 'entity':
      return pill(`${node.field}:`, fieldOf(node.field).search);
    case 'year':
      return pill('year:', { by: 'years' });
    case 'not-in':
      if (inside.translation) throw new Error('NOT IN can’t be used inside translation:( … ), because the translation isn’t annotated. Put it outside the brackets.');
      validateNotIn(node.clause, node.container);
      return validate(node.clause, inside);
    default:
  }
}

function validateNotIn(clause: Node, container: Node): void {
  const canBeContained = (part: Node): boolean => TEXT_TYPES.has(part.type) || isPill(part) || (part.type === 'or' && part.clauses.every(canBeContained));
  if (!canBeContained(clause)) throw new Error('Put a word, a phrase or a field before NOT IN, as in batavia NOT IN place. NOT, AND and ( … )~N can’t stand before it.');
  const pills = (part: Node): FieldNode[] => (part.type === 'or' ? part.clauses.flatMap(pills) : isPill(part) ? [part] : []);
  for (const { field } of pills(clause)) {
    if (!isPositional(fieldOf(field).search)) throw new Error(`“${field}:” is not marked in the text, so it can’t be before NOT IN.`);
  }
  if (!isPill(container)) throw new Error('Put a field after NOT IN, as in batavia NOT IN place.');
  if (!isPositional(fieldOf(container.field).search)) throw new Error(`“${container.field}:” is not marked in the text, so it can’t follow NOT IN.`);
}

/** Whether "any …" (`ship:*`) can be searched for a field: not for what has no class of its own in the text. */
function canSearchAny(search: FieldSearch): boolean {
  if (search.by === 'link' || search.by === 'region') return false;
  return search.by !== 'concept' || search.classes !== undefined || !search.inText;
}

/** The value of a field when it is a single word, phrase, wildcard or picked record. */
const isValue = (node: Node): boolean => node.type === 'term' || node.type === 'phrase' || node.type === 'wildcard' || node.type === 'entity';

// The parts of a value: what is combined in it, or near each other.
const partsOf = (node: Node): Node[] => (node.type === 'and' || node.type === 'or' || node.type === 'proximity' ? node.clauses : node.type === 'not' ? [node.clause] : []);

// The first part of the value of a field of words that is no word: a field, a year, NOT IN, a
// picked record of another field, and in a text of the document any picked record.
function findForeign(clause: Node, noPills: boolean, field: string): Node | undefined {
  const isForeign = ['field', 'any', 'year', 'not-in'].includes(clause.type) || (clause.type === 'entity' && (noPills || clause.field !== field));
  return isForeign ? clause : partsOf(clause).map((part) => findForeign(part, noPills, field)).find((found) => found !== undefined);
}

// What the index can't search, wherever it stands (queryMessages.ts of the portal).
function checkSearchable(node: Node): void {
  const value = (field: string, text: string): void => {
    if (fieldOf(field).search.by === 'event' && !findEventToken(text)) {
      throw new Error(`“${text}” is not an event class or an event category. See globalise_about (topic query_syntax) for the classes, e.g. event:Arriving or event:"Conflict & violence".`);
    }
  };
  const values = (field: string, clause: Node, isOuter = true): void => {
    const { by } = fieldOf(field).search;
    // The value of a field of words is words.
    const foreign = isOuter && (by === 'mention' || by === 'text') ? findForeign(clause, by === 'text', field) : undefined;
    if (foreign) throw new Error(`Between the brackets of “${field}:( … )” only words can stand, not “${toQuery(foreign)}”. Put it outside the brackets.`);
    if (clause.type === 'and' || clause.type === 'or') return clause.clauses.forEach((part) => values(field, part, false));
    if (clause.type === 'not') {
      // These are found as one place in the text, where "not" has no meaning.
      if (by === 'mention' || by === 'link' || by === 'region') throw new Error(`NOT can’t be used inside “${field}:( … )”. Put it outside the brackets, as in ${field}:a NOT ${field}:b.`);
      return values(field, clause.clause, false);
    }
    if (isValue(clause)) {
      if (by === 'region' && clause.type === 'wildcard') throw new Error(`“${field}:” takes the name or the id of a place, not a wildcard. explore_places finds places.`);
      return value(field, clause.type === 'entity' ? clause.label : (clause as Text).value);
    }
    // A field whose value is looked up or compared as a whole: a `~` or a regular expression has no meaning.
    if (['concept', 'event', 'keyword', 'link', 'region'].includes(by)) {
      throw new Error(`“${field}:” takes a word, a phrase or a word with a wildcard, not “${toQuery(clause)}”.`);
    }
  };
  switch (node.type) {
    case 'and':
    case 'or':
    case 'proximity':
      return node.clauses.forEach(checkSearchable);
    case 'not':
      return checkSearchable(node.clause);
    case 'not-in': {
      // Words of a mention that all have to be found are a mention each, anywhere: no one place in the text.
      const each = [node.clause, node.container].find((side) => side.type === 'field' && fieldOf(side.field).search.by === 'mention' && side.clause.type === 'and');
      if (each?.type === 'field') throw new Error(`“${each.field}:( … )” with more than one word can’t be next to NOT IN. Write ${each.field}:"…" for words that follow each other, or OR between them.`);
      checkSearchable(node.clause);
      return checkSearchable(node.container);
    }
    case 'field':
      return values(node.field, node.clause);
    case 'entity':
      return value(node.field, node.label);
    case 'any': {
      const { search } = fieldOf(node.field);
      if (!canSearchAny(search)) throw new Error(`“${node.field}:*” can’t be searched. Give “${node.field}:” a value${node.field === 'polity' ? ', as in polity:Mataram' : ''}.`);
      // Inside ( … )~N and next to NOT IN "any" is the tokens of the classes of the field.
      return;
    }
    default:
  }
}

// --- Walking and rewriting ----------------------------------------------------------------

/** A value in the tree: a word of the text, or the value of a field. */
export interface Leaf {
  /** The field it is the value of; null for words of the text. */
  field: string | null;
  node: Text | Extract<Node, { type: 'entity' | 'any' | 'year' }>;
  /** Under NOT, or what a NOT IN leaves out. */
  negated: boolean;
  inTranslation: boolean;
}

/** Every value of a tree, in the order of the query. */
export function leaves(tree: Node | null): Leaf[] {
  const out: Leaf[] = [];
  const walk = (node: Node, field: string | null, negated: boolean, inTranslation: boolean): void => {
    switch (node.type) {
      case 'and':
      case 'or':
      case 'proximity':
        node.clauses.forEach((clause) => walk(clause, field, negated, inTranslation));
        break;
      case 'not':
        walk(node.clause, field, true, inTranslation);
        break;
      case 'not-in':
        walk(node.clause, field, negated, inTranslation);
        walk(node.container, field, true, inTranslation);
        break;
      case 'field':
        walk(node.clause, node.field, negated, inTranslation || fieldOf(node.field).search.by === 'translation');
        break;
      case 'entity':
      case 'any':
        out.push({ field: node.field, node, negated, inTranslation });
        break;
      case 'year':
        out.push({ field: 'year', node, negated, inTranslation });
        break;
      default:
        out.push({ field, node: node as Text, negated, inTranslation });
    }
  };
  if (tree) walk(tree, null, false, false);
  return out;
}

/** The tree with each node replaced by what `change` gives for it (after its parts); null takes a node out. */
export function rewrite(node: Node, change: (node: Node, field: string | null) => Node | null, field: string | null = null): Node | null {
  const part = (clause: Node, of = field) => rewrite(clause, change, of);
  const parts = (clauses: Node[]) => clauses.map((clause) => part(clause)).filter((clause): clause is Node => clause !== null);
  let next: Node | null = node;
  switch (node.type) {
    case 'and':
    case 'or': {
      // An OR that becomes a part of an OR is its parts.
      const clauses = parts(node.clauses).flatMap((clause) => (clause.type === node.type ? clause.clauses : [clause]));
      next = clauses.length > 1 ? { ...node, clauses } : (clauses[0] ?? null);
      break;
    }
    case 'proximity': {
      const clauses = parts(node.clauses);
      next = clauses.length > 1 ? { ...node, clauses } : (clauses[0] ?? null);
      break;
    }
    case 'not': {
      const clause = part(node.clause);
      next = clause && { ...node, clause };
      break;
    }
    case 'not-in': {
      const clause = part(node.clause);
      const container = part(node.container);
      next = clause && container ? { ...node, clause, container } : clause;
      break;
    }
    case 'field': {
      const clause = part(node.clause, node.field);
      next = clause && (clause.type === 'entity' && clause.field === node.field ? clause : { ...node, clause });
      break;
    }
    default:
  }
  return next && change(next, field);
}

/** Whether the tree asks for something that is marked in the transcription: words, mentions, events (outside NOT). */
export function marksText(tree: Node | null): boolean {
  return leaves(tree).some(({ field, node, negated, inTranslation }) => {
    if (negated || inTranslation) return false;
    if (field === null) return true;
    const { search } = fieldOf(field);
    return isPositional(search) || (search.by === 'concept' && !!search.classes);
  });
}

/** Whether the tree searches the English translation anywhere. */
export const searchesTranslation = (tree: Node | null): boolean => leaves(tree).some((leaf) => leaf.inTranslation);

// --- Writing a tree as a query ------------------------------------------------------------

export interface Pill {
  /** The field of the query language: person, place, profession, concept, … */
  field: string;
  /** The key of the record in its index: place:GLOB2_937, thesaurus:<uuid>, person:Person_1, … */
  id: string;
  label: string;
}

/** A piece of a written query: text, or a picked record. */
export type Part = { text: string } | { pill: Pill };

/** A pill as the portal writes it: @{field|id|label}, each part percent-encoded. */
export const encodePill = ({ field, id, label }: Pill): string => `@{${[field, id, label].map(encodeURIComponent).join('|')}}`;

// `IN` too, because after a term `NOT IN` is read as one operator.
const KEYWORDS = ['AND', 'OR', 'NOT', 'IN', 'near', 'containing', 'notcontaining'];

// What would be read as something else at the start of a word gets a `\`: an operator, an IN that
// would make NOT IN with a NOT before it, and a - or + that would be taken off.
const escapeStart = (written: string) => (KEYWORDS.includes(written) || /^IN\\/.test(written) || /^[-+].*\p{L}/u.test(written) ? `\\${written}` : written);

// A word, with the characters that would end it or make it a wildcard escaped.
const escapeWord = (word: string) => escapeStart(word.replace(/[\s()[\]{}"/~^:\\@,*?]/g, '\\$&'));

// A wildcard pattern: its own escapes (`\*`) stay, other characters that would end the word get one.
const escapeWildcardWord = (pattern: string) => escapeStart(pattern.replace(/\\[\s\S]|[\s()[\]{}"/~^:@,]/g, (match) => (match.length === 2 ? match : `\\${match}`)));

// Writes a tree as the portal writes it (printQuery.ts): AND as a space, and brackets where they
// are needed or help reading: `(peper OR nagelen) Banda`.
function write(node: Node, out: Part[]): void {
  const text = (value: string) => out.push({ text: value });
  const group = (clause: Node) => {
    text('(');
    write(clause, out);
    text(')');
  };
  // A clause of AND, OR or a proximity group: an AND inside them gets brackets.
  const operand = (clause: Node) => (clause.type === 'and' ? group(clause) : write(clause, out));
  // The clause of NOT, and either side of NOT IN: anything but a single term gets brackets.
  const tight = (clause: Node) => (clause.type === 'and' || clause.type === 'or' || clause.type === 'not-in' ? group(clause) : write(clause, out));
  const list = (clauses: Node[], separator: string, each: (clause: Node) => void) =>
    clauses.forEach((clause, at) => {
      if (at) text(separator);
      each(clause);
    });
  switch (node.type) {
    case 'term':
      return void text(escapeWord(node.value));
    case 'phrase':
      return void text(`"${node.value.replace(/["\\]/g, '\\$&')}"${node.slop !== undefined ? `~${node.slop}` : ''}`);
    case 'wildcard':
      return void text(escapeWildcardWord(node.value));
    case 'fuzzy':
      return void text(`${escapeWord(node.value)}~${node.distance ?? ''}`);
    case 'regex':
      return void text(`/${node.value.replace(/\//g, '\\/')}/`);
    case 'and':
      return list(node.clauses, ' ', (clause) => (clause.type === 'or' ? group(clause) : operand(clause)));
    case 'or':
      return list(node.clauses, ' OR ', operand);
    case 'not':
      text('NOT ');
      return tight(node.clause);
    case 'not-in':
      tight(node.clause);
      text(' NOT IN ');
      return tight(node.container);
    case 'proximity':
      text('(');
      list(node.clauses, ' ', operand);
      return void text(`)~${node.distance}`);
    case 'field':
      text(`${node.field}:`);
      // A field takes a word as it is, and anything else in brackets: translation:((pepper cloves)~5).
      return TEXT_TYPES.has(node.clause.type) || node.clause.type === 'entity' ? write(node.clause, out) : group(node.clause);
    case 'any':
      return void text(`${node.field}:*`);
    case 'year':
      return void text(`year:${node.from === node.to ? node.from : `${node.from}-${node.to}`}`);
    case 'entity':
      return void out.push({ pill: { field: node.field, id: node.id, label: node.label } });
  }
}

/** The tree as a query in pieces: text and pills. Read again, it is the same tree. */
export function toParts(tree: Node | null): Part[] {
  const out: Part[] = [];
  if (tree) write(tree, out);
  // Text pieces next to each other become one.
  return out.reduce<Part[]>((merged, part) => {
    const last = merged.at(-1);
    if ('text' in part && last && 'text' in last) last.text += part.text;
    else merged.push('text' in part ? { text: part.text } : part);
    return merged;
  }, []);
}

/** The tree as a query, as the search bar of the portal holds it. */
export const toQuery = (tree: Node | null): string => toParts(tree).map((part) => ('pill' in part ? encodePill(part.pill) : part.text)).join('');
