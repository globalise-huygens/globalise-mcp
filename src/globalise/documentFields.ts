// What the documents index has, and how it writes it: the one place to change when the index
// changes. Follows packages/search/src/fields of globalise-research-portal-experimental (PRs #63
// and #65, the index of 9 December 2026).
//
//   annotatedText  the transcription; every tagged WORD carries its tokens (a name of two words is
//                  two annotations): ner:<type> for a thing, event:<type> for an event, and the
//                  ids it is linked to (placeId:GLOB2_937, personId:<concept id>). One word can
//                  have several (ner:PersistentItem&ner:Place&placeId:GLOB2_1852&event:Voyage).
//                  A next version is announced with more tokens per word (the classes of the
//                  entities and events, links to concepts, persons and ships): the parser keeps
//                  every key it finds, and annotation:<key>:<value> searches any token.
//   translation    the English machine translation of the whole document (standard analyzer)
//   language       ISO 639-3 codes (nld, fra, …), a document can have several
//   settlement     the place of writing by name; documents from more than one: "Batavia,Surat"
//   dateBegin/dateEnd, documentTypeIdPaths (filled), professionIdPaths (empty in this index)

import { SETTLEMENT_PLACES as SETTLEMENT_FILE } from '../data/settlementPlaces.ts';

/** Escapes the characters that a wildcard query reads as a pattern. */
export const escapeWildcard = (value: string): string => value.replace(/([\\*?])/g, '\\$1');

export const TEXT_FIELD = 'annotatedText';
export const TRANSLATION_FIELD = 'translation';
export const DATE_BEGIN = 'dateBegin';
export const DATE_END = 'dateEnd';

/** The fields of a document that the tools show. */
export const DOCUMENT_SOURCE = ['id', 'identifier', 'title', 'settlement', 'language', 'type', 'inventoryNumber', 'scanCount', DATE_BEGIN, DATE_END, 'archiveDescription'];

// --- Annotation types ---------------------------------------------------------------------

/** The annotation types that are things: persons, places, objects and measures (`ner:`). */
export const ENTITY_TYPES = ['Person', 'Place', 'Group', 'HumanMadeObject', 'PersistentItem', 'Dimension', 'TimeSpan'] as const;

export const EVENT_CATEGORIES = {
  movement: { label: 'Movement & transport', dutch: 'Verplaatsing en vervoer' },
  possession: { label: 'Possession, trade, finances', dutch: 'Bezit, handel, financiën' },
  communication: { label: 'Communication & meetings', dutch: 'Communicatie en ontmoetingen' },
  relations: { label: 'Relations, employment, leadership', dutch: 'Relaties, beroep, leiderschap' },
  coercion: { label: 'Coercion, control, punishment', dutch: 'Dwang, controle, bestraffing' },
  conflict: { label: 'Conflict & violence', dutch: 'Conflict en geweld' },
  condition: { label: 'Improvement & deterioration', dutch: 'Verbetering en verslechtering' },
} as const;

type Category = keyof typeof EVENT_CATEGORIES;

/**
 * The 28 event types of the index (an earlier version of the event ontology, not its 75 classes of
 * today), each in the category of the ontology that the portal puts it in (decision 186 there).
 */
export const EVENT_TYPES: ReadonlyArray<{ type: string; label: string; dutch: string; category?: Category }> = [
  { type: 'Voyage', label: 'Voyage', dutch: 'Reis', category: 'movement' },
  { type: 'Move', label: 'Movement', dutch: 'Verplaatsing', category: 'movement' },
  { type: 'PhysicalLocativeStatus', label: 'Presence at a place', dutch: 'Aanwezigheid op een plaats', category: 'movement' },
  { type: 'Acquisition', label: 'Acquisition', dutch: 'Verwerving', category: 'possession' },
  { type: 'DeclarativeAcquisition', label: 'Declared acquisition', dutch: 'Verklaarde verwerving', category: 'possession' },
  { type: 'Payment', label: 'Payment', dutch: 'Betaling', category: 'possession' },
  { type: 'Purchase', label: 'Purchase', dutch: 'Aankoop', category: 'possession' },
  { type: 'Production', label: 'Production', dutch: 'Productie', category: 'possession' },
  { type: 'OwnershipStatus', label: 'Possession', dutch: 'Bezit', category: 'possession' },
  { type: 'ObligationStatus', label: 'Obligation', dutch: 'Verplichting', category: 'possession' },
  { type: 'CorrespondenceEvent', label: 'Correspondence', dutch: 'Correspondentie', category: 'communication' },
  { type: 'SpeechAct', label: 'Speech act', dutch: 'Taalhandeling', category: 'communication' },
  { type: 'PromissoryAgreement', label: 'Agreement', dutch: 'Overeenkomst', category: 'relations' },
  { type: 'DeclarativeJoining', label: 'Entering service', dutch: 'In dienst treden', category: 'relations' },
  { type: 'DeclarativeLeaving', label: 'Leaving service', dutch: 'Uit dienst treden', category: 'relations' },
  { type: 'ExerciseOfAuthority', label: 'Exercise of authority', dutch: 'Uitoefening van gezag', category: 'relations' },
  { type: 'ActOfAuthority', label: 'Act of authority', dutch: 'Gezagshandeling', category: 'relations' },
  { type: 'SocialRelationStatus', label: 'Relationship', dutch: 'Relatie', category: 'relations' },
  { type: 'PromissoryStatus', label: 'Promise', dutch: 'Belofte', category: 'relations' },
  { type: 'Attack', label: 'Attack', dutch: 'Aanval', category: 'conflict' },
  { type: 'Destruction', label: 'Destruction', dutch: 'Vernietiging', category: 'condition' },
  { type: 'IntentionalDestruction', label: 'Intentional destruction', dutch: 'Opzettelijke vernietiging', category: 'condition' },
  { type: 'DestructivePhysicalModification', label: 'Damage', dutch: 'Beschadiging', category: 'condition' },
  { type: 'Transformation', label: 'Transformation', dutch: 'Verandering', category: 'condition' },
  { type: 'InternalChange', label: 'Internal change', dutch: 'Interne verandering', category: 'condition' },
  { type: 'InternalState', label: 'Internal state', dutch: 'Interne toestand', category: 'condition' },
  { type: 'SymbolicAct', label: 'Symbolic act', dutch: 'Symbolische handeling' },
  { type: 'Event', label: 'Other event', dutch: 'Overige gebeurtenis' },
];

export const ANNOTATION_TYPES: readonly string[] = [...ENTITY_TYPES, ...EVENT_TYPES.map((e) => e.type)];

const EVENT_NAMES = new Set(EVENT_TYPES.map((e) => e.type));
export const isEventType = (type: string): boolean => EVENT_NAMES.has(type);

/** The token of an annotation type in the text: `ner:Place`, `event:Payment`. */
export const annotationToken = (type: string): string => `${isEventType(type) ? 'event' : 'ner'}:${type}`;

/** The keys of the tokens that name an annotation type (the earlier index wrote `type:`). */
export const TYPE_KEYS = new Set(['ner', 'event', 'type']);

const normalise = (text: string) => text.trim().toLowerCase();

/** An annotation type by its name, any case: `place` is Place. */
export function canonicalAnnotationType(value: string): string | null {
  const wanted = normalise(value);
  return ANNOTATION_TYPES.find((type) => type.toLowerCase() === wanted) ?? null;
}

/**
 * The annotation types meant by a value: a type by its name (Payment), an event type by its
 * English or Dutch label (Betaling, "Presence at a place"), or an event category by its English
 * or Dutch label ("Conflict & violence"), which is all of its types.
 */
export function annotationTypesOf(value: string): { types: string[]; category?: string } | null {
  const type = canonicalAnnotationType(value);
  if (type) return { types: [type] };
  const wanted = normalise(value);
  const event = EVENT_TYPES.find((e) => [e.label, e.dutch].some((name) => normalise(name) === wanted));
  if (event) return { types: [event.type] };
  const category = (Object.keys(EVENT_CATEGORIES) as Category[]).find((key) => [EVENT_CATEGORIES[key].label, EVENT_CATEGORIES[key].dutch].some((name) => normalise(name) === wanted));
  return category ? { types: EVENT_TYPES.filter((e) => e.category === category).map((e) => e.type), category: EVENT_CATEGORIES[category].label } : null;
}

/** A value that is a token itself (`eventClass:Arriving`, `placeId:GLOB2_937`): searched as it is. */
export const isRawToken = (value: string): boolean => /^[A-Za-z][A-Za-z_]*:\S+$/.test(value.trim());

// --- Languages ----------------------------------------------------------------------------

/** The codes that the index has (9 December 2026), most used first: these can be written by name. */
const KNOWN_LANGUAGES = ['nld', 'fra', 'eng', 'lat', 'msa', 'por', 'deu', 'spa', 'dan', 'ita', 'fas', 'sin', 'lzh', 'ben', 'art', 'jpn', 'bug', 'chu', 'grc', 'guj'];
const LANGUAGE_NAMES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const OTHER_LANGUAGE_NAMES: Record<string, string> = { art: 'Artificial language' };

/** The English name of a language code: nld is Dutch. A code without a name stays as it is. */
export function languageName(code: string): string {
  if (OTHER_LANGUAGE_NAMES[code]) return OTHER_LANGUAGE_NAMES[code];
  try {
    return LANGUAGE_NAMES.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The code of a language written by its English name or by its code, any case: French and FRA are fra. */
export function languageCode(text: string): string {
  const wanted = normalise(text);
  return KNOWN_LANGUAGES.find((code) => code === wanted || normalise(languageName(code)) === wanted) ?? wanted;
}

// --- Settlements --------------------------------------------------------------------------

/** What the index writes between the settlements of a document sent from more than one. */
export const SETTLEMENT_SEPARATOR = ',';

/** The settlements of a document, each by itself. */
export const settlementParts = (value: unknown): string[] =>
  [...new Set(String(value ?? '').split(SETTLEMENT_SEPARATOR).map((part) => part.trim()).filter(Boolean))];

/**
 * What has the value as one of the joined parts of a field: alone, first, last or in between
 * (`hasPart` of the portal). With isPattern the value is a wildcard pattern, not escaped.
 */
export function hasPart(field: string, value: string, separator = SETTLEMENT_SEPARATOR, isPattern = false): Record<string, unknown> {
  const part = isPattern ? value : escapeWildcard(value);
  const sep = escapeWildcard(separator);
  const wildcard = (pattern: string) => ({ wildcard: { [field]: { value: pattern, case_insensitive: true } } });
  return {
    bool: {
      should: [
        isPattern ? wildcard(part) : { term: { [field]: { value, case_insensitive: true } } },
        wildcard(`${part}${sep}*`),
        wildcard(`*${sep}${part}`),
        wildcard(`*${sep}${part}${sep}*`),
      ],
      minimum_should_match: 1,
    },
  };
}

/** The parts of counted joined values, each with the count of every value it is a part of, most first. */
export function countParts(counted: Array<{ value: string; count: number }>): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>();
  for (const { value, count } of counted) for (const part of settlementParts(value)) counts.set(part, (counts.get(part) ?? 0) + count);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * The place record of each settlement. The index has a settlement by name only (`settlementId` is
 * empty); src/data/settlementPlaces.ts has the place where its documents were made, read from
 * their records (the portal's places/build/settlements.ts). Run that again for a new index with
 * new settlements; drop the file when the index fills `settlementId`.
 */
const SETTLEMENT_PLACES: Record<string, string> = Object.fromEntries(
  Object.entries(SETTLEMENT_FILE.settlements).map(([name, key]) => [name, key.replace(/^place:/, '')]),
);

/** The place id of a settlement (GLOB2_894_HUM_1 for Batavia), when known. */
export const settlementPlace = (settlement: string): string | undefined => SETTLEMENT_PLACES[settlement];

export const knownSettlements = (): string[] => Object.keys(SETTLEMENT_PLACES);
