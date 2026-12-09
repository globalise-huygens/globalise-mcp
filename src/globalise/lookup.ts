// Labels for ids and ids for labels: the indexed fields mostly hold thesaurus and place ids,
// and typed field values (profession:koopman) need to be resolved to ids before searching.

import type { IndexKey } from '../config.ts';
import { LruCache } from '../util/cache.ts';
import { esSearch } from './es.ts';
import { localId, parseId } from './ids.ts';
import { allNames, displayName, recordKey } from './records.ts';
import { MAX_SPAN_PLACES, resolveRegion, type RegionSpec } from './places.ts';
import { languageCode, languageName, settlementParts } from './documentFields.ts';
import { type Chip, hasWildcard } from './query.ts';

const labelCache = new LruCache<string | null>(20_000, 6 * 60 * 60_000);

/** Looks up display labels (preferred labels; persons: first name) for bare ids in one object index. Unknown ids map to null. */
export async function labelsFor(index: IndexKey, ids: string[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids.filter(Boolean).map(localId))];
  const missing = unique.filter((id) => labelCache.get(`${index}:${id}`) === undefined);
  for (let i = 0; i < missing.length; i += 500) {
    const batch = missing.slice(i, i + 500);
    const data = await esSearch<Record<string, unknown>>(index, { size: batch.length, _source: ['label', 'title'], query: { ids: { values: batch.map((id) => recordKey(index, id)) } } });
    for (const hit of data.hits.hits) labelCache.set(`${index}:${localId(hit._id)}`, displayName(index, hit._source, localId(hit._id)));
    for (const id of batch) if (labelCache.get(`${index}:${id}`) === undefined) labelCache.set(`${index}:${id}`, null);
  }
  return new Map(ids.filter(Boolean).map((id) => [id, labelCache.get(`${index}:${localId(id)}`) ?? null]));
}

/** All names recorded for a record (preferred label first), from its object index. */
export async function variantsFor(index: IndexKey, id: string): Promise<string[]> {
  const data = await esSearch<Record<string, unknown>>(index, { size: 1, _source: ['label', 'title'], query: { ids: { values: [recordKey(index, id)] } } });
  const hit = data.hits.hits[0];
  return hit ? allNames(index, hit._source) : [];
}

/** Finds the thesaurus concept for a typed label (exact label preferred). */
export async function resolveConcept(value: string): Promise<{ id: string; label: string } | null> {
  const data = await esSearch<{ title: unknown; label?: unknown }>('concepts', { size: 30, _source: ['title', 'label'], query: { match_phrase: { title: value } } });
  const key = value.trim().toLowerCase();
  const hits = data.hits.hits;
  const exact = hits.find((hit) => allNames('concepts', hit._source).some((t) => t.toLowerCase() === key));
  const best = exact ?? hits[0];
  return best ? { id: localId(best._id), label: displayName('concepts', best._source, localId(best._id)) } : null;
}

/** Most concepts searched as one (personId:<id> each): more do not fit in a request to the search server. */
export const MAX_NARROWER = 350;

export interface ConceptFamily {
  /** The concept and the concepts below it that are searched. */
  ids: string[];
  /** Concepts below it in the thesaurus. */
  below: number;
  /** Concepts below it left out because there were too many (the least used by persons). */
  left_out: number;
}

const familyCache = new LruCache<ConceptFamily>(2_000, 6 * 60 * 60_000);

/**
 * A concept and every concept below it in the thesaurus (any way through it). The text tags a
 * person word with one concept (personId), so a search for "military occupations" asks for each
 * of them. A group with more than MAX_NARROWER keeps those that the person records use most.
 */
export async function conceptFamily(id: string): Promise<ConceptFamily> {
  const key = localId(id);
  return familyCache.getOrCompute(key, async () => {
    const data = await esSearch('concepts', { size: 5_000, _source: false, query: { match_phrase: { conceptPath: `thesaurus:${key}` } } });
    const below = [...new Set(data.hits.hits.map((hit) => localId(hit._id)).filter((other) => other !== key))];
    if (below.length + 1 <= MAX_NARROWER) return { ids: [key, ...below], below: below.length, left_out: 0 };
    const used = await personUse(key);
    const ranked = below.filter((other) => used.has(other)).sort((a, b) => (used.get(b) ?? 0) - (used.get(a) ?? 0)).slice(0, MAX_NARROWER - 1);
    return { ids: [key, ...ranked], below: below.length, left_out: below.length - ranked.length };
  });
}

/** Person records at or below each concept below this one (occupations, statuses, identities). */
async function personUse(id: string): Promise<Map<string, number>> {
  const fields = ['personOccupation', 'personStatus', 'personIdentity'];
  const include = `(.*\\|)?thesaurus:${id}(\\|.*)?`;
  const data = await esSearch('persons', {
    size: 0,
    aggs: Object.fromEntries(fields.map((field) => [field, { terms: { field: `${field}.tree`, include, size: 5_000 } }])),
  });
  const used = new Map<string, number>();
  for (const field of fields) {
    for (const bucket of data.aggregations?.[field]?.buckets ?? []) {
      const leaf = localId(String(bucket.key).split('|').at(-1) ?? '');
      used.set(leaf, Math.max(used.get(leaf) ?? 0, Number(bucket.doc_count)));
    }
  }
  return used;
}

const NAMED_INDEX: Partial<Record<Chip['fieldKey'], IndexKey>> = {
  person: 'persons',
  ship: 'ships',
  organisation: 'organisations',
  polity: 'polities',
};

export interface Resolution {
  field: string;
  input: string;
  resolvedTo?: string;
  method: string;
  /** For regions: which places were used, and how. */
  region?: RegionSummary;
}

export interface RegionSummary {
  description: string;
  places_in_region: number;
  places_linked_in_text: number;
  /** The places mentioned in most documents (documents across the whole corpus). */
  top_linked_places: string[];
  overlaps_followed?: string[];
  notes?: string[];
}

/** Resolves a region to the place ids to search for, with an account for the user. */
export async function regionIds(spec: RegionSpec, field = 'region'): Promise<{ ids: string[]; resolution: Resolution }> {
  const region = await resolveRegion(spec);
  const ids = region.linked.map((n) => n.id);
  const summary: RegionSummary = {
    description: region.description,
    places_in_region: region.members.length,
    places_linked_in_text: ids.length,
    top_linked_places: region.linked.slice(0, 12).map((n) => `${n.label} (${n.id}): ${n.documents} documents`),
    ...(region.overlapsFollowed.length
      ? { overlaps_followed: region.overlapsFollowed.slice(0, 15).map((o) => `${o.from} overlaps ${o.to}`).concat(region.overlapsFollowed.length > 15 ? [`… ${region.overlapsFollowed.length - 15} more`] : []) }
      : {}),
    ...(region.notes.length ? { notes: region.notes } : {}),
  };
  if (!ids.length) {
    throw new Error(`The region ${region.description} contains ${region.members.length} place record(s), but none of them is linked to mentions in the text, so no document can match. Try a larger region or explore_places to see what it contains.`);
  }
  return {
    ids,
    resolution: {
      field,
      input: JSON.stringify(spec),
      resolvedTo: `${ids.length} place ids`,
      method: 'region → every place record inside it (part-of hierarchy and/or coordinates) → mentions linked to any of those ids in the text',
      region: summary,
    },
  };
}

/**
 * Fills in ids and spelling variants on chips, so that e.g. `profession:koopman` becomes a
 * concept id and `ship:gzm_ship0511` becomes every recorded name of that ship. Mutates the chips.
 * Returns a human-readable account of what was resolved and how, for transparency.
 */
export async function resolveChips(chips: Chip[]): Promise<Resolution[]> {
  const notes: Resolution[] = [];
  await Promise.all(
    chips.map(async (chip) => {
      if (chip.id || hasWildcard(chip.value)) return;
      const parsed = parseId(chip.value);
      const named = NAMED_INDEX[chip.fieldKey];

      if (chip.fieldKey === 'within') {
        const { ids, resolution } = await regionIds({ within: chip.value }, 'within');
        if (ids.length > MAX_SPAN_PLACES) {
          resolution.region!.notes = [...(resolution.region!.notes ?? []), `Large region (${ids.length} places): inside a proximity group only the ${MAX_SPAN_PLACES} most mentioned places are used.`];
        }
        chip.ids = ids;
        chip.id = chip.value;
        notes.push(resolution);
        return;
      }

      if (chip.fieldKey === 'place') {
        if (parsed?.kind === 'place') {
          chip.id = parsed.id;
          notes.push({ field: 'place', input: chip.value, resolvedTo: parsed.id, method: 'exact place id: matches every spelling tagged with this place in the text' });
        } else {
          notes.push({ field: 'place', input: chip.value, method: 'spelling match within text tagged as Place (no id): other spellings of the same place are missed; use search_reference_data to find the place id' });
        }
        return;
      }

      if (named) {
        if (parsed && parsed.kind !== 'thesaurus') {
          const variants = await variantsFor(named, parsed.id);
          if (variants.length) {
            chip.variants = variants;
            chip.id = parsed.id;
            notes.push({ field: chip.fieldKey, input: chip.value, resolvedTo: variants.join(' | '), method: 'record id → all recorded spellings, matched as phrases in the text (named entities are not linked by id in the text yet; homonyms will also match)' });
            return;
          }
        }
        notes.push({ field: chip.fieldKey, input: chip.value, method: 'literal phrase match in the text (no record id given): spelling variants and HTR errors are missed' });
        return;
      }

      if (chip.fieldKey === 'language') {
        const code = languageCode(chip.value);
        notes.push({ field: 'language', input: chip.value, resolvedTo: `${code} (${languageName(code)})`, method: 'language of the document (ISO 639-3 code in the index); a document can have several' });
        return;
      }

      if (chip.fieldKey === 'settlement') {
        notes.push({ field: 'settlement', input: chip.value, resolvedTo: settlementParts(chip.value).join(' | '), method: 'place of writing by name (exact, any case); a document sent from more than one settlement ("Batavia,Surat") is found by each of them' });
        return;
      }

      if (['role', 'profession', 'concept', 'documenttype'].includes(chip.fieldKey)) {
        let resolved: { id: string; label?: string; method: string } | null = null;
        if (parsed?.kind === 'thesaurus') resolved = { id: parsed.id, method: 'thesaurus concept id' };
        else {
          // A label can be in several vocabularies ("military occupations" in Occupations and in a
          // glossary): take the most used, and say which others there are. concepts.ts imports
          // this module, hence the import here.
          const { resolveConceptInput } = await import('./concepts.ts');
          const concept = await resolveConceptInput(chip.value).catch(() => null);
          if (concept) {
            const others = concept.alternatives?.length ? `; other concepts with this label: ${concept.alternatives.map((a) => `${a.label} (${a.id}${a.vocabulary ? `, ${a.vocabulary}` : ''})`).join(', ')}` : '';
            resolved = { id: concept.id, label: concept.label, method: `${concept.method}${others}` };
          }
        }
        if (!resolved) {
          notes.push({ field: chip.fieldKey, input: chip.value, method: 'no thesaurus concept found for this label' });
          return;
        }
        chip.id = resolved.id;
        let method = resolved.method;
        if (chip.fieldKey === 'profession' || chip.fieldKey === 'concept') {
          const family = await conceptFamily(resolved.id);
          chip.ids = family.ids;
          method += `; person mentions tagged with it or with one of the ${family.below} concepts below it in the thesaurus`;
          if (family.left_out) method += ` (${family.left_out} of them, least used by person records, left out: too many for one search; pick a narrower concept to search them)`;
        }
        if (chip.fieldKey === 'documenttype') method += '; narrower document types included';
        notes.push({ field: chip.fieldKey, input: chip.value, resolvedTo: resolved.label ? `${resolved.label} (${resolved.id})` : resolved.id, method });
      }
    }),
  );
  return notes;
}
