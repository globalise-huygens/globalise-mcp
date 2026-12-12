// The same search on the search page of the Globalise portal (globalise.nl/search), so that a user
// can open, check and continue it. The MCP reads the query language of the portal (query.ts), so
// the link holds the query as it was searched, with every id as a picked record: a "pill", which
// the portal writes as @{field|id|label} ("The url" and "Copy and paste" in its MANUAL.md).
//
// What the portal does not have (a region: every place within a place, a box or a radius) is left
// out of the link, and `not_in_link` says so; `differences` says where the portal searches
// differently (it adds spelling variants to plain words).

import { config } from '../config.ts';
import { fieldOf } from './documentFields.ts';
import { encodePill, leaves, rewrite, toParts, type Node, type Part, type Pill } from './query.ts';
import { expandableWords } from './variants.ts';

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

/** The tabs with records of the portal's search page: they have the names of the kinds here. */
export const PORTAL_TABS: ReadonlySet<string> = new Set(['persons', 'places', 'ships', 'organisations', 'polities', 'conversions', 'concepts']);

const escapeMarkdown = (text: string) => text.replace(/([\\`*_[\]<>|~])/g, '\\$1');

/** The query as markdown: text in code (as the search bar shows it), each pill as its icon and name. */
export function queryMarkdown(parts: Part[]): string {
  return parts
    .map((part) => {
      if ('pill' in part) return `${fieldOf(part.pill.field)?.icon ?? '🔹'} ${part.pill.field}: **${escapeMarkdown(part.pill.label)}**`;
      const text = part.text.trim().replace(/`/g, "'");
      return text ? `\`${text}\`` : '';
    })
    .filter(Boolean)
    .join(' ');
}

export interface PortalSearchInput {
  /** The query of the search, with its ids looked up (lookup.ts). */
  tree?: Node | null;
  /** Records that are picked next to it (the reference-data tools); the pills of an array are alternatives (OR). */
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
  /** The plain words were searched with their spelling variants, as the portal does by itself. */
  withVariants?: boolean;
}

const SPELLING = 'The portal also searches a plain word in its spelling variants (kweepeer), so it can find more documents than this search, which took the words as written (spelling_variants=true searches the variants too). Put a word in quotes in the search bar for the same search.';
const SPELLING_USED = 'The plain words were searched with their spelling variants, as the portal does by itself: the link has the words as written. On the portal a user can switch variants off one by one, which changes the number.';

/** The search on globalise.nl/search, with a link, the query as the bar holds it, and markdown. */
export function portalSearch(input: PortalSearchInput): PortalSearch {
  const notInLink = [...(input.notInLink ?? [])];
  const differences = [...(input.differences ?? [])];

  // The portal has no regions: what is about one is taken out of the query.
  const regions = new Set<string>();
  const tree = input.tree
    ? rewrite(input.tree, (node) => {
        if ((node.type !== 'field' && node.type !== 'entity') || fieldOf(node.field).search.by !== 'region') return node;
        const [value] = leaves(node);
        regions.add(value?.node.type === 'entity' ? value.node.label : String((value?.node as { value?: string })?.value ?? ''));
        return null;
      })
    : null;
  for (const region of regions) notInLink.push(`within:${region} (every place in it): the portal finds a place itself, not the places within it, so the link searches without the region`);
  // Only for the words that get variants there: not a number, and not what stands next to NOT IN.
  if (expandableWords(tree).length) differences.push(input.withVariants ? SPELLING_USED : SPELLING);

  const pill = ({ field, id, label }: Pill): Node => ({ type: 'entity', field, id, label });
  const clauses: Node[] = [
    ...(tree ? [tree] : []),
    ...(input.pills ?? []).flatMap((group): Node[] => {
      const alternatives = (Array.isArray(group) ? group : [group]).map(pill);
      return alternatives.length > 1 ? [{ type: 'or', clauses: alternatives }] : alternatives;
    }),
    ...(input.yearFrom !== undefined || input.yearTo !== undefined ? [{ type: 'year', from: input.yearFrom ?? 1500, to: input.yearTo ?? 1900 } as Node] : []),
  ];
  const parts = toParts(clauses.length > 1 ? { type: 'and', clauses } : (clauses[0] ?? null));
  if (input.text) {
    const last = parts.at(-1);
    if (last && 'text' in last) last.text += ` ${input.text}`;
    else parts.push({ text: `${parts.length ? ' ' : ''}${input.text}` });
  }

  const query = parts.map((part) => ('pill' in part ? encodePill(part.pill) : part.text)).join('').trim();
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (input.tab) params.set('tab', input.tab);
  const url = `${config.portalBase}/search${params.size ? `?${params}` : ''}`;
  const shown = queryMarkdown(parts) || '`(everything)`';
  const tab = input.tab ? ` · tab: ${input.tab}` : '';

  return {
    url,
    query,
    markdown: `[🔎 ${shown}${tab}](${url})`,
    ...(notInLink.length ? { not_in_link: notInLink } : {}),
    ...(differences.length ? { differences } : {}),
  };
}
