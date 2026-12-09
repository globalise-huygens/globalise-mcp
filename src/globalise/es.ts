import { config, INDICES, type IndexKey } from '../config.ts';
import { bodyFits, fetchJson, UpstreamError } from '../util/http.ts';

export interface EsHit<S = Record<string, unknown>> {
  _index: string;
  _id: string;
  _score: number | null;
  _source: S;
  highlight?: Record<string, string[]>;
}

export interface EsResponse<S = Record<string, unknown>> {
  took: number;
  _shards?: { failed: number; failures?: Array<{ reason?: { reason?: string | null } }> };
  hits: { total: { value: number; relation: 'eq' | 'gte' }; hits: EsHit<S>[] };
  aggregations?: Record<string, any>;
}

export type EsQuery = Record<string, unknown>;

/**
 * Elasticsearch answers with the results of the parts of an index that did answer, as if they were
 * all, when another part failed (for instance on a translation longer than the highlighter reads).
 * Such an answer is not used as the results.
 */
export function failIfNotWhole<R extends { _shards?: EsResponse['_shards'] }>(response: R, url = ''): R {
  const shards = response?._shards;
  if (shards && shards.failed > 0) {
    throw new UpstreamError(`A part of the search index failed, so the answer would be incomplete: ${shards.failures?.[0]?.reason?.reason ?? 'unknown reason'}`, 502, url);
  }
  return response;
}

export async function esSearch<S = Record<string, unknown>>(index: IndexKey, body: Record<string, unknown>): Promise<EsResponse<S>> {
  const url = `${config.searchBase}/${INDICES[index]}/_search`;
  return failIfNotWhole(await fetchJson<EsResponse<S>>(url, { method: 'POST', body: JSON.stringify(body), contentType: 'application/json' }), url);
}

/**
 * Splits items into batches whose request (made by `bodyOf`) fits within what the search server
 * takes, the largest first: halves a batch until it fits. A single item that does not fit stays
 * a batch of its own, and fails with a message when sent.
 */
export function batchesThatFit<T>(items: T[], bodyOf: (batch: T[]) => unknown, largest = 1000): T[][] {
  const out: T[][] = [];
  const place = (batch: T[]) => {
    if (batch.length <= 1 || bodyFits(JSON.stringify(bodyOf(batch)))) out.push(batch);
    else {
      const half = Math.ceil(batch.length / 2);
      place(batch.slice(0, half));
      place(batch.slice(half));
    }
  };
  for (let i = 0; i < items.length; i += largest) place(items.slice(i, i + largest));
  return out;
}

/** One search over several indices (e.g. every object index with a `place` field). */
export async function esSearchIndices<S = Record<string, unknown>>(indices: IndexKey[], body: Record<string, unknown>): Promise<EsResponse<S>> {
  const url = `${config.searchBase}/${indices.map((index) => INDICES[index]).join(',')}/_search`;
  return failIfNotWhole(await fetchJson<EsResponse<S>>(url, { method: 'POST', body: JSON.stringify(body), contentType: 'application/json' }), url);
}

export async function esMsearch(searches: Array<{ index: IndexKey; body: Record<string, unknown> }>): Promise<Array<EsResponse | { error: unknown }>> {
  if (!searches.length) return [];
  const ndjson = `${searches.flatMap(({ index, body }) => [JSON.stringify({ index: INDICES[index] }), JSON.stringify(body)]).join('\n')}\n`;
  const data = await fetchJson<{ responses: Array<EsResponse | { error: unknown }> }>(`${config.searchBase}/_msearch`, {
    method: 'POST',
    body: ndjson,
    contentType: 'application/x-ndjson',
  });
  // A response that a part of the index did not give is an error, as in esSearch.
  return (data.responses ?? []).map((response) => ('error' in response || !response._shards?.failed ? response : { error: response._shards.failures?.[0]?.reason?.reason ?? 'a part of the index failed' }));
}

export const countOf = (response: unknown): number => Number((response as EsResponse)?.hits?.total?.value ?? 0);

export const countBody = (query: EsQuery) => ({ size: 0, track_total_hits: true, query });

/** Titles in the object indices are lists of names; some pack several spellings into one string with "|". */
export function splitTitles(titles: unknown): string[] {
  const list = Array.isArray(titles) ? titles : titles ? [titles] : [];
  return [...new Set(list.flatMap((title) => String(title).split('|')).map((title) => title.trim()).filter(Boolean))];
}

/** The concrete, dated index name behind an alias (e.g. annotated-documents.2026.11.05), for citations. */
export function indexVersions(response: EsResponse): string[] {
  return [...new Set(response.hits.hits.map((hit) => hit._index))];
}
