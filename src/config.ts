// Everything that points at an external service lives here, so a deployment can override it
// with environment variables without touching code.

const env = (key: string, fallback: string): string => process.env[key]?.trim() || fallback;
const envInt = (key: string, fallback: number): number => {
  const value = Number.parseInt(process.env[key] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

function usageLogUrl(): string | undefined {
  const value = process.env.GLOBALISE_USAGE_LOG_URL?.trim();
  if (value === 'off') return undefined;
  if (value) return value;
  return process.env.NODE_ENV === 'production' ? `${env('GLOBALISE_PORTAL_BASE', 'https://globalise.nl')}/api/mcp-log` : undefined;
}

export const config = {
  /** Elasticsearch proxy with the documents index and the *-objects indices of the reference data. */
  searchBase: env('GLOBALISE_SEARCH_BASE', 'https://search.globalise.nl'),
  /**
   * Persistent identifiers of every data object (documents, scans, persons, places, ...). The
   * records, manifests and annotations use this host in their ids since December 2026; the old
   * host (data.globalise.huygens.knaw.nl) still answers and is still accepted as input.
   */
  dataBase: env('GLOBALISE_DATA_BASE', 'https://id.globalise.nl/hdl:20.500.14722'),
  /** Research portal: scan viewer (/hdl:20.500.14722/inventory:<inv>/<page>) and object cards (/object-card/). */
  portalBase: env('GLOBALISE_PORTAL_BASE', 'https://globalise.nl'),
  /**
   * Globalise website with the documentation (bias & limitations, how the data was produced, ...).
   * TODO: points to the source files on GitHub until the website is live.
   */
  websiteBase: env('GLOBALISE_WEBSITE_BASE', 'https://github.com/globalise-huygens/globalise-portal-content/blob/main/pages'),

  /**
   * The documents index. The search names the dated index of 9 December 2026 itself: the alias
   * `documents` stays on the index before it (other tokens, other date fields) until the portal
   * moves it. A next version of the same structure only needs this name (or the variable), and
   * `documents` once the alias is on an index with this structure.
   */
  documentsIndex: env('GLOBALISE_DOCUMENTS_INDEX', 'annotated-documents.2026.12.09'),

  /** Timeout for a single upstream request. */
  requestTimeoutMs: envInt('GLOBALISE_REQUEST_TIMEOUT_MS', 30_000),
  /** Upper bound on simultaneous upstream requests from this process (all users together). */
  maxConcurrentUpstream: envInt('GLOBALISE_MAX_CONCURRENT_UPSTREAM', 8),
  /**
   * Largest request body that the search server takes (nginx answers 500 above about 10.5 KB).
   * Larger bodies are sent gzipped; a body that is still too large is not sent and says why.
   */
  maxRequestBytes: envInt('GLOBALISE_MAX_REQUEST_BYTES', 10_000),
  /** Largest JSON-LD record we parse; some ship records are several MB. */
  maxRecordBytes: envInt('GLOBALISE_MAX_RECORD_BYTES', 25_000_000),
  /** Entries kept in the in-memory response cache. */
  cacheEntries: envInt('GLOBALISE_CACHE_ENTRIES', 500),
  /** How long cached upstream responses are reused. */
  cacheTtlMs: envInt('GLOBALISE_CACHE_TTL_MS', 15 * 60_000),

  /**
   * Where the usage log goes (README, "Usage log"): the portal keeps the tool calls without who
   * made them. On by default in the container (NODE_ENV=production), off elsewhere; "off" turns
   * it off.
   */
  usageLogUrl: usageLogUrl(),

  userAgent: env('GLOBALISE_USER_AGENT', 'globalise-mcp/0.1 (+https://globalise.nl)'),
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
