// What the reference data says about a record or concept, in short, with the page where a user
// reads the rest: context for an answer. A concept has its definition (with its source), its other
// labels, its vocabulary and what it is below, all from the thesaurus index; a place its names,
// types, coordinates and what it is part of; a person, ship, organisation or polity its names,
// years, types and places.
//
// The page of a record is its object card on the portal: the definition of a concept, the names,
// dates, statuses and sources of a person or ship. Every id that a tool returns has one.

import { config, type IndexKey } from '../config.ts';
import { conceptLabels } from './concepts.ts';
import { esSearch, splitTitles } from './es.ts';
import { esId, localId, objectCardUrl, parseId, uriFor, wayLeaves, wayLevels, type EntityKind } from './ids.ts';
import { labelsFor } from './lookup.ts';
import { placeGraph, placeName } from './places.ts';
import { displayName, INDEX_OF_KIND, recordKey, yearSpan } from './records.ts';

/** The page of a record or concept on the portal: its object card. */
export const recordPage = (kind: EntityKind, id: string): string => objectCardUrl(uriFor(kind, localId(id)));

/** How to make the page of any record from its key, for the ids that come without a link. */
export const RECORD_PAGES = `Every record and concept has a page on the portal (the definition of a concept; names, dates, types and sources of a person, place or ship): ${config.portalBase}/hdl:20.500.14722/<kind>:<id> (the address of the record, with the portal as host), with kind place, person, ship, group (an organisation), polity, thesaurus (a concept) or conversion, as in the tags of a text (person:Person_26312, thesaurus:<uuid>). Link the user to it when you name one.`;

const NAMES: Partial<Record<EntityKind, string>> = { thesaurus: 'concept', group: 'organisation' };

/**
 * The definition of a concept from its descriptions in the index: the text before the note on
 * where it is from, an English one first, with the reference it cites.
 */
export function definitionOf(descriptions: unknown): { definition: string; source?: string } | null {
  const texts = (Array.isArray(descriptions) ? descriptions : descriptions ? [descriptions] : []).map(String).filter((text) => text.trim());
  const english = texts.find((text) => /\n(Source|Reference):|Paraphrased from|Cited from|\[Globalise translation\]/.test(text));
  const text = english ?? texts[0];
  if (!text) return null;
  const [definition] = text.split(/\n\s*\n/);
  const source = /\n(?:Reference|Referentie):\s*(.+)/.exec(text)?.[1]?.trim();
  return { definition: definition.trim().length > 500 ? `${definition.trim().slice(0, 500)}…` : definition.trim(), ...(source ? { source } : {}) };
}

/** The view of a record in its object index: years, classifications and places, with labels. */
export async function indexSummary(index: IndexKey, id: string): Promise<Record<string, unknown> | null> {
  const data = await esSearch<Record<string, any>>(index, { size: 1, query: { ids: { values: [recordKey(index, id)] } } });
  const s = data.hits.hits[0]?._source;
  if (!s) return null;
  const years = yearSpan(s);
  const conceptFields = Object.keys(s).filter((k) => k !== 'place' && Array.isArray(s[k]) && s[k].some((v: unknown) => typeof v === 'string' && v.startsWith('thesaurus:')));
  const placeFields = Object.keys(s).filter((k) => Array.isArray(s[k]) && s[k].some((v: unknown) => typeof v === 'string' && /(^|\|)place:/.test(v)));
  const labels = await conceptLabels(conceptFields.flatMap((f) => wayLeaves(s[f])));
  const graph = placeFields.length ? await placeGraph().catch(() => null) : null;
  const out: Record<string, unknown> = {};
  const names = splitTitles(s.title).filter((name) => name !== displayName(index, s, id));
  out.label = displayName(index, s, id);
  if (names.length) out.also_recorded_as = names.slice(0, 8);
  if (years.from) out.years = years.from === years.to ? `${years.from}` : `${years.from}–${years.to}`;
  for (const field of conceptFields) out[field] = wayLeaves(s[field]).map((c) => `${labels.get(c) ?? c} (${c})`);
  for (const field of placeFields) {
    out[field] = wayLeaves(s[field]).filter((p) => !/^https?:/.test(p)).map((p) => (graph?.nodes.has(p) ? placeName(graph, p) : p));
  }
  const geo = (s.place ?? []).filter((p: string) => /^https?:/.test(p));
  if (geo.length) out.places_elsewhere = geo;
  for (const field of ['shipOwner', 'polityRuler', 'polityDynasty', 'personPolity'] as const) if (s[field]?.length) out[field] = s[field];
  out.index = data.hits.hits[0]._index;
  return out;
}

export interface RecordContext {
  /** The key of the record: thesaurus:<uuid>, person:Person_26454. */
  record: string;
  kind: string;
  label: string;
  object_card_url: string;
  [more: string]: unknown;
}

async function describeConcepts(ids: string[]): Promise<RecordContext[]> {
  if (!ids.length) return [];
  const data = await esSearch<Record<string, any>>('concepts', { size: ids.length, _source: ['label', 'title', 'description', 'conceptPath', 'conceptScheme'], query: { ids: { values: ids.map((id) => esId('thesaurus', id)) } } });
  const sources = new Map(data.hits.hits.map((hit) => [localId(hit._id), hit._source]));
  const broaderOf = (s: Record<string, any>) => [...new Set(((s.conceptPath ?? []) as string[]).map((way) => wayLevels(way).at(-2)).filter((x): x is string => !!x))];
  const labels = await conceptLabels([...sources.values()].flatMap((s) => [...broaderOf(s), ...wayLeaves(s.conceptScheme)]));
  return ids.flatMap((id) => {
    const s = sources.get(id);
    if (!s) return [];
    const label = displayName('concepts', s, id);
    const other = splitTitles(s.title).filter((name) => name !== label);
    const definition = definitionOf(s.description);
    return [{
      record: esId('thesaurus', id),
      kind: 'concept',
      label,
      ...(other.length ? { other_labels: other.slice(0, 10) } : {}),
      ...(definition ? { definition: definition.definition, ...(definition.source ? { definition_from: definition.source } : {}) } : { definition: null }),
      ...(broaderOf(s).length ? { broader: broaderOf(s).map((b) => `${labels.get(b) ?? b} (${b})`) } : {}),
      ...(wayLeaves(s.conceptScheme).length ? { vocabularies: wayLeaves(s.conceptScheme).map((v) => labels.get(v) ?? v) } : {}),
      object_card_url: recordPage('thesaurus', id),
    }];
  });
}

async function describePlace(id: string): Promise<RecordContext | null> {
  const graph = await placeGraph().catch(() => null);
  const node = graph?.nodes.get(id);
  if (!graph || !node) return null;
  const types = await conceptLabels(node.classifications).catch(() => new Map<string, string>());
  return {
    record: esId('place', id),
    kind: 'place',
    label: node.label,
    ...(node.names.length > 1 ? { also_recorded_as: node.names.filter((name) => name !== node.label).slice(0, 8) } : {}),
    ...(node.classifications.length ? { types: node.classifications.map((c) => `${types.get(c) ?? c} (${c})`) } : {}),
    ...(node.point ? { coordinates: node.point } : {}),
    ...(node.country.length ? { modern_country: node.country } : {}),
    ...(node.parents.length ? { part_of: node.parents.map((p) => placeName(graph, p)) } : {}),
    documents_with_a_linked_mention: node.documents,
    object_card_url: recordPage('place', id),
  };
}

/**
 * What the reference data says about each of these records and concepts, in their order. One that
 * the indices do not have is left out.
 */
export async function describeRecords(refs: Array<{ kind: EntityKind; id: string }>): Promise<RecordContext[]> {
  const distinct = [...new Map(refs.map((ref) => [esId(ref.kind, ref.id), { kind: ref.kind, id: localId(ref.id) }])).values()];
  const concepts = await describeConcepts(distinct.filter((ref) => ref.kind === 'thesaurus').map((ref) => ref.id)).catch(() => []);
  const described = await Promise.all(
    distinct.map(async ({ kind, id }): Promise<RecordContext | null> => {
      if (kind === 'thesaurus') return concepts.find((concept) => concept.record === esId('thesaurus', id)) ?? null;
      if (kind === 'place') return describePlace(id).catch(() => null);
      const index = INDEX_OF_KIND[kind];
      const summary = index ? await indexSummary(index, id).catch(() => null) : null;
      if (!summary) return null;
      const { label, index: _index, ...rest } = summary;
      return { record: esId(kind, id), kind: NAMES[kind] ?? kind, label: String(label), ...rest, object_card_url: recordPage(kind, id) };
    }),
  );
  return described.filter((record): record is RecordContext => record !== null);
}

/**
 * The records behind addresses or keys, each as "label (kind:id)": what an annotation is linked
 * to, by its name. The key is the end of the address of its page. One that is no record of ours
 * stays as it is.
 */
export async function namedRecords(uris: string[]): Promise<Map<string, string>> {
  const parsed = uris.map((uri) => ({ uri, id: parseId(uri) })).filter((item): item is { uri: string; id: NonNullable<ReturnType<typeof parseId>> } => item.id !== null);
  const labels = new Map<string, string | null>();
  await Promise.all(
    [...new Set(parsed.map(({ id }) => id.kind))].map(async (kind) => {
      const index = INDEX_OF_KIND[kind];
      if (!index) return;
      const ids = parsed.filter(({ id }) => id.kind === kind).map(({ id }) => id.id);
      const found = kind === 'thesaurus' ? await conceptLabels(ids).catch(() => new Map<string, string>()) : await labelsFor(index, ids).catch(() => new Map<string, string | null>());
      for (const [id, label] of found) labels.set(esId(kind, id), label);
    }),
  );
  return new Map(uris.map((uri) => {
    const id = parsed.find((item) => item.uri === uri)?.id;
    const key = id ? esId(id.kind, id.id) : null;
    return [uri, key && labels.get(key) ? `${labels.get(key)} (${key})` : (key ?? uri)];
  }));
}
