// The same search on the search page of the Globalise portal (globalise.nl/search), so that a user
// can open, check and continue it. The portal writes a suggestion that was picked in the search bar
// (a "pill") as @{field|id|label}, each part percent-encoded (encodeEntityToken in
// packages/searchfield/src/entityToken.ts of globalise-research-portal-experimental), and the whole
// query as the q parameter of the url: see "The url" and "Copy and paste" in its MANUAL.md.
//
// The MCP query language is close to the portal's, but not the same. Where a part of an MCP search
// has no counterpart in the portal it is left out of the link, and `not_in_link` says so; where the
// portal searches a part differently, `differences` says how.

import { config } from '../config.ts';
import { conceptLabels } from './concepts.ts';
import { esId, localId, type EntityKind } from './ids.ts';
import { labelsFor } from './lookup.ts';
import { annotationTypesOf, isRawToken, languageCode, languageName } from './documentFields.ts';
import { canonicalAnnotationType, type Chip, type FieldKey, type Node, type ProxItem } from './query.ts';

export interface Pill {
  /** The field of the portal's query language: person, place, profession, concept, … */
  field: string;
  /** The key of the record: place:GLOB2_937, thesaurus:<uuid>, person:Person_1, … */
  id: string;
  label: string;
}

type Part = { text: string } | { pill: Pill };

export interface PortalSearch {
  /** Opens the search on globalise.nl. */
  url: string;
  /** The query as the search bar holds it: pasted into the bar, the @{…} parts become pills again. */
  query: string;
  /** A markdown link that shows the query as the search bar does: text in code, pills with an icon. */
  markdown: string;
  /** Parts of this MCP search that the portal cannot search, so the link leaves them out. */
  not_in_link?: string[];
  /** How the portal searches some parts differently, so its numbers can differ. */
  differences?: string[];
}

/** A pill as the portal writes it: @{field|id|label}, each part percent-encoded. */
export const encodePill = ({ field, id, label }: Pill): string => `@{${[field, id, label].map(encodeURIComponent).join('|')}}`;

const ICONS: Record<string, string> = {
  person: '👤', profession: '👤', status: '👤', identity: '👤',
  place: '📍', origin: '📍',
  ship: '⛵', organisation: '🏛️', polity: '👑',
  concept: '🏷️', doctype: '🏷️', event: '⚡',
};

/** The tabs of the portal's search page, by the MCP's name for an index. */
export const PORTAL_TABS: Record<string, string> = {
  persons: 'persons', places: 'places', ships: 'ships', organisations: 'organisations',
  polities: 'polities', conversions: 'conversions', concepts: 'concepts',
};

const PILL_KIND: Partial<Record<FieldKey, EntityKind>> = {
  place: 'place', person: 'person', ship: 'ship', organisation: 'group', polity: 'polity',
};

// The annotation types that are no events have a field of their own in the portal.
const ENTITY_TYPES: Record<string, string | null> = {
  Person: 'person:*', Place: 'place:*', Group: 'organisation:*', HumanMadeObject: 'ship:*', Voyage: 'voyage:*',
  PersistentItem: null, Dimension: null, TimeSpan: null,
};

const quoteValue = (value: string) => (/[\s()"]/.test(value) ? `"${value.replace(/"/g, '')}"` : value);

/** Words of the MCP query, as the portal reads them. */
const plainWords = (words: string[]) => words.join(' ');

interface Labels {
  concepts: Map<string, string>;
  records: Map<string, string | null>;
}

class Builder {
  notInLink: string[] = [];
  differences = new Set<string>();
  private labels: Labels;
  constructor(labels: Labels) {
    this.labels = labels;
  }

  chip(chip: Chip): Part[] {
    const { fieldKey, value, id } = chip;
    const pillKind = PILL_KIND[fieldKey];
    if (pillKind && id) {
      const field = fieldKey;
      if (fieldKey !== 'place') this.differences.add('A picked person, ship, organisation or polity is found by the spellings of its record inside a mention of its kind; the MCP matches the spellings anywhere in the text.');
      return [{ pill: { field, id: esId(pillKind, localId(id)), label: this.labels.records.get(`${fieldKey}:${localId(id)}`) ?? value } }];
    }
    switch (fieldKey) {
      case 'place':
      case 'person':
      case 'ship':
      case 'organisation':
      case 'polity':
        return [{ text: `${fieldKey}:${quoteValue(value)}` }];
      case 'within':
        this.notInLink.push(`the region ${value} (every place in it): the portal's documents search finds a place itself, not the places within it, so the link searches without the region`);
        return [];
      case 'role':
        if (id) {
          this.differences.add('role: with a concept is that concept itself in the MCP; the link uses profession:, which also finds the occupations below it.');
          return [{ pill: { field: 'profession', id: esId('thesaurus', id), label: this.labels.concepts.get(id) ?? value } }];
        }
        return [{ text: `role:${quoteValue(value)}` }];
      case 'profession':
      case 'concept':
      case 'documenttype': {
        const field = fieldKey === 'documenttype' ? 'doctype' : fieldKey;
        if (id) return [{ pill: { field, id: esId('thesaurus', id), label: this.labels.concepts.get(id) ?? value } }];
        return [{ text: `${field}:${quoteValue(value)}` }];
      }
      case 'annotation': {
        // A token as the index writes it: the portal reads placeId:, personId: and type: (its earlier fields).
        if (isRawToken(value)) {
          if (/^(placeId|personId):/.test(value.trim())) return [{ text: value.trim() }];
          this.notInLink.push(`annotation:${value}: the portal has no field for this token; the link searches without it`);
          return [];
        }
        const type = canonicalAnnotationType(value);
        if (type && type in ENTITY_TYPES) {
          const field = ENTITY_TYPES[type];
          if (field) return [{ text: field }];
          this.notInLink.push(`annotation:${value}: the portal has no field for this type of annotation; the link searches without it`);
          return [];
        }
        // event: takes an event type by its name or label, and a category by its label, as the MCP does.
        if (type || annotationTypesOf(value)) return [{ text: `event:${quoteValue(type ?? value)}` }];
        return [{ text: `event:${quoteValue(value)}` }];
      }
      case 'language': {
        // The portal reads a language by its English name or its code.
        const code = languageCode(value);
        const name = languageName(code);
        return [{ text: `language:${quoteValue(languageCode(name) === code ? name : code)}` }];
      }
      default:
        return [{ text: `${fieldKey}:${quoteValue(value)}` }];
    }
  }

  proxItem(item: ProxItem): Part[] {
    if (item.kind === 'word') return [{ text: item.fuzzy ? `${item.text}~${item.fuzzy === 'AUTO' ? '1' : item.fuzzy}` : item.text }];
    if (item.kind === 'phrase') return [{ text: `"${item.text}"` }];
    return this.chip(item);
  }

  /**
   * The portal binds NOT, AND and OR tighter than a space, so `a b OR c` there is `a AND (b OR c)`,
   * while the MCP reads `(a b) OR c`. Inside an OR every AND is written out, and an OR that stands
   * next to other terms gets brackets.
   */
  node(node: Node, inOr = false, alone = true): Part[] {
    const and = inOr ? ' AND ' : ' ';
    switch (node.t) {
      case 'words':
        if (node.words.length === 1 && node.words[0] === '*') return [];
        if (node.words.some((w) => !w.startsWith('"') && !/[*?~]/.test(w))) {
          this.differences.add('The portal also searches a plain word in its spelling variants, so it can find more documents than the MCP, which searches the word as written.');
        }
        return [{ text: node.words.join(and) }];
      case 'field':
        return this.chip(node.chip);
      case 'prox': {
        // The portal needs two terms in ( … )~N: with one left (a region was dropped), it is that term alone.
        const items = node.items.map((item) => this.proxItem(item)).filter((parts) => parts.length);
        if (items.length < 2) {
          if (items.length && node.items.length > 1) this.notInLink.push(`the proximity ~${node.slop}: with the region left out only one term remains, so the link searches for it anywhere in the document`);
          return items[0] ?? [];
        }
        return [{ text: '(' }, ...join(items, ' '), { text: `)~${node.slop}` }];
      }
      case 'translation': {
        // The portal searches translation:( … ) as the MCP does; what is inside is plain text there.
        const inner = node.inner ? this.node(node.inner, false, true) : [];
        const text = inner.map((part) => ('text' in part ? part.text : '')).join('');
        if (inner.some((part) => 'pill' in part)) this.notInLink.push('picked records inside translation:( … ): the translation has no annotations, so they are left out of it');
        return text.trim() ? [{ text: `translation:(${text.trim()})` }] : [];
      }
      case 'not': {
        const inner = this.node(node.inner, false, false);
        const group = node.inner.t === 'and' || node.inner.t === 'or' || (node.inner.t === 'words' && node.inner.words.length > 1);
        return inner.length ? [{ text: group ? 'NOT (' : 'NOT ' }, ...inner, ...(group ? [{ text: ')' }] : [])] : [];
      }
      case 'and':
        return join(node.parts.map((part) => this.node(part, inOr, false)), and);
      case 'or': {
        const parts = join(node.parts.map((part) => this.node(part, true, false)), ' OR ');
        return !alone && parts.length ? [{ text: '(' }, ...parts, { text: ')' }] : parts;
      }
    }
  }
}

function join(groups: Part[][], separator: string): Part[] {
  const out: Part[] = [];
  for (const group of groups.filter((g) => g.length)) {
    if (out.length) out.push({ text: separator });
    out.push(...group);
  }
  return out;
}

/** Text parts next to each other become one. */
function merge(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if ('text' in part && last && 'text' in last) last.text += part.text;
    else out.push('text' in part ? { text: part.text } : part);
  }
  return out;
}

const escapeMarkdown = (text: string) => text.replace(/([\\`*_[\]<>|~])/g, '\\$1');

/** The query as markdown: text in code (as the search bar shows it), each pill as its icon and name. */
export function queryMarkdown(parts: Part[]): string {
  return merge(parts)
    .map((part) => {
      if ('pill' in part) return `${ICONS[part.pill.field] ?? '🔹'} ${part.pill.field}: **${escapeMarkdown(part.pill.label)}**`;
      const text = part.text.trim().replace(/`/g, "'");
      return text ? `\`${text}\`` : '';
    })
    .filter(Boolean)
    .join(' ');
}

export interface PortalSearchInput {
  /** The parsed MCP query; its chips are resolved (ids filled in). */
  tree?: Node | null;
  /** Criteria outside the query (entities, settlement, inventory, document type, …), resolved. */
  chips?: Chip[];
  /** Extra pills that are no chips (the reference-data tools); the pills of an array are alternatives (OR). */
  pills?: Array<Pill | Pill[]>;
  /** Extra text for the query, e.g. a name. */
  text?: string;
  yearFrom?: number;
  yearTo?: number;
  /** The tab of the search page; without it the documents. */
  tab?: string;
  /** Parts of the MCP search that the link cannot hold. */
  notInLink?: string[];
  differences?: string[];
}

/** The search on globalise.nl/search, with a link, the query as the bar holds it, and markdown. */
export async function portalSearch(input: PortalSearchInput): Promise<PortalSearch> {
  const chips = [...collect(input.tree ?? null), ...(input.chips ?? [])];
  const builder = new Builder(await labelsOf(chips));
  const groups: Part[][] = [];
  const alone = !(input.chips?.length || input.pills?.length || input.text || input.yearFrom !== undefined || input.yearTo !== undefined);
  if (input.tree) groups.push(builder.node(input.tree, false, alone));
  for (const chip of input.chips ?? []) groups.push(builder.chip(chip));
  for (const pill of input.pills ?? []) {
    const alternatives = (Array.isArray(pill) ? pill : [pill]).map((p): Part[] => [{ pill: p }]);
    if (alternatives.length > 1) groups.push([{ text: '(' }, ...join(alternatives, ' OR '), { text: ')' }]);
    else if (alternatives.length) groups.push(alternatives[0]);
  }
  if (input.text) groups.push([{ text: input.text }]);
  if (input.yearFrom !== undefined || input.yearTo !== undefined) groups.push([{ text: `year:${input.yearFrom ?? 1500}-${input.yearTo ?? 1900}` }]);
  const parts = merge(join(groups, ' '));

  const query = parts.map((part) => ('pill' in part ? encodePill(part.pill) : part.text)).join('').trim();
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (input.tab) params.set('tab', input.tab);
  const url = `${config.portalBase}/search${params.size ? `?${params}` : ''}`;
  const shown = queryMarkdown(parts) || '`(everything)`';
  const tab = input.tab ? ` · tab: ${input.tab}` : '';

  const notInLink = [...builder.notInLink, ...(input.notInLink ?? [])];
  const differences = [...builder.differences, ...(input.differences ?? [])];
  return {
    url,
    query,
    markdown: `[🔎 ${shown}${tab}](${url})`,
    ...(notInLink.length ? { not_in_link: notInLink } : {}),
    ...(differences.length ? { differences } : {}),
  };
}

function collect(tree: Node | null, out: Chip[] = []): Chip[] {
  if (!tree) return out;
  if (tree.t === 'field') out.push(tree.chip);
  else if (tree.t === 'not') collect(tree.inner, out);
  else if (tree.t === 'and' || tree.t === 'or') tree.parts.forEach((part) => collect(part, out));
  else if (tree.t === 'prox') tree.items.forEach((item) => item.kind === 'field' && out.push(item));
  return out;
}

const RECORD_INDEX = { place: 'places', person: 'persons', ship: 'ships', organisation: 'organisations', polity: 'polities' } as const;

/** The names to show in the pills: one request per kind of record, and one for the concepts. */
async function labelsOf(chips: Chip[]): Promise<Labels> {
  const conceptIds = chips.filter((c) => c.id && ['role', 'profession', 'concept', 'documenttype'].includes(c.fieldKey)).map((c) => c.id!);
  const records = new Map<string, string | null>();
  const concepts = conceptIds.length ? await conceptLabels(conceptIds).catch(() => new Map<string, string>()) : new Map<string, string>();
  await Promise.all(
    (Object.keys(RECORD_INDEX) as Array<keyof typeof RECORD_INDEX>).map(async (field) => {
      const ids = chips.filter((c) => c.fieldKey === field && c.id).map((c) => localId(c.id!));
      if (!ids.length) return;
      const labels = await labelsFor(RECORD_INDEX[field], ids).catch(() => new Map<string, string | null>());
      for (const [id, label] of labels) records.set(`${field}:${localId(id)}`, label);
    }),
  );
  return { concepts, records };
}
