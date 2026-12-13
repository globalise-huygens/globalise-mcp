import { AsyncLocalStorage } from 'node:async_hooks';
import { gzipSync } from 'node:zlib';
import { config } from '../config.ts';
import { LruCache } from './cache.ts';
import { Semaphore } from './semaphore.ts';

export class UpstreamError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.status = status;
    this.url = url;
  }
}

// Bodies up to this size are sent as they are; larger ones gzipped, which the search server accepts.
const PLAIN_BODY_BYTES = 4_000;

/**
 * The body as it is sent: as it is when small, otherwise gzipped (a search with thousands of ids
 * zips to less than half). The search server takes 1 MB; a body that is still larger is not sent.
 */
export function encodeBody(body: string, url = ''): { body: string | Uint8Array<ArrayBuffer>; gzipped: boolean } {
  if (Buffer.byteLength(body) <= PLAIN_BODY_BYTES) return { body, gzipped: false };
  const zipped = gzipSync(body);
  if (zipped.byteLength > config.maxRequestBytes) {
    throw new UpstreamError(`This search is too large for the Globalise search server (${zipped.byteLength} bytes gzipped; it takes ${config.maxRequestBytes}). Use a narrower concept or region, or fewer words.`, 413, url);
  }
  return { body: new Uint8Array(zipped), gzipped: true };
}

/**
 * The tool call that a request is made for. When the call was stopped (it took too long), the
 * requests that it would still make are not sent: one that is under way is left to finish, because
 * another call can be waiting for the same answer.
 */
export const toolCall = new AsyncLocalStorage<{ stopped: boolean }>();
const stopIfNotWanted = (url: string) => {
  if (toolCall.getStore()?.stopped) throw new UpstreamError(`Not sent to ${new URL(url).host}: the call that asked for it was stopped`, 499, url);
};

const upstream = new Semaphore(config.maxConcurrentUpstream, config.maxQueueMs);
const busy = (url: string) => () => new UpstreamError(`This server has too many requests to the Globalise services waiting (more than ${Math.round(config.maxQueueMs / 1000)} s); the request to ${new URL(url).host} was not sent`, 503, url);

/** Runs any other upstream call (e.g. image downloads) under the same concurrency cap. */
export const withUpstreamSlot = async <T>(url: string, task: () => Promise<T>): Promise<T> => {
  stopIfNotWanted(url);
  return upstream.run(() => {
    stopIfNotWanted(url);
    return task();
  }, busy(url));
};
// What is kept is counted by the characters of the answers and of their requests (a request can
// be a megabyte): a few large records don't fill the memory. The parsed answers take some two to
// four times their characters in memory.
const cache = new LruCache<{ answer: unknown; chars: number }>(config.cacheEntries, config.cacheTtlMs, config.cacheChars);

interface FetchJsonOptions {
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  /** Skip the response cache (POST requests are cached by body unless this is set). */
  noCache?: boolean;
  maxBytes?: number;
  /** Wait at most this long, where a search should not wait for a service (default: config.requestTimeoutMs). */
  timeoutMs?: number;
}

interface FetchJsonCheck<T> {
  /**
   * Looks at an answer before it is kept: throws for one that is no answer (which then fails,
   * and is asked again next time), or returns false for one that is used but not kept.
   */
  check?: (answer: T) => void | false;
}

/**
 * Fetches JSON from a Globalise service. Always asks for JSON-LD: the persistent identifiers
 * content-negotiate, and without this header thesaurus URIs redirect to an HTML page.
 */
export async function fetchJson<T>(url: string, options: FetchJsonOptions & FetchJsonCheck<T> = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const key = `${method} ${url} ${options.body ?? ''}`;
  let keep = !options.noCache;
  const load = async () => {
    stopIfNotWanted(url);
    const read = await upstream.run(() => {
      // Again after the wait for a slot: the call can have been stopped in the meantime.
      stopIfNotWanted(url);
      return doFetch<T>(url, method, options);
    }, busy(url));
    if (options.check?.(read.answer) === false) keep = false;
    return read;
  };
  if (options.noCache) return (await load()).answer;
  const { answer } = await cache.getOrCompute(key, load, (read) => read.chars + key.length);
  if (!keep) cache.delete(key);
  return answer as T;
}

// What the search server says about a search it could not run, in a line: not its whole answer.
function reasonOf(detail: string): string {
  try {
    const error = (JSON.parse(detail) as { error?: { root_cause?: Array<{ reason?: string }>; reason?: string } | string }).error;
    const reason = typeof error === 'string' ? error : (error?.root_cause?.[0]?.reason ?? error?.reason);
    return reason ? `: ${reason.slice(0, 300)}` : '';
  } catch {
    return /^\s*</.test(detail) ? '' : detail ? `: ${detail.slice(0, 200)}` : '';
  }
}

// Answers that were too large to read, by their request: not downloaded again to find that out.
const tooLarge = new LruCache<number>(200, config.cacheTtlMs);

async function doFetch<T>(url: string, method: string, options: FetchJsonOptions): Promise<{ answer: T; chars: number }> {
  const key = `${method} ${url} ${options.body ?? ''}`;
  const known = tooLarge.get(key);
  if (known !== undefined) throw new UpstreamError(`Response from ${url} is too large (${known} characters)`, 413, url);
  const headers: Record<string, string> = {
    // Must be exactly this: thesaurus URIs only redirect to JSON-LD for this value, any other
    // Accept header (even one that includes it with a weight) lands on the Skosmos HTML page.
    Accept: 'application/ld+json',
    'User-Agent': config.userAgent,
  };
  if (options.contentType) headers['Content-Type'] = options.contentType;
  const encoded = options.body === undefined ? undefined : encodeBody(options.body, url);
  if (encoded?.gzipped) headers['Content-Encoding'] = 'gzip';

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: encoded?.body,
      redirect: 'follow',
      signal: AbortSignal.timeout(options.timeoutMs ?? config.requestTimeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UpstreamError(`Could not reach ${new URL(url).host}: ${reason}`, 0, url);
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    // The object store behind the persistent identifiers answers 403 for what it does not have.
    if (url.startsWith(config.dataBase) && (response.status === 403 || response.status === 404)) {
      throw new UpstreamError(`Nothing at ${url}: the Globalise data has no record, scan or inventory with this id. Check the id (search_reference_data and search_documents give ids)`, 404, url);
    }
    const what = response.status === 400 ? 'The search could not be run as it is written (check a regular expression or wildcard in it)' : `${response.status} ${response.statusText}`.trim();
    throw new UpstreamError(`${what}, from ${new URL(url).host}${reasonOf(detail)}`, response.status, url);
  }

  const maxBytes = options.maxBytes ?? config.maxRecordBytes;
  const declared = Number(response.headers.get('content-length') ?? 0);
  // content-length is the compressed size when gzip is used; this is only a cheap early check.
  if (declared > maxBytes) {
    throw new UpstreamError(`Response from ${url} is too large (${declared} bytes)`, 413, url);
  }
  const text = await response.text();
  if (text.length > maxBytes) {
    tooLarge.set(key, text.length);
    throw new UpstreamError(`Response from ${url} is too large (${text.length} characters)`, 413, url);
  }
  try {
    return { answer: JSON.parse(text) as T, chars: text.length };
  } catch {
    throw new UpstreamError(`Expected JSON from ${url} but got: ${text.slice(0, 120)}`, 502, url);
  }
}
