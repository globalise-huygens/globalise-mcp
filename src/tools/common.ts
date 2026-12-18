import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { IndexKey } from '../config.ts';
import { config, INDICES } from '../config.ts';
import { LEAST_LINKED } from '../globalise/documentFields.ts';
import { esSearch } from '../globalise/es.ts';
import { LruCache } from '../util/cache.ts';
import { toolCall, UpstreamError } from '../util/http.ts';

/** What every answer carries, so users can see where data came from and how far to trust it. */
export interface Provenance {
  sources: string[];
  index_versions?: string[];
  retrieved_at: string;
  caveats: string[];
}

export function provenance(sources: string[], caveats: string[], indexVersions?: string[]): Provenance {
  return {
    sources: [...new Set(sources)],
    ...(indexVersions?.length ? { index_versions: [...new Set(indexVersions)] } : {}),
    retrieved_at: new Date().toISOString(),
    // Tools combine caveat lists from several places; say each one once.
    caveats: [...new Set(caveats)],
  };
}

export const CAVEATS = {
  htr: 'Texts are uncorrected machine transcriptions (HTR) of 17th–18th-century Dutch: expect misreadings and spelling variation; a missing hit is weak evidence.',
  annotations: 'Entity and event tags are generated automatically and contain errors; the links from words to records (places, persons, ships, organisations, polities) and to thesaurus concepts are automatic too and can be wrong or missing (adjectives and misread words are also linked). The index tags every word by itself: where a name starts and ends is not recorded.',
  links: `A search by id (a picked record) finds the mentions that the text links to that record, in any spelling, and nothing else: mentions that were not linked are missed (${LEAST_LINKED}), wrong links are included. A search by name finds the words in that spelling inside a tagged name, whoever or whatever is meant: homonyms cause false hits, other spellings are missed.`,
  concepts: 'profession:, status:, identity:, attribute:, commodity:, shiptype:, document: and concept: find the words that the text links to the concept or to a concept below it (query_interpretation says which concepts); a typed value also finds the word itself inside a mention of that class. A word that is linked to no concept is only found as a word.',
  coverage: 'The corpus is a colonial company archive with uneven coverage across time and places; compare against corpus totals before interpreting counts.',
  regions: 'Regions are built from the place records: coordinates are single points (no boundaries; a large region such as a kingdom or island has one point), "part of" relations are recorded for only some places, and places without coordinates never fall inside a box or radius. Only mentions linked to a place id are found; unlinked or mislinked mentions are missed. Check region.top_linked_places in query_interpretation.',
  documents: 'Document boundaries, titles and dates are partly automatically derived; dates can be year-level approximations.',
  referenceData: 'Reference records are compiled from several sources and may be incomplete or undisambiguated; check the cited sources.',
  translation: 'English translations are machine translations by a language model of the machine transcription: unchecked, with the errors of both. Quote and cite the Dutch.',
  translationSearch: 'translation:( … ) searches the English machine translation, which inherits the errors of the transcription and adds its own (names, numbers and terms rendered differently, passages left out). Its words are searched as written (no stemming: pepper does not find peppers; use pepper*). A hit in the translation is not a reading of the source: find and quote the Dutch passage, and check it on the scan.',
  verify: 'Verify quotations, names and numbers on the scan (get_scan with quote=...) before relying on them.',
} as const;

const versionCache = new LruCache<string>(20, 60 * 60_000);

/** The concrete index name behind an alias (annotated-documents.2026.12.10 behind an alias of the documents), for citation. */
export async function indexVersion(index: IndexKey): Promise<string> {
  return versionCache.getOrCompute(index, async () => {
    const data = await esSearch(index, { size: 1, _source: false, query: { match_all: {} } });
    return data.hits.hits[0]?._index ?? INDICES[index];
  });
}

export function json(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] };
}

function errorResult(error: unknown): CallToolResult {
  const message = error instanceof UpstreamError
    ? `Globalise service error: ${error.message}${error.status === 429 || error.status >= 500 ? ' (the service may be busy; try again shortly or narrow the request)' : error.status === 0 ? ' (the request did not get an answer in time or the service is down; try again, or narrow the request if it was a broad search)' : ''}`
    : error instanceof Error
      ? error.message
      : String(error);
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/**
 * Wraps a tool handler so failures become readable tool errors instead of protocol errors, and so
 * that a call answers within config.toolTimeoutMs: with what took too long, not with silence.
 */
export function safe<A>(handler: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The requests of this call know it by this: once it is stopped, no new one is sent for it.
    const call = { stopped: false };
    const tooLong = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        call.stopped = true;
        reject(new Error(`This call took longer than ${Math.round(config.toolTimeoutMs / 1000)} seconds and was stopped; nothing was returned. Narrow it (fewer documents, a year range, a smaller page or sample) or ask for less in one call.`));
      }, config.toolTimeoutMs);
    });
    try {
      const work = toolCall.run(call, () => handler(args));
      // What still fails after the call was stopped has nowhere to go.
      work.catch(() => undefined);
      return await Promise.race([work, tooLong]);
    } catch (error) {
      return errorResult(error);
    } finally {
      clearTimeout(timer);
    }
  };
}

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
