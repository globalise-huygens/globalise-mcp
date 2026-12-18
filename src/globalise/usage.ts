// How many documents a record or concept is found in by its id: one number, the same in every
// tool. It is the number that search_documents finds for the id: the documents whose text is
// linked to the record, and for a concept to it or to a concept below it.

import { anyToken, linkedQuery } from './compile.ts';
import { conceptToken } from './documentFields.ts';
import { countBody, countOf, esMsearch } from './es.ts';
import { esId, localId, type EntityKind } from './ids.ts';
import { conceptFamilies } from './lookup.ts';

export interface LinkedDocuments {
  /** Documents whose text is linked to the record; for a concept: to it or to a concept below it. Null when it could not be counted. */
  documents: number | null;
  /** A concept: the documents with a word linked to the concept itself. */
  itself?: number | null;
  /** A concept: the documents of this type, or of a type below it. */
  ofThisType?: number | null;
  /** A concept: how many concepts are below it. */
  conceptsBelow?: number;
}

export const LINKED_DOCUMENTS = {
  record: 'documents_with_a_linked_mention = the documents whose text links a mention to this record, in any spelling: what search_documents finds for its id (entities=[id], or the id after its field)',
  concept:
    'documents_with_a_linked_mention = the documents with a word that is linked to this concept or to a concept below it: what search_documents finds for its id (concept:<id>, entities=[id]); linked_to_this_concept_itself = those linked to the concept itself; documents_of_this_type = the documents of this type or a type below it (doctype:<id>)',
} as const;

/**
 * What the number of documents of an organisation or a polity says about how to search it: most
 * of them are linked nowhere, and the others not in every mention. Nothing for the other kinds.
 */
export function linkedAdvice(kind: EntityKind, documents: number | null): string {
  if (kind !== 'group' && kind !== 'polity') return '';
  const [one, many, fields] = kind === 'group' ? ['organisation', 'organisations', 'organisation:"…"'] : ['polity', 'polities', 'organisation:"…" or place:"…"'];
  if (documents === 0) return `no text is linked to this ${one}, as to most ${many}: search it by name, as the texts spell it (${fields})`;
  return kind === 'group'
    ? 'not every mention of an organisation is linked: record_matching of search_documents gives the number of documents with its names as well'
    : 'few mentions of polities are linked, so also search by name (record_matching of search_documents gives the number of documents with its names as well)';
}

/** The documents that the text links to each of these records and concepts, by `kind:id`; null for a kind that the text is not linked to. */
export async function linkedDocuments(refs: Array<{ kind: EntityKind; id: string }>): Promise<Map<string, LinkedDocuments | null>> {
  const concepts = refs.filter((ref) => ref.kind === 'thesaurus').map((ref) => localId(ref.id));
  const families = await conceptFamilies(concepts);
  const searches: Array<{ key: string; part: keyof LinkedDocuments; query: Record<string, unknown> }> = [];
  for (const { kind, id: given } of refs) {
    const id = localId(given);
    const key = esId(kind, id);
    const linked = linkedQuery(kind, id);
    if (!linked) continue;
    if (kind === 'thesaurus') {
      searches.push({ key, part: 'documents', query: anyToken((families.get(id) ?? [id]).map(conceptToken)) });
      searches.push({ key, part: 'itself', query: linked });
      searches.push({ key, part: 'ofThisType', query: { match_phrase: { documentTypeIdPaths: id } } });
    } else searches.push({ key, part: 'documents', query: linked });
  }
  const responses = await esMsearch(searches.map(({ query }) => ({ index: 'documents' as const, body: countBody(query) })));
  const out = new Map<string, LinkedDocuments | null>(refs.map(({ kind, id }) => [esId(kind, id), linkedQuery(kind, localId(id)) ? { documents: null } : null]));
  searches.forEach(({ key, part }, at) => {
    const response = responses[at];
    const found = out.get(key)!;
    (found[part] as number | null) = !response || 'error' in response ? null : countOf(response);
  });
  for (const id of concepts) out.get(esId('thesaurus', id))!.conceptsBelow = (families.get(id)?.length ?? 1) - 1;
  return out;
}
