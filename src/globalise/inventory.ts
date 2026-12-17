// What the files of an inventory say about it, without the search index:
//  - the table of contents of its manifest: the documents of the inventory, as top-level IIIF Ranges
//    (one per document of the index, with the same ids; a Range inside one is a part of it that
//    the index does not have as a document). Two Ranges can have the same id: two items of the
//    table of contents on the same scans, which the index has as one document with the title and
//    date of its record;
//  - the inventory set (<data>/inventory:set, listed in <data>/catalog.json): the archive
//    hierarchy, from 1.04.02 through its parts and series down to each inventory. An inventory can
//    be in more than one series.

import { config } from '../config.ts';
import { LruCache } from '../util/cache.ts';
import { fetchJson } from '../util/http.ts';
import { dateOf } from './documentFields.ts';
import { documentContainsScan, manifestUri, uriFor } from './ids.ts';

type Obj = Record<string, any>;
const list = (value: unknown): Obj[] => (Array.isArray(value) ? value : value ? [value as Obj] : []);

/** The first value of a IIIF language map ({ en: ['…'] }). */
function firstValue(map: unknown): string | null {
  if (typeof map === 'string') return map;
  if (!map || typeof map !== 'object') return null;
  const value = Object.values(map as Record<string, unknown>).flat()[0];
  return typeof value === 'string' && value.trim() ? value : null;
}

/** "1726-01-26 / 1726-01-26" as the answers give a date: one day, or the first and last. */
function rangeDate(value: string | null): string | null {
  if (!value) return null;
  const [begin, end] = value.split(' / ');
  return end === undefined ? begin : dateOf({ dateBegin: begin || undefined, dateEnd: end || undefined });
}

export interface TocEntry {
  title: string | null;
  date: string | null;
}

export interface TocDocument {
  document_id: string;
  /** The scans of the document, as the Range has them (in order). */
  scans: number;
  /** The items of the table of contents on these scans: one, or more on the same scans. */
  entries: TocEntry[];
}

/** The documents of an inventory, in the order of its table of contents (the top-level Ranges). */
export function tableOfContents(manifest: Obj): TocDocument[] {
  const byId = new Map<string, TocDocument>();
  for (const range of list(manifest.structures).flatMap((top) => list(top.items))) {
    if (range.type !== 'Range' || typeof range.id !== 'string') continue;
    const documentId = range.id.split('/range/')[1];
    if (!documentId || documentId.includes('/')) continue;
    const metadata = new Map<string, string>();
    for (const entry of list(range.metadata)) {
      const key = firstValue(entry.label);
      const value = firstValue(entry.value);
      if (key && value) metadata.set(key, value);
    }
    const entry = { title: metadata.get('Title') ?? null, date: rangeDate(metadata.get('Date') ?? null) };
    const known = byId.get(documentId);
    if (known) known.entries.push(entry);
    else byId.set(documentId, { document_id: documentId, scans: list(range.items).filter((item) => item.type === 'Canvas').length, entries: [entry] });
  }
  return [...byId.values()];
}

/** The documents of an inventory, from its manifest (the one get_scan reads for the image: cached). */
export async function inventoryDocuments(inventory: string): Promise<TocDocument[]> {
  return tableOfContents(await fetchJson<Obj>(manifestUri(inventory)));
}

/** The title and date of a document as its record has them (the index takes them from it). */
export function documentTitleAndDate(record: Obj): TocEntry {
  const title = list(record.title).map((t) => t.content).find((c) => typeof c === 'string' && c.trim()) ?? null;
  const timespan = record.produced_by?.timespan;
  const day = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 10) : undefined);
  return { title, date: dateOf({ dateBegin: day(timespan?.begin_of_the_begin), dateEnd: day(timespan?.end_of_the_end) }) };
}

export interface ContainingDocument {
  document_id: string;
  title: string | null;
  date: string | null;
  /** The document has no date of its own: date is that of its inventory, as the index gives it. */
  date_is_of_the_inventory?: true;
  uri: string;
  /** More than one item of the table of contents on the scans of the document: all of them. */
  table_of_contents_entries?: TocEntry[];
  /** Other documents on the same scan: one can end on the scan where the next begins. */
  also_in_documents?: string[];
}

/** The date of an inventory in its manifest ("1720-01-01 / 1720-12-31"). */
export function inventoryDate(manifest: Obj): string | null {
  const entry = list(manifest.metadata).find((e) => firstValue(e.label) === 'Date');
  return rangeDate(entry ? firstValue(entry.value) : null);
}

/**
 * The document that contains a scan, from the table of contents of its inventory, with the title
 * and date of its record (which get_scan reads for the translation as well: cached). Without the
 * record, those of the first item of the table of contents on its scans. A document without a
 * date has the date of its inventory, as in the index (and in the search results).
 */
export async function containingDocument(scanId: string, inventory: string): Promise<ContainingDocument | null> {
  const manifest = await fetchJson<Obj>(manifestUri(inventory));
  const [found, ...others] = tableOfContents(manifest).filter((doc) => documentContainsScan(doc.document_id, scanId));
  if (!found) return null;
  const uri = uriFor('document', found.document_id);
  const { title, date } = await fetchJson<Obj>(uri).then(documentTitleAndDate, () => found.entries[0]);
  const ofInventory = date ? null : inventoryDate(manifest);
  return {
    document_id: found.document_id,
    title,
    date: date ?? ofInventory,
    ...(ofInventory ? { date_is_of_the_inventory: true as const } : {}),
    uri,
    ...(found.entries.length > 1 ? { table_of_contents_entries: found.entries } : {}),
    ...(others.length ? { also_in_documents: others.map((doc) => doc.document_id) } : {}),
  };
}

// --- The inventory set: where an inventory is in the archive -------------------------------------

export const INVENTORY_SET = `${config.dataBase}/inventory:set`;

export interface ArchivePlacement {
  /** From the archive down to the series the inventory is in, joined with " • ". */
  path: string;
  /** The inventories of that series, in the order of the inventory set. */
  series_inventories: number;
  previous_inventory: string | null;
  next_inventory: string | null;
}

/** "div.nrs.<slug> - Title" (a series of loose numbers, named by a slug) as "div.nrs. Title". */
const setLabel = (label: string): string => label.replace(/^div\.nrs\.\S* - /, 'div.nrs. ');

/** Every inventory of the set, with each place of it in the archive. */
export function archivePlacements(set: Obj): Map<string, ArchivePlacement[]> {
  const placements = new Map<string, ArchivePlacement[]>();
  const walk = (node: Obj, path: string[]) => {
    const members = list(node.member);
    const inventories = members
      .filter((member) => member.type !== 'Set')
      .map((member) => list(member.identified_by)[0]?.content ?? /inventory:([^/#?]+)$/.exec(String(member.id ?? ''))?.[1])
      .filter((inventory): inventory is string => typeof inventory === 'string');
    inventories.forEach((inventory, i) => {
      const placement = {
        path: path.join(' • '),
        series_inventories: inventories.length,
        previous_inventory: inventories[i - 1] ?? null,
        next_inventory: inventories[i + 1] ?? null,
      };
      placements.set(inventory, [...(placements.get(inventory) ?? []), placement]);
    });
    for (const member of members) if (member.type === 'Set') walk(member, [...path, setLabel(String(member._label ?? ''))]);
  };
  walk(set, []);
  return placements;
}

// The set is some 10 MB: read once and kept as the placements, not in the response cache.
const placementCache = new LruCache<Map<string, ArchivePlacement[]>>(1, 6 * 60 * 60_000);

/** The places of an inventory in the archive (none for an inventory that is not in the set). */
export async function inventoryPlacements(inventory: string): Promise<ArchivePlacement[]> {
  const placements = await placementCache.getOrCompute('set', async () => archivePlacements(await fetchJson<Obj>(INVENTORY_SET, { noCache: true })));
  return placements.get(inventory) ?? [];
}
