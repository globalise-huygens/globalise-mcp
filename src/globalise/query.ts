// The query language of the search page of the Globalise portal (globalise.nl/search), read into
// a query tree. Follows packages/searchfield/src/lucene of globalise-research-portal-experimental
// (the grammar and its tree) and "Query language" in its MANUAL.md. Pure functions: no network.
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

import { anyTokens, fieldOf, findEventToken, findField, isPositional, type FieldDefinition } from './documentFields.ts';

export type Node =
  | { type: 'term'; value: string }
  | { type: 'phrase'; value: string; slop?: number }
  /** A word with `*` or `?`: the value is the pattern. */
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

// A character of a word: anything but white space and the signs of the language.
const WORD = String.raw`[^\s()\[\]{}"/~^:\\@,]`;
const WORD_RE = new RegExp(String.raw`^(?:${WORD}|\\.)+`, 's');
const OPERATOR_RE = new RegExp(String.raw`^(AND|OR|NOT)(?!${WORD}|\\|:)`);
const IN_RE = new RegExp(String.raw`^\s+IN(?!${WORD}|\\|:)`);
const PILL_RE = /^@\{([^|}]+)\|([^|}]+)\|([^}]+)\}/;

// Fields of this server before it took the query language of the portal: what to write now.
const FORMER_FIELDS: Record<string, string> = {
  annotation: 'For an event write event:<class>; for any mention of a kind person:*, place:*, ship:*.',
  role: 'For an occupation write profession:<label or id>; also status:, identity:, attribute:.',
};

const unescape = (text: string) => text.replace(/\\(.)/gs, '$1');
const hasPattern = (raw: string) => /(^|[^\\])(\\\\)*[*?]/.test(raw);

const all = (clauses: Node[]): Node | null => (clauses.length === 0 ? null : clauses.length === 1 ? clauses[0] : { type: 'and', clauses });

function join(type: 'and' | 'or', left: Node | null, right: Node | null): Node | null {
  if (!left || !right) return left ?? right;
  return { type, clauses: [...(left.type === type ? left.clauses : [left]), ...(right.type === type ? right.clauses : [right])] };
}

class Parser {
  private i = 0;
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
    while (this.i < this.src.length && /[\s,]/.test(this.src[this.i])) this.i += 1;
  }

  private operator(): { op: 'AND' | 'OR' | 'NOT' | 'NOT IN'; end: number } | null {
    this.skip();
    const match = OPERATOR_RE.exec(this.rest());
    if (!match) return null;
    const end = this.i + match[0].length;
    const into = match[1] === 'NOT' ? IN_RE.exec(this.src.slice(end)) : null;
    return into ? { op: 'NOT IN', end: end + into[0].length } : { op: match[1] as 'AND' | 'OR' | 'NOT', end };
  }

  private take(op: 'AND' | 'OR' | 'NOT' | 'NOT IN'): boolean {
    const found = this.operator();
    if (found?.op !== op) return false;
    this.i = found.end;
    return true;
  }

  /** The whole query; a closing bracket without an opening one is left out. */
  query(): Node | null {
    let tree: Node | null = null;
    for (;;) {
      tree = join('and', tree, this.sequence());
      if (this.i >= this.src.length) return tree;
      this.i += 1;
    }
  }

  /** Terms after each other, up to a closing bracket or the end: all of them. */
  sequence(): Node | null {
    const clauses: Node[] = [];
    for (;;) {
      this.skip();
      if (this.i >= this.src.length || this.src[this.i] === ')') break;
      const before = this.i;
      const node = this.or();
      if (node) clauses.push(node);
      // A sign that is nothing here (a stray ~, :, / or bracket of another kind) is left out.
      if (this.i === before) this.i += 1;
    }
    return all(clauses);
  }

  private or(): Node | null {
    let left = this.and();
    while (this.take('OR')) left = join('or', left, this.and());
    return left;
  }

  private and(): Node | null {
    let left = this.notIn();
    while (this.take('AND')) left = join('and', left, this.notIn());
    return left;
  }

  private notIn(): Node | null {
    let left = this.not();
    while (this.take('NOT IN')) {
      const container = this.container();
      if (!left) throw new Error('Put a term before NOT IN, as in batavia NOT IN place.');
      left = { type: 'not-in', clause: left, container };
    }
    return left;
  }

  // What follows NOT IN: a field by its name (place), any of it (place:*) or with a value.
  private container(): Node {
    this.skip();
    const word = WORD_RE.exec(this.rest());
    const field = word && this.src[this.i + word[0].length] !== ':' ? findField(unescape(word[0])) : undefined;
    if (field) {
      this.i += word![0].length;
      return { type: 'any', field: field.name };
    }
    const node = this.not();
    if (!node || (node.type !== 'any' && node.type !== 'field' && node.type !== 'entity')) throw new Error('Put a field after NOT IN, as in batavia NOT IN place.');
    return node;
  }

  private not(): Node | null {
    if (!this.take('NOT')) return this.primary();
    const clause = this.not();
    return clause ? { type: 'not', clause } : null;
  }

  private primary(): Node | null {
    this.skip();
    const node = this.primitive();
    // A boost (^2) only changes the order by relevance: it is left out.
    const boost = /^\^\d+(\.\d+)?/.exec(this.rest());
    if (boost) {
      this.i += boost[0].length;
      this.notes.push(`${boost[0]} (a boost) is ignored.`);
    }
    return node;
  }

  // `~` with an optional number, right after a term.
  private tilde(): number | undefined | null {
    const match = /^~(\d*)/.exec(this.rest());
    if (!match) return null;
    this.i += match[0].length;
    return match[1] ? Number(match[1]) : undefined;
  }

  private group(): Node | null {
    this.i += 1;
    const inner = this.sequence();
    if (this.src[this.i] !== ')') throw new Error('A bracket is not closed.');
    this.i += 1;
    const distance = this.tilde();
    if (distance === null) return inner;
    if (distance === undefined) throw new Error('Give ( … )~N a number of words, as in (paard zadel)~5.');
    return { type: 'proximity', distance, clauses: inner?.type === 'and' ? inner.clauses : inner ? [inner] : [] };
  }

  private phrase(): Node {
    const match = /^"((?:[^"\\]|\\.)*)"/s.exec(this.rest());
    if (!match) throw new Error('A quote is not closed.');
    this.i += match[0].length;
    const slop = this.tilde();
    return { type: 'phrase', value: unescape(match[1]), ...(typeof slop === 'number' ? { slop } : {}) };
  }

  private regex(): Node | null {
    const match = /^\/((?:[^/\\]|\\.)*)\//s.exec(this.rest());
    if (!match) return null;
    this.i += match[0].length;
    return { type: 'regex', value: match[1] };
  }

  private pill(field?: FieldDefinition): Node | null {
    const match = PILL_RE.exec(this.rest());
    if (!match) return null;
    this.i += match[0].length;
    let type: string;
    let id: string;
    let label: string;
    try {
      [type, id, label] = [match[1], match[2], match[3]].map(decodeURIComponent);
    } catch {
      throw new Error(`${match[0]} is not a picked record: write it as @{field|id|label}.`);
    }
    const of = field ?? findField(type);
    if (!of) {
      this.notes.push(`“${type}” is not a field; “${label}” is searched as text.`);
      return { type: 'phrase', value: label };
    }
    return { type: 'entity', field: of.name, id: id.slice(id.lastIndexOf('/') + 1) || id, label };
  }

  // A word: plain, with a wildcard, or with a `~` for letters that may differ.
  private word(): Text | null {
    const match = WORD_RE.exec(this.rest());
    if (!match) return null;
    this.i += match[0].length;
    const distance = this.tilde();
    if (distance !== null) return { type: 'fuzzy', value: unescape(match[0]), ...(distance !== undefined ? { distance } : {}) };
    return hasPattern(match[0]) ? { type: 'wildcard', value: match[0] } : { type: 'term', value: unescape(match[0]) };
  }

  private primitive(): Node | null {
    const ch = this.src[this.i];
    if (ch === '(') return this.group();
    if (ch === '"') return this.phrase();
    if (ch === '/') return this.regex();
    if (ch === '@') return this.pill();
    const name = WORD_RE.exec(this.rest());
    if (name && this.src[this.i + name[0].length] === ':') return this.field(name[0]);
    return this.word();
  }

  private field(rawName: string): Node | null {
    const field = findField(unescape(rawName));
    this.i += rawName.length + 1;
    if (!field) {
      // No field: the word as it is written, with what follows the colon (Comp:s is Compagnies).
      const value = WORD_RE.exec(this.rest());
      if (value) this.i += value[0].length;
      const former = FORMER_FIELDS[unescape(rawName).toLowerCase()];
      this.notes.push(`“${unescape(rawName)}:” is not a field; searched as text.${former ? ` ${former}` : ''}`);
      return { type: 'term', value: `${unescape(rawName)}${value ? `:${unescape(value[0])}` : ''}` };
    }
    while (/[ \t]/.test(this.src[this.i] ?? '')) this.i += 1;
    const ch = this.src[this.i];
    const value = ch === '(' ? this.group() : ch === '"' ? this.phrase() : ch === '/' ? this.regex() : ch === '@' ? this.pill(field) : this.word();
    if (!value) throw new Error(`Give “${field.name}:” a value, as in ${field.name}:${field.search.by === 'years' ? '1680-1690' : 'value'}.`);
    if (field.search.by === 'years') return toYears(value);
    if (value.type === 'wildcard' && value.value === '*') return { type: 'any', field: field.name };
    return value.type === 'entity' ? value : { type: 'field', field: field.name, clause: value };
  }
}

function toYears(value: Node): Node {
  const match = value.type === 'term' ? /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(value.value) : null;
  if (!match) throw new Error('year: takes a year or a period, as in year:1680 or year:1680-1690.');
  const [from, to] = [Number(match[1]), Number(match[2] ?? match[1])];
  if (from > to) throw new Error(`Put the earlier year first, as in year:${to}-${from}.`);
  return { type: 'year', from, to };
}

/** Reads a query. Throws, with what to write instead, for a query that can't be searched. */
export function parse(input: string): Parsed {
  const parser = new Parser(input ?? '');
  const tree = parser.query();
  if (tree) check(tree);
  return { tree, notes: [...new Set(parser.notes)] };
}

// --- What can't be searched ---------------------------------------------------------------

const TEXT_TYPES = new Set(['term', 'phrase', 'wildcard', 'fuzzy', 'regex']);
const isText = (node: Node): node is Text => TEXT_TYPES.has(node.type);

interface Inside {
  /** Inside ( … )~N or next to NOT IN: only what has a position in the text. */
  positions?: boolean;
  /** Inside the value of a field that is a text without annotations: translation, title. */
  textOf?: string;
}

const onlyWords = (name: string, textOf: string) =>
  `“${name}:” can’t be used inside ${textOf}:( … )${textOf === 'translation' ? ', because the translation isn’t annotated' : ''}. Put it outside the brackets.`;

function check(node: Node, inside: Inside = {}): void {
  switch (node.type) {
    case 'and':
    case 'or':
      node.clauses.forEach((clause) => check(clause, inside));
      return;
    case 'not':
      if (inside.positions) throw new Error('NOT can’t be used inside ( … )~N or next to NOT IN. Put it outside: (a b)~5 NOT c.');
      check(node.clause, inside);
      return;
    case 'proximity':
      if (node.clauses.length < 2) throw new Error('Put at least two terms in ( … )~N to search for them near each other.');
      if (node.distance > 1000) throw new Error('Words can be 1000 words apart at most.');
      node.clauses.forEach((clause) => check(clause, { ...inside, positions: true }));
      return;
    case 'not-in':
      if (inside.textOf) throw new Error(onlyWords('NOT IN', inside.textOf).replace('“NOT IN:”', 'NOT IN'));
      check(node.clause, { ...inside, positions: true });
      check(node.container, { ...inside, positions: true });
      return;
    case 'fuzzy':
      if ((node.distance ?? 0) > 2) throw new Error('A word can differ 2 letters at most: write ~1 or ~2.');
      return;
    case 'wildcard':
      if (!/[^*?\\]/.test(node.value)) throw new Error('Add letters to the wildcard, as in slav*.');
      return;
    case 'year':
      if (inside.positions) throw new Error('“year:” is not marked in the text, so it can’t be inside ( … )~N or next to NOT IN.');
      if (inside.textOf) throw new Error(onlyWords('year', inside.textOf));
      return;
    case 'field':
    case 'any':
    case 'entity': {
      const { name, search } = fieldOf(node.field);
      if (inside.textOf) throw new Error(onlyWords(name, inside.textOf));
      if (inside.positions && !isPositional(search)) throw new Error(`“${name}:” is not marked in the text, so it can’t be inside ( … )~N or next to NOT IN.`);
      if (node.type === 'any') {
        if (isPositional(search) && !anyTokens(search).length) throw new Error(`“${name}:*” can’t be searched. Give “${name}:” a value.`);
        return;
      }
      if (node.type === 'field') checkValue(name, search.by, node.clause, inside);
      return;
    }
    default:
  }
}

// The value of a field: words for a name or a text, a word or phrase for anything else.
function checkValue(name: string, by: FieldDefinition['search']['by'], value: Node, inside: Inside): void {
  if (by === 'translation' || by === 'text') return check(value, { textOf: name });
  const each = (clause: Node): void => {
    if (clause.type === 'and' || clause.type === 'or') return clause.clauses.forEach(each);
    if (clause.type === 'proximity' && by === 'mention') return clause.clauses.forEach(each);
    if (clause.type === 'not') {
      if (by === 'mention' || inside.positions) throw new Error(`NOT can’t be used inside “${name}:( … )” here. Put it outside the brackets, as in ${name}:a NOT ${name}:b.`);
      return each(clause.clause);
    }
    if (clause.type === 'entity') return;
    if (!isText(clause)) throw new Error(`Between the brackets of “${name}:( … )” only words can stand, not a field, a year or NOT IN.`);
    check(clause);
    if (by !== 'mention' && (clause.type === 'fuzzy' || clause.type === 'regex')) throw new Error(`“${name}:” takes a word, a phrase or a word with a wildcard, not a ~ or a regular expression.`);
    if (by === 'event' && !(clause.type !== 'wildcard' && findEventToken(clause.value))) {
      throw new Error(`“${clause.value}” is not an event class or an event category. See globalise_about (topic query_syntax) for the classes, e.g. event:Arriving or event:"Conflict & violence".`);
    }
  };
  each(value);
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
      next = clause && (clause.type === 'entity' ? clause : { ...node, clause });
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

const escapeWord = (word: string) => word.replace(/[\s()[\]{}"/~^:\\@,]/g, '\\$&');

// How tight a node binds: a node inside one that binds tighter gets brackets.
const LEVEL = { and: 0, or: 1, AND: 2, 'not-in': 3, not: 4 } as const;

function write(node: Node, level: number, out: Part[]): void {
  const text = (value: string) => out.push({ text: value });
  const bracketed = (own: number, body: () => void) => {
    if (level > own) text('(');
    body();
    if (level > own) text(')');
  };
  const list = (clauses: Node[], separator: string, inner: number) =>
    clauses.forEach((clause, at) => {
      if (at) text(separator);
      write(clause, inner, out);
    });
  switch (node.type) {
    case 'term':
      return void text(escapeWord(node.value));
    case 'phrase':
      return void text(`"${node.value.replace(/["\\]/g, '\\$&')}"${node.slop !== undefined ? `~${node.slop}` : ''}`);
    case 'wildcard':
      return void text(node.value);
    case 'fuzzy':
      return void text(`${escapeWord(node.value)}~${node.distance ?? ''}`);
    case 'regex':
      return void text(`/${node.value}/`);
    case 'and':
      // Inside an OR the AND is written out: a space binds looser than OR.
      return level === LEVEL.AND ? list(node.clauses, ' AND ', LEVEL['not-in']) : bracketed(LEVEL.and, () => list(node.clauses, ' ', LEVEL.or));
    case 'or':
      return bracketed(LEVEL.or, () => list(node.clauses, ' OR ', LEVEL.AND));
    case 'not':
      return bracketed(LEVEL.not, () => {
        text('NOT ');
        write(node.clause, LEVEL.not + 1, out);
      });
    case 'not-in':
      return bracketed(LEVEL['not-in'], () => {
        write(node.clause, LEVEL.not, out);
        text(' NOT IN ');
        write(node.container, LEVEL.not + 1, out);
      });
    case 'proximity':
      text('(');
      list(node.clauses, ' ', LEVEL.or);
      return void text(`)~${node.distance}`);
    case 'field': {
      text(`${node.field}:`);
      // The translation is written with brackets, as the portal documents it: translation:(pepper).
      const simple = TEXT_TYPES.has(node.clause.type) && fieldOf(node.field).search.by !== 'translation';
      if (!simple) text('(');
      write(node.clause, LEVEL.and, out);
      if (!simple) text(')');
      return;
    }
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
  if (tree) write(tree, LEVEL.and, out);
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
