// Scan-level ground truth: the page image (IIIF), the page transcription (normalised and
// diplomatic HTR text), and the entity/event annotations the NLP pipeline made on that page.

import { config } from '../config.ts';
import { fetchJson, UpstreamError, withUpstreamSlot } from '../util/http.ts';
import { iiifImageUrl, isGlobaliseUri, type ScanRef } from './ids.ts';
import { labelOf } from './linkedart.ts';

type Obj = Record<string, any>;
const asArray = <T>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);

export interface ScanImage {
  width: number;
  height: number;
  /** IIIF Image API service base; append /region/size/rotation/quality.format */
  service: string;
  full: string;
  preview: string;
}

/** Looks up a scan's image in its inventory manifest (manifests are cached; one per inventory). */
export async function scanImage(ref: ScanRef): Promise<ScanImage | null> {
  const manifest = await fetchJson<Obj>(ref.manifestUri);
  // Match by the canvas name: older manifests have their ids on data.globalise.huygens.knaw.nl.
  const canvas = asArray<Obj>(manifest.items).find((item) => typeof item?.id === 'string' && item.id.endsWith(`/canvas:${ref.scanId}`));
  const body = canvas?.items?.[0]?.items?.[0]?.body;
  const service = asArray<Obj>(body?.service)[0]?.id ?? asArray<Obj>(body?.service)[0]?.['@id'];
  if (!service) return null;
  return {
    width: Number(canvas?.width ?? body?.width ?? 0),
    height: Number(canvas?.height ?? body?.height ?? 0),
    service,
    full: iiifImageUrl(service),
    preview: iiifImageUrl(service, { width: 1200 }),
  };
}

/** The title/date ranges (table of contents) of an inventory, as listed in its manifest. */
export async function inventoryInfo(inventory: string): Promise<{ label: string | null; scanCount: number; metadata: Record<string, string> }> {
  const manifest = await fetchJson<Obj>(`${config.dataBase}/inventory:${inventory}.manifest`);
  const metadata: Record<string, string> = {};
  for (const entry of asArray<Obj>(manifest.metadata)) {
    const key = firstLang(entry.label);
    const value = firstLang(entry.value);
    if (key && value) metadata[key] = value;
  }
  return { label: firstLang(manifest.label), scanCount: asArray(manifest.items).length, metadata };
}

function firstLang(value: any): string | null {
  if (!value || typeof value !== 'object') return typeof value === 'string' ? value : null;
  const list = Object.values(value).flat();
  return list.length ? list.map(String).join('; ') : null;
}

interface Word {
  text: string;
  box: [number, number, number, number]; // x, y, w, h
  /** Start of the word in the page's diplomatic (HTR) text. */
  order: number;
  /** End of the word in that text, when the transcription gives it. */
  end?: number;
}

export interface ScanTranscription {
  normalized: string | null;
  diplomatic: string | null;
  words: Word[];
}

export async function scanTranscription(scanId: string): Promise<ScanTranscription> {
  const page = await fetchJson<Obj>(`${config.dataBase}/annotations:transcriptions:${scanId}`);
  const items = asArray<Obj>(page.items);
  const pageText = (suffix: string) => {
    const anno = items.find((a) => a.textGranularity === 'page' && String(a.id).endsWith(suffix));
    return asArray<Obj>(anno?.body).find((b) => typeof b?.value === 'string')?.value ?? null;
  };
  const words: Word[] = [];
  for (const anno of items) {
    if (anno.textGranularity !== 'word') continue;
    const text = asArray<Obj>(anno.body).find((b) => typeof b?.value === 'string')?.value;
    const targets = asArray<Obj>(anno.target);
    const svg = targets.find((t) => t?.selector?.type === 'SvgSelector')?.selector?.value;
    const position = targets.flatMap((t) => asArray<Obj>(t?.selector)).find((s) => s?.type === 'TextPositionSelector');
    const box = svg ? boundingBox(svg) : null;
    if (text && box) words.push({ text, box, order: Number(position?.start ?? words.length), ...(position?.end !== undefined ? { end: Number(position.end) } : {}) });
  }
  words.sort((a, b) => a.order - b.order);
  return { normalized: pageText('#page-normalized'), diplomatic: pageText('#page-htr'), words };
}

function boundingBox(svg: string): [number, number, number, number] | null {
  const numbers = [...svg.matchAll(/(-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  if (!numbers.length) return null;
  const xs = numbers.map((p) => p[0]);
  const ys = numbers.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
}

const normaliseWord = (w: string) => w.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');

/**
 * The best alignment of a quote's words with a run of words: greedy, allowing one skipped word on
 * either side per step, so it tolerates HTR noise. Null unless at least half of the quote matches.
 */
function alignWords(words: string[], quote: string): { start: number; end: number; score: number; quoteWords: number } | null {
  const target = quote.split(/\s+/).map(normaliseWord).filter(Boolean);
  if (!target.length || !words.length) return null;
  let best = { start: -1, end: -1, score: 0 };
  for (let start = 0; start < words.length; start += 1) {
    if (words[start] !== target[0] && words[start] !== target[1]) continue;
    let score = 0;
    let t = 0;
    let i = start;
    while (i < words.length && t < target.length) {
      if (words[i] === target[t]) {
        score += 1;
        i += 1;
        t += 1;
      } else if (words[i + 1] === target[t]) i += 1;
      else t += 1;
    }
    if (score > best.score) best = { start, end: i - 1, score };
  }
  // A quote of up to three words is found as a whole; of a longer one seven words in ten (HTR noise).
  const needed = target.length <= 3 ? target.length : Math.ceil(target.length * 0.7);
  if (best.start < 0 || best.score < needed) return null;
  return { ...best, quoteWords: target.length };
}

/**
 * Finds a quoted passage among the page's words and returns the IIIF region around it.
 * Tolerant of HTR noise: the best window with at least half of the quote's words matching wins.
 */
export function locateQuote(
  words: Word[],
  quote: string,
  padding = 60,
): { region: string; matchedWords: number; quoteWords: number; matchedText: string; htr?: { start: number; end: number } } | null {
  // A word that is broken off at the end of a line ("Com¬" / "„mandeur") is one word of a quote.
  const units: Word[][] = [];
  for (let i = 0; i < words.length; i += 1) {
    const brokenOff = /[¬=-]$/.test(words[i].text.trim()) && words[i + 1] !== undefined;
    units.push(brokenOff ? [words[i], words[(i += 1)]] : [words[i]]);
  }
  const best = alignWords(units.map((unit) => normaliseWord(unit.map((w) => w.text).join(''))), quote);
  if (!best) return null;
  const span = units.slice(best.start, best.end + 1).flat();
  const x0 = Math.min(...span.map((w) => w.box[0])) - padding;
  const y0 = Math.min(...span.map((w) => w.box[1])) - padding;
  const x1 = Math.max(...span.map((w) => w.box[0] + w.box[2])) + padding;
  const y1 = Math.max(...span.map((w) => w.box[1] + w.box[3])) + padding;
  const x = Math.max(0, Math.round(x0));
  const y = Math.max(0, Math.round(y0));
  return {
    region: `${x},${y},${Math.round(x1 - x)},${Math.round(y1 - y)}`,
    matchedWords: best.score,
    quoteWords: best.quoteWords,
    matchedText: span.map((w) => w.text).join(' '),
    ...(span.at(-1)!.end !== undefined ? { htr: { start: span[0].order, end: span.at(-1)!.end! } } : {}),
  };
}

/**
 * Finds a quoted passage in a text (the text of a document as the index has it): where it starts
 * and ends, as character offsets, so that the exact text can be sent to the viewer as a snippet.
 */
export function locateInText(text: string, quote: string): { start: number; end: number; matchedWords: number; quoteWords: number } | null {
  const tokens = [...text.matchAll(/\S+/g)].map((m) => ({ word: normaliseWord(m[0]), start: m.index, end: m.index + m[0].length })).filter((t) => t.word);
  const best = alignWords(tokens.map((t) => t.word), quote);
  if (!best) return null;
  return { start: tokens[best.start].start, end: tokens[best.end].end, matchedWords: best.score, quoteWords: best.quoteWords };
}

export interface PageAnnotation {
  /** The annotation's id (…/annotations:entities:<scan>#annotation:12): the viewer highlights it with ?annotation=. */
  id: string | null;
  kind: 'entity' | 'event';
  type: string;
  label: string | null;
  classification: string | null;
  quote: string | null;
  /** Linked records (places, concepts, ...) mentioned in the annotation body. */
  links: string[];
  /** IIIF URL of the region on the scan, when the annotation has one. */
  region: string | null;
  /** Where the annotation is in the page's diplomatic (HTR) text. */
  htr: { start: number; end: number } | null;
}

/** Entity and event annotations on one scan, flattened; `notRead` names a kind that could not be read (not: has none). */
export async function scanAnnotations(scanId: string): Promise<{ annotations: PageAnnotation[]; notRead: string[] }> {
  const notRead: string[] = [];
  const load = (kind: 'entities' | 'events') =>
    fetchJson<Obj>(`${config.dataBase}/annotations:${kind}:${scanId}`).catch((error: unknown) => {
      // A scan without annotations of a kind has no page of them: that is none, not a failure.
      if (!(error instanceof UpstreamError && error.status === 404)) notRead.push(`${kind} (${error instanceof Error ? error.message : String(error)})`);
      return { items: [] } as Obj;
    });
  const [entities, events] = await Promise.all([load('entities'), load('events')]);
  const flatten = (page: Obj, kind: PageAnnotation['kind']): PageAnnotation[] =>
    asArray<Obj>(page.items).map((anno) => {
      const body = asArray<Obj>(anno.body)[0] ?? {};
      const subject = body.has_classificatory_subject ?? body;
      const targets = asArray<Obj>(anno.target);
      const quote = targets.flatMap((t) => asArray<Obj>(t?.selector)).find((s) => s?.type === 'TextQuoteSelector')?.exact ?? null;
      const region = targets.find((t) => t?.type === 'DigitalObject' && typeof t.id === 'string' && !t.id.includes('/full/'))?.id ?? null;
      const onHtr = targets.find((t) => String(t?.source?.id ?? t?.source ?? '').endsWith('#page-htr'));
      const position = asArray<Obj>(onHtr?.selector).find((s) => s?.type === 'TextPositionSelector');
      const htr = position && Number.isFinite(Number(position.start)) && Number.isFinite(Number(position.end)) ? { start: Number(position.start), end: Number(position.end) } : null;
      return {
        id: typeof anno.id === 'string' ? anno.id : null,
        kind,
        type: String(asArray(subject.type)[0] ?? asArray(body.type)[0] ?? ''),
        label: body.label ?? labelOf(body) ?? null,
        classification: labelOf(body.classified_as) ?? null,
        quote,
        links: collectUris(body),
        region,
        htr,
      };
    });
  return { annotations: [...flatten(entities, 'entity'), ...flatten(events, 'event')], notRead };
}

// The records and concepts that an annotation is linked to. What it is classified as (the concept
// of its type: Place, Date) is its type, not a link.
function collectUris(node: unknown, out = new Set<string>(), depth = 0): string[] {
  if (depth > 8 || !node || typeof node !== 'object') return [...out];
  if (Array.isArray(node)) node.forEach((n) => collectUris(n, out, depth + 1));
  else {
    const id = (node as Obj).id;
    if (isGlobaliseUri(id) && !id.includes('/annotations:') && !id.includes('/type:')) out.add(id);
    for (const [key, value] of Object.entries(node as Obj)) if (key !== 'classified_as') collectUris(value, out, depth + 1);
  }
  return [...out];
}

/** Downloads a (scaled) scan image for multimodal models. */
export function fetchImageBase64(url: string): Promise<{ data: string; mimeType: string; bytes: number }> {
  return withUpstreamSlot(url, async () => {
    const response = await fetch(url, { headers: { 'User-Agent': config.userAgent }, signal: AbortSignal.timeout(config.requestTimeoutMs) }).catch((error: unknown) => {
      throw new UpstreamError(`Could not reach the image server ${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`, 0, url);
    });
    if (!response.ok) throw new UpstreamError(`The image server answered ${response.status} for ${url}`, response.status, url);
    const buffer = Buffer.from(await response.arrayBuffer());
    return { data: buffer.toString('base64'), mimeType: response.headers.get('content-type')?.split(';')[0] || 'image/jpeg', bytes: buffer.length };
  });
}
