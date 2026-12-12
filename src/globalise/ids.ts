// How Globalise identifiers, persistent URIs, scans, manifests and portal links relate.
//
//   document  NL-HaNA_1.04.02_1968_0347-0350   a logical document spanning scans 0347..0350
//   scan      NL-HaNA_1.04.02_1968_0347        one page image (IIIF canvas) in inventory 1968
//   inventory 1968                             one archival volume = one IIIF manifest
//   person    Person_100901                    entity records (reference data)
//   place     GLOB2_937, GLOB_126, GLOB_RT_233, NR_36, NEW_ADMIN_1076 (modern admin region)
//   group     ORG_1                            organisations
//   polity    Polity_100
//   ship      gzm_ship0511, DAS_ship1003, …    ships from several sources; voyages are gzm_voyage0511
//   thesaurus 5b2cb1a2-fb88-...                SKOS concepts (professions, document types, ...)
//   conversion CU_Uijt_1065                    currency/unit conversions (rates at a place and date)
//
// The object indices key their records as "<kind>:<id>" (place:GLOB2_937), and their hierarchy
// fields hold such keys too; the text of the documents links a word to a record with the same key
// as a token (place:GLOB2_937, person:Person_26312, group:ORG_1). Use esId / localId to go between
// a key and a bare id.

import { config } from '../config.ts';

export type EntityKind =
  | 'document'
  | 'scan'
  | 'inventory'
  | 'person'
  | 'place'
  | 'group'
  | 'polity'
  | 'ship'
  | 'voyage'
  | 'thesaurus'
  | 'conversion';

export interface ParsedId {
  kind: EntityKind;
  /** The local identifier, e.g. GLOB2_937. */
  id: string;
  /** The persistent URI, e.g. https://id.globalise.nl/hdl:20.500.14722/place:GLOB2_937 */
  uri: string;
}

const KINDS: EntityKind[] = ['document', 'scan', 'inventory', 'person', 'place', 'group', 'polity', 'ship', 'voyage', 'thesaurus', 'conversion'];
const SCAN_RE = /^(NL-HaNA_[\d.]+)_([0-9A-Za-z]+)_(\d+)$/;
const DOCUMENT_RE = /^(NL-HaNA_[\d.]+)_([0-9A-Za-z]+)_(\d+)-(\d+)$/;
// An id is letters, digits and _ . + - (every id of the indices is). It becomes a part of the
// address of a record, which the id service redirects to the object store: nothing else may get there.
const ID_RE = /^[\w.+-]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const uriFor = (kind: EntityKind, id: string): string => `${config.dataBase}/${kind === 'scan' ? 'canvas' : kind}:${id}`;

/** The key of a record in its object index: place:GLOB2_937, thesaurus:<uuid>, group:ORG_1. */
export const esId = (kind: EntityKind, id: string): string => `${kind}:${localId(id)}`;

/** The bare id of an object-index key or a way level: place:GLOB2_937 → GLOB2_937. Bare ids are returned as they are. */
export const localId = (key: string): string => /^(?:person|place|ship|group|polity|thesaurus|conversion|voyage|document|canvas|inventory):(.+)$/.exec(key)?.[1] ?? key;

/** The levels of a way in a hierarchy field, broad to narrow: "place:A|place:B" → ["A", "B"]. */
export const wayLevels = (way: string): string[] => way.split('|').filter(Boolean).map(localId);

/** The levels of a way that a record ends at: the last level of each way, without repeats. */
export const wayLeaves = (ways: unknown): string[] => [...new Set((Array.isArray(ways) ? ways : ways ? [ways] : []).map((w) => wayLevels(String(w)).at(-1)).filter((x): x is string => !!x))];

/** Recognises a bare id, a `kind:id` pair, or a full persistent URI. Returns null when unrecognised. */
export function parseId(input: string): ParsedId | null {
  let value = input.trim();
  if (!value) return null;

  // Full URI: .../hdl:20.500.14722/place:GLOB2_937 (optionally with .annotations, #fragment, etc.)
  const marker = '/hdl:20.500.14722/';
  const at = value.indexOf(marker);
  if (at >= 0) value = value.slice(at + marker.length);
  value = value.replace(/[#?].*$/, '').replace(/\.(annotations|manifest|json|txt)$/, '');

  const prefixed = /^([a-z]+):(.+)$/.exec(value);
  if (prefixed) {
    if (!ID_RE.test(prefixed[2])) return null;
    const prefix = prefixed[1] === 'canvas' ? 'scan' : prefixed[1] === 'organisation' ? 'group' : prefixed[1] === 'concept' ? 'thesaurus' : prefixed[1];
    const kind = KINDS.find((k) => k === prefix);
    if (kind) return { kind, id: prefixed[2], uri: uriFor(kind, prefixed[2]) };
  }
  if (!ID_RE.test(value)) return null;

  const kind = guessKind(value);
  return kind ? { kind, id: value, uri: uriFor(kind, value) } : null;
}

function guessKind(id: string): EntityKind | null {
  if (DOCUMENT_RE.test(id)) return 'document';
  if (SCAN_RE.test(id)) return 'scan';
  if (/^Person_\w+$/i.test(id)) return 'person';
  if (/^(GLOB[\w]*|NR|NEW_ADMIN[A-Z_]*)_\w+$/.test(id)) return 'place';
  if (/^ORG_\w+$/i.test(id)) return 'group';
  if (/^Polity_\w+$/i.test(id)) return 'polity';
  // Ships come from several sources: gzm_ship…, DAS_ship…, bgb_ship…, monsoon_traders_ship…, leenstra_ship…
  if (/^[a-z][a-z_]*_ship\d+(_\d+)?$/i.test(id)) return 'ship';
  if (/^[a-z][a-z_]*_voyage\d+(_\d+)?$/i.test(id)) return 'voyage';
  if (/^(CU|UC)_\w+$/.test(id)) return 'conversion';
  if (UUID_RE.test(id)) return 'thesaurus';
  if (/^\d+[A-Za-z]?$/.test(id)) return 'inventory';
  return null;
}

export interface ScanRef {
  scanId: string;
  inventory: string;
  canvasUri: string;
  manifestUri: string;
}

export function scanRef(scanId: string): ScanRef | null {
  const match = SCAN_RE.exec(scanId);
  if (!match) return null;
  return {
    scanId,
    inventory: match[2],
    canvasUri: uriFor('scan', scanId),
    manifestUri: manifestUri(match[2]),
  };
}

export const manifestUri = (inventory: string): string => `${config.dataBase}/inventory:${inventory}.manifest`;

/** Every scan id of a document, e.g. NL-HaNA_1.04.02_1968_0347-0350 -> _0347, _0348, _0349, _0350. */
export function documentScanIds(documentId: string): string[] {
  const match = DOCUMENT_RE.exec(documentId);
  if (!match) return SCAN_RE.test(documentId) ? [documentId] : [];
  const [, archive, inventory, from, to] = match;
  const width = from.length;
  const start = Number(from);
  const end = Number(to);
  if (!(end >= start)) return [];
  const ids: string[] = [];
  for (let n = start; n <= end; n += 1) ids.push(`${archive}_${inventory}_${String(n).padStart(width, '0')}`);
  return ids;
}

/** Whether a scan falls inside a document's scan range, without expanding the range. */
export function documentContainsScan(documentId: string, scanId: string): boolean {
  const doc = DOCUMENT_RE.exec(documentId);
  const scan = SCAN_RE.exec(scanId);
  if (!doc || !scan || doc[1] !== scan[1] || doc[2] !== scan[2]) return false;
  const n = Number(scan[3]);
  return n >= Number(doc[3]) && n <= Number(doc[4]);
}

// --- Links into the Globalise viewer -----------------------------------------------------------
// The viewer's paths name an inventory, a scan or a document by their page numbers
// (createViewerPath in the portal's @globalise/common/uri):
//   /hdl:20.500.14722/inventory:1968               an inventory
//   /hdl:20.500.14722/inventory:1968/0347          a scan
//   /hdl:20.500.14722/inventory:1968/0347-0350     a document
// The viewer finds the manifest and canvas itself from the path; the url parameters it reads are
// those of the search (q, facets), `snippet` (a hit to open), `hit-index`, `annotation` (a mention
// to highlight on a scan) and `view` (validateManifestUrlParams in @globalise/router).

const viewerPath = (inventory: string, pages?: string): string =>
  `${config.portalBase}/hdl:20.500.14722/inventory:${encodeURIComponent(inventory)}${pages ? `/${pages}` : ''}`;

/**
 * Opens a scan in the Globalise viewer (transcription next to the facsimile). With an annotation
 * (the id of an entity or event annotation on that scan, as get_scan lists them), the viewer
 * highlights that mention on the scan.
 */
export function viewerUrlForScan(scanId: string, annotationId?: string | null, view?: 'translation'): string | null {
  const ref = scanRef(scanId);
  if (!ref) return null;
  const page = scanId.split('_').pop()!;
  const params = new URLSearchParams({ ...(annotationId ? { annotation: annotationId } : {}), ...(view ? { view } : {}) });
  return `${viewerPath(ref.inventory, page)}${params.size ? `?${params}` : ''}`;
}

/** The viewer on a scan with the English translation of the page next to it. */
export const viewerUrlForTranslation = (scanId: string): string | null => viewerUrlForScan(scanId, null, 'translation');

/** A search to highlight in the viewer: `q` in the portal's syntax, `snippet` a piece of text around one hit. */
export interface ViewerHighlight {
  q: string;
  snippet: string;
}

/**
 * Opens a document in the viewer. Without a highlight: at its first scan. With one (as the links of
 * globalise.nl/search do): the viewer runs `q` on the document, highlights every hit, finds
 * `snippet` in the text of the document (exactly, as a substring) and opens the scan of the hit
 * inside it, which it places with the portal's offset database. If it can't find the snippet it
 * says "Search result could not be located" and shows the first hit.
 */
export function viewerUrlForDocument(documentId: string, highlight?: ViewerHighlight | null): string | null {
  const match = DOCUMENT_RE.exec(documentId);
  if (!match) return SCAN_RE.test(documentId) ? viewerUrlForScan(documentId) : null;
  const [, , inventory, from, to] = match;
  const path = viewerPath(inventory, `${from}-${to}`);
  if (!highlight?.q || !highlight.snippet) return path;
  return `${path}?${new URLSearchParams({ q: highlight.q, snippet: highlight.snippet })}`;
}

/**
 * The page of a reference record or concept on the portal, its object card: the address of the
 * record with the portal as host (createObjectCardPath in the portal). The one place that makes it.
 */
export const recordPage = (kind: EntityKind, id: string): string => `${config.portalBase}/hdl:20.500.14722/${kind}:${localId(id)}`;

/** The kinds of record that have such a page. */
export const hasRecordPage = (kind: EntityKind): boolean => ['person', 'place', 'ship', 'group', 'polity', 'thesaurus', 'conversion'].includes(kind);

/** An address of the Globalise data, on the host of now or the one before it. */
export const isGlobaliseUri = (id: unknown): id is string => typeof id === 'string' && /^https:\/\/(id\.globalise\.nl|data\.globalise\.huygens\.knaw\.nl)\/hdl:20\.500\.14722\//.test(id);

/** Opens an inventory (a volume) in the viewer, at its first scan. */
export const viewerUrlForInventory = (inventory: string): string => viewerPath(inventory);

/** IIIF Image API URL for a scaled version or a region of an image service. */
export function iiifImageUrl(serviceId: string, options: { region?: string; width?: number } = {}): string {
  const region = options.region ?? 'full';
  const size = options.width ? `${options.width},` : 'max';
  return `${serviceId}/${region}/${size}/0/default.jpg`;
}
