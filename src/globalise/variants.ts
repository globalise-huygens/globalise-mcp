// Spelling variants of the plain words of a query, from kweepeer: the service that the search page
// of the portal asks (queryExpansion/ in globalise-research-portal-experimental). It answers with
// variants from a historical lexicon (INT Historisch Lexicon) and from word embeddings of the
// corpus. As in the portal: only plain words get variants (not a phrase in quotes, a word with a
// wildcard or a ~, a number, the value of a field, or either side of NOT IN), each variant is
// searched as written, and what the embeddings score under 0.5 is left out (they give neighbours
// for any word, also for one they do not know).

import { config } from '../config.ts';
import { fetchJson } from '../util/http.ts';
import type { Node } from './query.ts';

/** The most words of a query that are searched with their variants; the words after these as written. */
const MAX_WORDS = 50;
const MIN_SCORE = 0.5;
const TIMEOUT_MS = 5_000;
const MODULES = 'embeddings,inthislex';

export const VARIANTS_SOURCE = `${config.kweepeerBase} (INT Historisch Lexicon and Globalise word embeddings), as the search page of the portal uses it`;

// With a letter: a number or punctuation has no spelling variants.
const isWord = (value: string) => /\p{L}/u.test(value);

/** The query with each of its plain words replaced. */
function mapWords(node: Node, replace: (word: Extract<Node, { type: 'term' }>) => Node): Node {
  switch (node.type) {
    case 'term':
      return isWord(node.value) ? replace(node) : node;
    case 'and':
    case 'or':
    case 'proximity':
      return { ...node, clauses: node.clauses.map((clause) => mapWords(clause, replace)) };
    case 'not':
      return { ...node, clause: mapWords(node.clause, replace) };
    default:
      return node;
  }
}

/** The plain words of a query that can have spelling variants, as they are written, the first fifty. */
export function expandableWords(tree: Node | null): string[] {
  const words = new Set<string>();
  if (tree) mapWords(tree, (word) => (words.add(word.value), word));
  return [...words].slice(0, MAX_WORDS);
}

interface Expansion {
  terms: Record<string, Array<{ expansions: string[]; scores?: number[]; source_id: string }>>;
}

/**
 * The variants of words, per word in small letters; a word without variants is not in the answer.
 * Kweepeer is asked for the words as they are written, as the portal asks: it knows other
 * variants for Paard than for paard.
 */
export async function fetchVariants(words: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!words.length) return out;
  const url = `${config.kweepeerBase}?${new URLSearchParams({ q: words.join(' '), include: MODULES })}`;
  const data = await fetchJson<Expansion>(url, { timeoutMs: TIMEOUT_MS });
  const asked = new Set(words.map((word) => word.toLowerCase()));
  for (const [term, sources] of Object.entries(data.terms ?? {})) {
    const word = term.toLowerCase();
    if (!asked.has(word)) continue;
    const variants = sources.flatMap(({ expansions, scores }) => (scores?.length === expansions.length ? expansions.filter((_, i) => scores[i] >= MIN_SCORE) : expansions));
    // The index has its words in small letters: Paard is paard. A word written twice, with and without a capital, has the variants of both.
    const distinct = [...new Set([...(out.get(word) ?? []), ...variants.map((variant) => variant.trim().toLowerCase())])].filter((variant) => variant && variant !== word).sort();
    if (distinct.length) out.set(word, distinct);
  }
  return out;
}

/** The query with every plain word also searched in its variants: the word, or any of them as written. */
export function withVariants(tree: Node, variants: Map<string, string[]>): Node {
  return mapWords(tree, (word) => {
    const found = variants.get(word.value.toLowerCase()) ?? [];
    return found.length ? { type: 'or', clauses: [word, ...found.map((value): Node => ({ type: 'phrase', value }))] } : word;
  });
}
