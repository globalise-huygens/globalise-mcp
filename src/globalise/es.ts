import { config, INDICES, type IndexKey } from '../config.ts';
import { fetchJson, UpstreamError } from '../util/http.ts';

export interface EsHit<S = Record<string, unknown>> {
  _index: string;
  _id: string;
  _score: number | null;
  _source: S;
  highlight?: Record<string, string[]>;
}

export interface EsResponse<S = Record<string, unknown>> {
  took: number;
  timed_out?: boolean;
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
export function failIfNotWhole<R extends { _shards?: EsResponse['_shards']; timed_out?: boolean }>(response: R, url = ''): R {
  if (response?.timed_out) throw new UpstreamError(TOO_LONG, 504, url);
  const shards = response?._shards;
  if (shards && shards.failed > 0) {
    throw new UpstreamError(`A part of the search index failed, so the answer would be incomplete: ${shards.failures?.[0]?.reason?.reason ?? 'unknown reason'}`, 502, url);
  }
  return response;
}

/** `timeoutMs`: wait at most this long, for a request that an answer can do without. */
export interface EsOptions {
  timeoutMs?: number;
}

// The search server stops a search after this long and answers with what it has: that is no answer.
const SEARCH_TIMEOUT = `${config.searchTimeoutMs}ms`;
const TOO_LONG = `The search server stopped this search after ${Math.round(config.searchTimeoutMs / 1000)} seconds, so its answer would be incomplete. Narrow it: more letters in a wildcard or regular expression, fewer of them, a year range, fewer documents per page or sample`;

// An answer that a part of the index did not give is refused before it is kept: the next request asks again.
const search = <S>(url: string, body: Record<string, unknown>, options: EsOptions = {}): Promise<EsResponse<S>> =>
  fetchJson<EsResponse<S>>(url, { method: 'POST', body: JSON.stringify({ timeout: SEARCH_TIMEOUT, ...body }), contentType: 'application/json', timeoutMs: options.timeoutMs, check: (response) => void failIfNotWhole(response, url) });

export function esSearch<S = Record<string, unknown>>(index: IndexKey, body: Record<string, unknown>, options?: EsOptions): Promise<EsResponse<S>> {
  return search<S>(`${config.searchBase}/${INDICES[index]}/_search`, body, options);
}

/** One search over several indices (e.g. every object index with a `place` field). */
export function esSearchIndices<S = Record<string, unknown>>(indices: IndexKey[], body: Record<string, unknown>): Promise<EsResponse<S>> {
  return search<S>(`${config.searchBase}/${indices.map((index) => INDICES[index]).join(',')}/_search`, body);
}

export async function esMsearch(searches: Array<{ index: IndexKey; body: Record<string, unknown> }>): Promise<Array<EsResponse | { error: unknown }>> {
  if (!searches.length) return [];
  const ndjson = `${searches.flatMap(({ index, body }) => [JSON.stringify({ index: INDICES[index] }), JSON.stringify({ timeout: SEARCH_TIMEOUT, ...body })]).join('\n')}\n`;
  // A response that a part of the index did not give is an error, as in esSearch.
  const read = (response: EsResponse | { error: unknown }) =>
    'error' in response ? response : response.timed_out ? { error: TOO_LONG } : response._shards?.failed ? { error: response._shards.failures?.[0]?.reason?.reason ?? 'a part of the index failed' } : response;
  const data = await fetchJson<{ responses: Array<EsResponse | { error: unknown }> }>(`${config.searchBase}/_msearch`, {
    method: 'POST',
    body: ndjson,
    contentType: 'application/x-ndjson',
    // An answer with a search that failed is not kept: the next request asks again.
    check: (answer) => {
      if ((answer.responses ?? []).some((response) => 'error' in read(response))) return false;
    },
  });
  return (data.responses ?? []).map(read);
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
