// Everything that points at an external service lives here, so a deployment can override it
// with environment variables without touching code.

const env = (key: string, fallback: string): string => process.env[key]?.trim() || fallback;
const envInt = (key: string, fallback: number): number => {
  const value = Number.parseInt(process.env[key] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** The version of this server: in serverInfo, /healthz and the User-Agent of its requests. Keep in step with package.json. */
export const VERSION = '1.0.1';

export const config = {
  /** Elasticsearch proxy with the documents index and the *-objects indices of the reference data. */
  searchBase: env('GLOBALISE_SEARCH_BASE', 'https://search.globalise.nl'),
  /**
   * Persistent identifiers of every data object (documents, scans, persons, places, ...). The
   * records, manifests and annotations use this host in their ids since December 2026; the old
   * host (data.globalise.huygens.knaw.nl) still answers and is still accepted as input.
   */
  dataBase: env('GLOBALISE_DATA_BASE', 'https://id.globalise.nl/hdl:20.500.14722'),
  /** Spelling variants of words, as the search page of the portal asks them (src/globalise/variants.ts). */
  kweepeerBase: env('GLOBALISE_KWEEPEER_BASE', 'https://kweepeer.globalise.nl'),
  /** Research portal: scan viewer (/hdl:20.500.14722/inventory:<inv>/<page>) and object cards (/hdl:20.500.14722/<kind>:<id>). */
  portalBase: env('GLOBALISE_PORTAL_BASE', 'https://globalise.nl'),
  /**
   * Globalise website with the documentation (bias & limitations, how the data was produced, ...).
   * TODO: points to the source files on GitHub until the website is live.
   */
  websiteBase: env('GLOBALISE_WEBSITE_BASE', 'https://github.com/globalise-huygens/globalise-portal-content/blob/main/pages'),

  /**
   * The documents index: the one of 10 December 2026, whose text has tokens for the classes of
   * what is tagged, the event ontology and the records and concepts that the tags are linked to
   * (src/globalise/documentFields.ts). The search names the dated index itself, as the portal does:
   * the alias `documents` stays on an earlier index, with other tokens, until the portal moves it.
   * A next version of the same structure only needs this name (or the variable).
   */
  documentsIndex: env('GLOBALISE_DOCUMENTS_INDEX', 'annotated-documents.2026.12.10'),

  /** Timeout for a single upstream request. */
  requestTimeoutMs: envInt('GLOBALISE_REQUEST_TIMEOUT_MS', 30_000),
  /**
   * How long the search server works on one search before it stops it (the portal: 8 s; here a
   * count of mentions reads more text). Shorter than requestTimeoutMs, so that the server stops
   * the search and it does not go on after this side has given up.
   */
  searchTimeoutMs: envInt('GLOBALISE_SEARCH_TIMEOUT_MS', 20_000),
  /** Upper bound on simultaneous upstream requests from this process (all users together). */
  maxConcurrentUpstream: envInt('GLOBALISE_MAX_CONCURRENT_UPSTREAM', 8),
  /** How long a request waits for its turn among those before it fails with "busy". */
  maxQueueMs: envInt('GLOBALISE_MAX_QUEUE_MS', 20_000),
  /** How long a tool call works before it answers that it took too long (clients stop waiting around a minute). */
  toolTimeoutMs: envInt('GLOBALISE_TOOL_TIMEOUT_MS', 90_000),
  /** Largest request body, gzipped, that the search server takes (1 MiB; measured by the portal on 11 December 2026). */
  maxRequestBytes: envInt('GLOBALISE_MAX_REQUEST_BYTES', 1_000_000),
  /** Largest JSON-LD record we parse, in characters; some ship records are several MB. */
  maxRecordBytes: envInt('GLOBALISE_MAX_RECORD_BYTES', 25_000_000),
  /** Entries kept in the in-memory response cache. */
  cacheEntries: envInt('GLOBALISE_CACHE_ENTRIES', 500),
  /**
   * The most characters of answers and their requests that the response cache holds together (some
   * records are several MB each). In memory the parsed answers take two to four times this.
   */
  cacheChars: envInt('GLOBALISE_CACHE_CHARS', 50_000_000),
  /** How long cached upstream responses are reused. */
  cacheTtlMs: envInt('GLOBALISE_CACHE_TTL_MS', 15 * 60_000),

  userAgent: env('GLOBALISE_USER_AGENT', `globalise-mcp/${VERSION} (+https://globalise.nl)`),
} as const;

// The object indices (rebuilt 6-7 December 2026) share one shape: _id is "<kind>:<id>"
// (place:GLOB2_937, thesaurus:<uuid>), `label` is the preferred label, `title` every name, and
// each hierarchy field holds ways from broad to narrow ("place:NEW_ADMIN_1161|place:GLOB_479")
// with a `.tree` subfield that has every start of a way. `persons` (the old index) and
// `organisation-objects` are deprecated: person-objects and organization-objects replace them.
export const INDICES = {
  documents: config.documentsIndex,
  persons: 'person-objects',
  places: 'place-objects',
  organisations: 'organization-objects',
  polities: 'polity-objects',
  ships: 'ship-objects',
  concepts: 'thesaurus-objects',
  conversions: 'conversion-objects',
} as const;

export type IndexKey = keyof typeof INDICES;
