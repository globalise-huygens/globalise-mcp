// What the documents index has, and how it writes it: the one place to change when the index
// changes. Follows packages/search/src/fields of globalise-research-portal-experimental (branch
// search-vibe, the index of 10 December 2026: fieldRegistry.ts, annotationTypes.ts, languages.ts).
//
//   annotatedText  the transcription. Every tagged WORD carries its tokens (a name of two words is
//                  two tagged words):
//                    ner:Person               the type of a thing, one of seven
//                    nerClass:per_name        its class, one of fifteen (ENTITY_CLASSES)
//                    place:GLOB2_894, person:…, ship:…, group:…, polity:…
//                                             the record the word is linked to
//                    thesaurus:<id>           the concept the word is linked to
//                    events:Arriving          the class of an event (EVENT_TYPES)
//                    eventClass:thesaurus:<id> the category of that class (EVENT_CATEGORIES)
//   translation    the English machine translation of the whole document (no annotations)
//   language       ISO 639-3 codes (nld, fra, …), a document can have several
//   settlement     the place of writing by name; documents from more than one: "Batavia,Surat"
//   dateBegin/dateEnd, documentTypeIdPaths, eadIdPaths, title, inventoryNumber, archiveDescription

import { SETTLEMENT_PLACES as SETTLEMENT_FILE } from '../data/settlementPlaces.ts';
import type { IndexKey } from '../config.ts';
import type { EntityKind } from './ids.ts';

export const TEXT_FIELD = 'annotatedText';
export const TRANSLATION_FIELD = 'translation';
export const DATE_BEGIN = 'dateBegin';
export const DATE_END = 'dateEnd';

/** The date of a document as every answer gives it: a day, or the first and last day of its dates. */
export const dateOf = (source: { dateBegin?: string; dateEnd?: string }): string | null =>
  !source.dateBegin && !source.dateEnd ? null : source.dateBegin === source.dateEnd ? source.dateBegin! : `${source.dateBegin ?? '?'} / ${source.dateEnd ?? '?'}`;

/** The fields of a document that the tools show. */
export const DOCUMENT_SOURCE = ['id', 'identifier', 'title', 'settlement', 'language', 'type', 'inventoryNumber', 'scanCount', DATE_BEGIN, DATE_END, 'archiveDescription'];

// --- Annotations --------------------------------------------------------------------------

/** The classes of what is tagged, each with what it is. */
export const ENTITY_CLASSES = {
  per_name: 'the name of a person',
  prf: 'an occupation, rank or title',
  per_attr: 'another attribute of a person (form of address, gender, family relationship)',
  eth_rel: 'an ethno-religious appellation',
  status: 'a civic status',
  loc_name: 'the name of a place',
  loc_adj: 'a word derived from the name of a place (Javaan, Engels)',
  org: 'an organisation',
  ship: 'the name of a ship',
  ship_type: 'a type of ship',
  cmty_name: 'the name of a commodity',
  cmty_qual: 'a quality of a commodity',
  cmty_quant: 'a quantity of a commodity',
  doc: 'a document',
  date: 'a date',
} as const;

export type EntityClass = keyof typeof ENTITY_CLASSES;

/** What a tagged word can be linked to: the key of the token, which is the kind of the record. */
export type RecordLink = 'person' | 'place' | 'ship' | 'group' | 'polity';

export const RECORD_LINKS: readonly RecordLink[] = ['person', 'place', 'ship', 'group', 'polity'];

/**
 * Which records the text is linked to least, for the notes that say what a search by id misses.
 * Counted on 18 December 2026: 32 of the 277 polities, in 2,344 documents; 75 of the 270
 * organisations, in 245,320 of 337,872 (the Company in 217,937; 15 in 1,000 or more).
 */
export const LEAST_LINKED = 'polities are rarely linked; large organisations such as the Company, the Heren XVII and the councils in Batavia are linked well, most other organisations nowhere';

/** The seven categories of the event ontology; `concept` is the thesaurus id the text has at every event of the category. */
export const EVENT_CATEGORIES = {
  movement: { label: 'Movement & transport', dutch: 'Verplaatsing en vervoer', concept: '1259f09e-5379-4629-beb1-0cc94fb413de' },
  possession: { label: 'Possession, trade, finances', dutch: 'Bezit, handel, financiën', concept: 'c5ce9be3-1e95-4b90-a71b-f564e38b2f9f' },
  communication: { label: 'Communication & meetings', dutch: 'Communicatie en ontmoetingen', concept: '1814b29d-2c6b-46dc-88a7-5ced1b524f8d' },
  relations: { label: 'Relations, employment, leadership', dutch: 'Relaties, beroep, leiderschap', concept: 'bf031330-bd86-4633-bb40-fe602d63b3c4' },
  coercion: { label: 'Coercion, control, punishment', dutch: 'Dwang, controle, bestraffing', concept: '6e14977b-5eaf-4294-a67a-ac209a4ca095' },
  conflict: { label: 'Conflict & violence', dutch: 'Conflict en geweld', concept: '9f5c88ad-278c-4e83-9b65-15678a02ac7d' },
  condition: { label: 'Improvement & deterioration', dutch: 'Verbetering en verslechtering', concept: '32205ca1-8866-4c92-ac23-ec5cb1fe05e4' },
} as const;

export type EventCategory = keyof typeof EVENT_CATEGORIES;

const event = (category: EventCategory, isState: boolean, rows: Array<[type: string, label: string, dutch: string]>) =>
  rows.map(([type, label, dutch]) => ({ type, label, dutch, category, isState }));

/** The 75 classes of the event ontology: 57 dynamic events and 18 static ones (a situation that holds). */
export const EVENT_TYPES: ReadonlyArray<{ type: string; label: string; dutch: string; category: EventCategory; isState: boolean }> = [
  ...event('movement', false, [
    ['Translocation', 'Translocation', 'Verplaatsing'], ['Leaving', 'Leaving', 'Vertrek'], ['Arriving', 'Arriving', 'Aankomst'],
    ['Voyage', 'Voyage', 'Reis'], ['Transportation', 'Transportation', 'Vervoer'],
  ]),
  ...event('movement', true, [['BeingAtAPlace', 'Being at a place', 'Aanwezigheid op een plaats']]),
  ...event('possession', false, [
    ['ChangeOfPossession', 'Change of possession', 'Overgang van bezit'], ['Giving', 'Giving', 'Geven'], ['Getting', 'Getting', 'Ontvangen'],
    ['Trade', 'Trade', 'Handel'], ['Buying', 'Buying', 'Aankoop'], ['Selling', 'Selling', 'Verkoop'],
    ['FinancialTransaction', 'Financial transaction', 'Betaling'], ['LosingPossession', 'Losing possession', 'Verlies van bezit'],
    ['Production', 'Production', 'Productie'],
  ]),
  ...event('possession', true, [['HavingInPossession', 'Having in possession', 'Bezit'], ['BeingInDebt', 'Being in debt', 'Schuld']]),
  ...event('communication', false, [
    ['Communication', 'Communication', 'Communicatie'], ['Request', 'Request', 'Verzoek'], ['Encounter', 'Encounter', 'Ontmoeting'],
    ['Visit', 'Visit', 'Bezoek'], ['SocialInteraction', 'Social interaction', 'Overige interactie'],
  ]),
  ...event('relations', false, [
    ['BeginningARelationship', 'Beginning a relationship', 'Begin van een relatie'],
    ['AlteringARelationship', 'Altering a relationship', 'Opzettelijke verandering in een relatie'],
    ['RelationshipChange', 'Relationship change', 'Verandering in een relatie (algemeen)'],
    ['EndingARelationship', 'Ending a relationship', 'Einde van een relatie'],
    ['BeginningContractualAgreement', 'Beginning contractual agreement', 'Sluiten van een overeenkomst'],
    ['ExtendingContractualAgreement', 'Extending contractual agreement', 'Verlengen van een overeenkomst'],
    ['EndingContractualAgreement', 'Ending contractual agreement', 'Beëindigen of verbreken van een overeenkomst'],
    ['SocialStatusChange', 'Social status change', 'Verandering in status'],
    ['JoiningAnOrganization', 'Joining an organization', 'In dienst treden'],
    ['LeavingAnOrganization', 'Leaving an organization', 'Uit dienst treden'],
    ['Replacing', 'Replacing', 'Vervanging'], ['Mismanagement', 'Mismanagement', 'Wanbestuur'],
  ]),
  ...event('relations', true, [
    ['BeingInARelationship', 'Being in a relationship', 'Relatie'], ['Collaboration', 'Collaboration', 'Samenwerking'],
    ['HavingContractualAgreement', 'Having contractual agreement', 'Overeenkomst'], ['BeingAtPeace', 'Being at peace', 'Vrede'],
    ['BeingLeader', 'Being leader', 'Leiderschap'], ['BeingEmployed', 'Being employed', 'Dienstverband'],
  ]),
  ...event('coercion', false, [
    ['TakingUnderControl', 'Taking under control', 'Inbeslagname of arrestatie'], ['Enslaving', 'Enslaving', 'Tot slaaf maken'],
    ['ForceToAct', 'Force to act', 'Dwang'], ['Punishing', 'Punishing', 'Bestraffing'],
  ]),
  ...event('coercion', true, [['Occupation', 'Occupation', 'Bezetting']]),
  ...event('conflict', false, [
    ['StartingConflict', 'Starting conflict', 'Ontstaan van een conflict'], ['EndingConflict', 'Ending conflict', 'Einde van een conflict'],
    ['StartingAWar', 'Starting a war', 'Uitbreken van een oorlog'], ['ViolentContest', 'Violent contest', 'Gewelddadige confrontatie'],
    ['Attacking', 'Attacking', 'Aanval'], ['Besieging', 'Besieging', 'Belegering'], ['Invasion', 'Invasion', 'Inval'],
    ['Killing', 'Killing', 'Doden'], ['Uprising', 'Uprising', 'Opstand'], ['Mutiny', 'Mutiny', 'Muiterij'],
  ]),
  ...event('conflict', true, [['BeingInConflict', 'Being in conflict', 'Conflict'], ['Unrest', 'Unrest', 'Onrust']]),
  ...event('condition', false, [
    ['Damaging', 'Damaging', 'Beschadiging'], ['Repairing', 'Repairing', 'Reparatie'], ['Destroying', 'Destroying', 'Vernieling'],
    ['Sinking', 'Sinking', 'Zinken'], ['InternalChange', 'Internal change', 'Verandering van toestand'],
    ['ScalarChange', 'Scalar change', 'Geleidelijke verandering'], ['QuantityChange', 'Quantity change', 'Verandering in hoeveelheid of prijs'],
    ['Increasing', 'Increasing', 'Toename'], ['Decreasing', 'Decreasing', 'Afname'], ['FallingIll', 'Falling ill', 'Ziek of gewond raken'],
    ['Healing', 'Healing', 'Genezing'], ['Dying', 'Dying', 'Overlijden'],
  ]),
  ...event('condition', true, [
    ['BeingDamaged', 'Being damaged', 'Beschadigde staat'], ['BeingDestroyed', 'Being destroyed', 'Vernielde staat'],
    ['HavingAMedicalCondition', 'Having a medical condition', 'Ziekte of letsel'], ['HavingInternalState+', 'Improved state', 'Verbeterde toestand'],
    ['HavingInternalState-', 'Deteriorated state', 'Verslechterde toestand'], ['BeingDead', 'Being dead', 'Overleden zijn'],
  ]),
];

/** The tokens of the text, each by what it says. */
export const classToken = (entityClass: EntityClass): string => `nerClass:${entityClass}`;
export const eventToken = (type: string): string => `events:${type}`;
export const categoryToken = (category: EventCategory): string => `eventClass:thesaurus:${EVENT_CATEGORIES[category].concept}`;
export const conceptToken = (conceptId: string): string => `thesaurus:${conceptId}`;
export const linkToken = (link: RecordLink, localId: string): string => `${link}:${localId}`;

/** The tokens of every event: those of the categories, which every event has one of. */
export const ANY_EVENT_TOKENS = (Object.keys(EVENT_CATEGORIES) as EventCategory[]).map(categoryToken);

const normalise = (text: string) => text.trim().toLowerCase();

/**
 * The token of an event class or category, by its name or its English or Dutch label: Arriving,
 * aankomst, "Being at a place", "Movement & transport". No class has the name of a category.
 */
export function findEventToken(value: string): { token: string; label: string } | null {
  const wanted = normalise(value);
  const type = EVENT_TYPES.find((e) => [e.type, e.label, e.dutch].some((name) => normalise(name) === wanted));
  if (type) return { token: eventToken(type.type), label: type.label };
  const category = (Object.keys(EVENT_CATEGORIES) as EventCategory[]).find((key) => [EVENT_CATEGORIES[key].label, EVENT_CATEGORIES[key].dutch].some((name) => normalise(name) === wanted));
  return category ? { token: categoryToken(category), label: `${EVENT_CATEGORIES[category].label} (category)` } : null;
}

// --- The fields of the query language -----------------------------------------------------

/** How the documents index searches a field (`DocumentsSearch` of the portal's field registry). */
export type FieldSearch =
  // By name: the words of a typed value inside a mention of these classes. By identity: the words
  // linked to a picked record (`link`), whatever their class; with `linkedInClasses` only on these classes.
  | { by: 'mention'; classes: readonly EntityClass[]; link?: RecordLink; linkedInClasses?: true }
  // Records without a class of their own in the text (polities): the words linked to the record,
  // or to each of the records with the typed name.
  | { by: 'link'; link: RecordLink }
  // A thesaurus concept with the concepts below it: where the words of the text are linked to them
  // (`inText`), for a typed value also its words inside a mention of `classes`, and for `paths` the
  // id paths of the document. `roots`: a typed label is looked up at or below these concepts.
  | { by: 'concept'; inText?: true; classes?: readonly EntityClass[]; paths?: readonly string[]; roots?: readonly string[] }
  | { by: 'event' }
  // The words of the value in a text field of the document.
  | { by: 'text'; field: string }
  // The value as a field has it, any case; `contains`: as a part of it; `separator`: the field
  // joins several values; `language`: written by its English name or its code; `picked`: the
  // field that has the id of a picked value (a part of the archive, from a filter of the portal).
  | { by: 'keyword'; field: string; match: 'exact' | 'contains'; separator?: string; language?: true; picked?: string }
  | { by: 'years' }
  // The words of the value in the English translation, which has no annotations.
  | { by: 'translation' }
  // Not in the portal: any place of a region, by the words linked to the places in it.
  | { by: 'region' };

export interface FieldDefinition {
  name: string;
  aliases?: readonly string[];
  label: string;
  /** The icon of its pill in a search link. */
  icon?: string;
  search: FieldSearch;
}

/** What the index writes between the settlements of a document that was sent from more than one. */
const SETTLEMENT_SEPARATOR = ',';

// The concepts at the top of what a field with concepts is about (the portal's conceptRoots).
const ROOTS = {
  occupations: ['a46f4f02-8b6b-42d2-adf0-11bfd27fa1bf', 'afcfec2c-d887-4420-a946-b76a92c5975f', 'f9b372d9-3a15-4b12-9569-35532a7db831', '714ed93a-ba27-4b04-8000-259197d4d68c', '86677c3f-1cac-4559-8d11-d62f4046a5c2'],
  identities: ['e4282c61-83a8-4c80-a464-0c65661a1272', '8350c460-ad49-40c8-9e9e-987fb30ff176', '291b10f3-409b-49b4-88c4-c374283f0f94', '2fec0257-f726-4364-ac83-a9be7fb5284a', '37ffee50-ac33-4508-8307-bcabaa6675a2', '83c61bbe-f4a1-46a3-b6d6-dddee75c7c69'],
  statuses: ['b62d8b24-6d20-4067-adb6-f7ca79e0caf3'],
  attributes: ['2734384b-8653-45ac-825d-619301297486', '96d37f5e-1258-4aa6-83de-c2a9fccf0d00', '10eca90c-48a6-4c5e-a8be-047d5907b719', '3cc44baf-73e5-4010-96c8-23ce525c04af'],
  commodities: ['c8075ed3-cc8d-4ff6-8a42-4ee9fc80ba22', '567e9f31-167e-496b-b9b6-f5691023bb2a', '5bba526a-726e-48e2-8cfe-a553433b435e'],
  documents: ['540e828e-5767-44be-9293-e55904bcaae9'],
  shipTypes: ['511e4b40-26a7-4da2-b758-a57699c697d0'],
} as const;

/** Every field of the query language, as the portal has them; `within` is the one the portal lacks. */
export const FIELDS: readonly FieldDefinition[] = [
  { name: 'person', label: 'Person', icon: '👤', search: { by: 'mention', classes: ['per_name'], link: 'person' } },
  { name: 'profession', aliases: ['occupation'], label: 'Occupation', icon: '👤', search: { by: 'concept', inText: true, classes: ['prf'], roots: ROOTS.occupations } },
  { name: 'attribute', label: 'Person attribute', icon: '👤', search: { by: 'concept', inText: true, classes: ['per_attr'], roots: ROOTS.attributes } },
  { name: 'identity', aliases: ['ethnicity'], label: 'Ethno-religious appellation', icon: '👤', search: { by: 'concept', inText: true, classes: ['eth_rel'], roots: ROOTS.identities } },
  { name: 'status', label: 'Status', icon: '👤', search: { by: 'concept', inText: true, classes: ['status'], roots: ROOTS.statuses } },
  { name: 'place', label: 'Place', icon: '📍', search: { by: 'mention', classes: ['loc_name'], link: 'place' } },
  { name: 'origin', aliases: ['associated'], label: 'Associated place', icon: '📍', search: { by: 'mention', classes: ['loc_adj'], link: 'place', linkedInClasses: true } },
  { name: 'within', aliases: ['region'], label: 'Region', search: { by: 'region' } },
  { name: 'ship', label: 'Ship', icon: '⛵', search: { by: 'mention', classes: ['ship'], link: 'ship' } },
  { name: 'shiptype', label: 'Ship type', icon: '⛵', search: { by: 'concept', inText: true, classes: ['ship_type'], roots: ROOTS.shipTypes } },
  { name: 'organisation', aliases: ['organization', 'group'], label: 'Organisation', icon: '🏛️', search: { by: 'mention', classes: ['org'], link: 'group' } },
  { name: 'polity', label: 'Polity', icon: '👑', search: { by: 'link', link: 'polity' } },
  { name: 'concept', label: 'Concept', icon: '🏷️', search: { by: 'concept', inText: true } },
  { name: 'commodity', label: 'Commodity', icon: '🏷️', search: { by: 'concept', inText: true, classes: ['cmty_name', 'cmty_qual'], roots: ROOTS.commodities } },
  { name: 'document', label: 'Document reference', icon: '🏷️', search: { by: 'concept', inText: true, classes: ['doc'], roots: ROOTS.documents } },
  { name: 'event', label: 'Event', icon: '⚡', search: { by: 'event' } },
  { name: 'title', label: 'Title', search: { by: 'text', field: 'title' } },
  { name: 'year', label: 'Year', search: { by: 'years' } },
  { name: 'doctype', aliases: ['documenttype'], label: 'Document type', icon: '🏷️', search: { by: 'concept', paths: ['documentTypeIdPaths'], roots: ROOTS.documents } },
  { name: 'archive', label: 'Archive', search: { by: 'keyword', field: 'archiveDescription', match: 'contains', picked: 'eadIdPaths.tree' } },
  { name: 'inventory', aliases: ['inventoryNumber'], label: 'Inventory', search: { by: 'keyword', field: 'inventoryNumber', match: 'exact' } },
  { name: 'settlement', label: 'Settlement', search: { by: 'keyword', field: 'settlement', match: 'exact', separator: SETTLEMENT_SEPARATOR } },
  { name: 'language', label: 'Language', search: { by: 'keyword', field: 'language', match: 'exact', language: true } },
  { name: 'translation', label: 'English translation', search: { by: 'translation' } },
];

const FIELD_BY_NAME = new Map(FIELDS.flatMap((field) => [field.name, ...(field.aliases ?? [])].map((name) => [name.toLowerCase(), field] as const)));

/** The field with this name or alias, any case: inventoryNumber is inventory. */
export const findField = (name: string): FieldDefinition | undefined => FIELD_BY_NAME.get(name.toLowerCase());

/** The field by its own name (as the query tree has it). */
export const fieldOf = (name: string): FieldDefinition => FIELD_BY_NAME.get(name)!;

/** Whether a field is about words of the text, so that it can be inside ( … )~N and after NOT IN. */
export function isPositional(search: FieldSearch): boolean {
  return search.by === 'mention' || search.by === 'link' || search.by === 'event' || search.by === 'region' || (search.by === 'concept' && !!search.inText);
}

/** The tokens that "any" of a field stands for (`ship:*`): those of its classes, or of every event. None: it has no "any". */
export function anyTokens(search: FieldSearch): string[] {
  if (search.by === 'mention' || search.by === 'concept') return (search.classes ?? []).map(classToken);
  return search.by === 'event' ? ANY_EVENT_TOKENS : [];
}

/** The kind of record that a field takes by id, and the index with those records. */
export function recordOf(search: FieldSearch): { kind: EntityKind; index: IndexKey } | null {
  if (search.by === 'concept') return { kind: 'thesaurus', index: 'concepts' };
  if (search.by !== 'mention' && search.by !== 'link') return null;
  switch (search.link) {
    case 'person': return { kind: 'person', index: 'persons' };
    case 'place': return { kind: 'place', index: 'places' };
    case 'ship': return { kind: 'ship', index: 'ships' };
    case 'group': return { kind: 'group', index: 'organisations' };
    case 'polity': return { kind: 'polity', index: 'polities' };
    default: return null;
  }
}

/** The field that an id of each kind is searched with, for ids given without a field. */
export const FIELD_OF_KIND: Partial<Record<EntityKind, string>> = { place: 'place', person: 'person', ship: 'ship', group: 'organisation', polity: 'polity', thesaurus: 'concept' };

// --- Languages ----------------------------------------------------------------------------

/** The codes that the index has, most used first: these can be written by name. */
const KNOWN_LANGUAGES = ['nld', 'fra', 'eng', 'lat', 'msa', 'por', 'deu', 'spa', 'dan', 'ita', 'fas', 'sin', 'lzh', 'ben', 'art', 'jpn', 'bug', 'chu', 'grc', 'guj', 'heb', 'tam'];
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

/** The codes whose English name or code fits a wildcard pattern: Fren* is fra, p* is Portuguese and Persian. */
export function languageCodes(pattern: string): string[] {
  const fits = new RegExp(`^${rewriteWildcards(pattern.trim(), '.*', '.', escapeRegExp)}$`, 'is');
  return KNOWN_LANGUAGES.filter((code) => fits.test(code) || fits.test(languageName(code)));
}

// --- Wildcards and joined values ----------------------------------------------------------

export const hasWildcard = (value: string): boolean => /(^|[^\\])[*?]/.test(value);

/** Escapes the characters that a wildcard query reads as a pattern. */
export const escapeWildcard = (value: string): string => value.replace(/([\\*?])/g, '\\$1');

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A literal text inside a regular expression of Elasticsearch. */
const escapeEsRegex = (text: string) => text.replace(/[.?+*|{}[\]()"\\#@&<>~]/g, '\\$&');

/** A wildcard pattern rewritten part by part: `*`, `?`, and the text between them (a sign after `\` is that sign). */
function rewriteWildcards(pattern: string, any: string, one: string, text: (text: string) => string): string {
  return pattern.replace(/\\(.?)|[*?]|[^*?\\]+/gs, (part: string, escaped?: string) => (part === '*' ? any : part === '?' ? one : text(escaped ?? part)));
}

/** The settlements of a document, each by itself. */
export const settlementParts = (value: unknown): string[] =>
  [...new Set(String(value ?? '').split(SETTLEMENT_SEPARATOR).map((part) => part.trim()).filter(Boolean))];

/**
 * What has the value as one of the joined parts of a field: alone, first, last or in between
 * (`hasPart` of the portal). With isPattern the value is a wildcard pattern whose `*` and `?`
 * stand for letters of one part: b*n is Bengalen, not "Batavia,Ceylon".
 */
export function hasPart(field: string, value: string, separator = SETTLEMENT_SEPARATOR, isPattern = false): Record<string, unknown> {
  const between = escapeEsRegex(separator);
  const letter = `[^${between}]`;
  const part = isPattern ? rewriteWildcards(value, `${letter}*`, letter, escapeEsRegex) : escapeEsRegex(value);
  return { regexp: { [field]: { value: `(.*${between})?${part}(${between}.*)?`, case_insensitive: true } } };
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
 * their records (the portal's places/build/settlements.ts). Drop the file when the index fills
 * `settlementId`.
 */
const SETTLEMENT_PLACES: Record<string, string> = Object.fromEntries(
  Object.entries(SETTLEMENT_FILE.settlements).map(([name, key]) => [name, key.replace(/^place:/, '')]),
);

/** The index that the table of settlements was read from. */
export const SETTLEMENT_TABLE_INDEX: string = SETTLEMENT_FILE.index;

/** The place id of a settlement (GLOB2_894_HUM_1 for Batavia), when known. */
export const settlementPlace = (settlement: string): string | undefined => SETTLEMENT_PLACES[settlement];
