import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config } from '../config.ts';
import { parseAnnotated, plainText, renderSegments, summariseEntities, type Counted, type TextFormat } from '../globalise/annotatedText.ts';
import { dateOf, languageName, settlementParts } from '../globalise/documentFields.ts';
import { esSearch } from '../globalise/es.ts';
import { documentScanIds, localId, parseId, recordPage, uriFor, viewerUrlForDocument, viewerUrlForScan } from '../globalise/ids.ts';
import { placeGraph } from '../globalise/places.ts';
import { labelsFor } from '../globalise/lookup.ts';
import { locateInText, locateQuote, scanTranscription } from '../globalise/scan.ts';
import { conceptLabels } from '../globalise/concepts.ts';
import { RECORD_PAGES } from '../globalise/referenceContext.ts';
import { documentTranslations, TRANSLATION_NOTE, type PageTranslation } from '../globalise/translations.ts';
import { CAVEATS, json, provenance, READ_ONLY, safe } from './common.ts';

type Args = {
  document_id: string;
  text_format?: TextFormat | 'none';
  offset?: number;
  max_chars?: number;
  locate_quote?: string;
  translation?: 'none' | 'pages';
  translation_from_scan?: number;
};

const MAX_LOCATE_SCANS = 60;
/** As many records, concepts and names per kind as the summary of a document lists. */
const TAGGED_PER_KIND = 30;

export function registerGetDocument(server: McpServer) {
  server.registerTool(
    'get_document',
    {
      title: 'Read a VOC document',
      description:
        'Returns one document: metadata (title, date, place of writing, document types, languages, archive path), its transcription (paged by characters; "inline" shows entity/event tags with ids), a summary of what its text is linked to (places, persons, ships, organisations, polities, concepts) and of its classes of mentions and events, its scans with viewer links, and the English machine translation of its pages (translation=pages). With locate_quote, finds the passage in the text and the scan(s) it is on, so it can be checked with get_scan, and gives a viewer link that opens the document at that passage with it highlighted.',
      inputSchema: {
        document_id: z.string().describe('Document id (e.g. NL-HaNA_1.04.02_1968_0347-0350) or its URI.'),
        text_format: z.enum(['plain', 'inline', 'none']).default('plain').describe('inline shows the tags as [text]{class links}, e.g. [Specx]{per_name person:Person_26312}, [Coopman]{prf thesaurus:<id>}, [gearriveert]{Arriving}.'),
        offset: z.number().int().min(0).default(0).describe('Character offset into the text, for paging long documents.'),
        max_chars: z.number().int().min(500).max(40_000).default(12_000),
        locate_quote: z.string().max(500).optional().describe('A passage (a few words is enough) to find among the document\'s scans.'),
        translation: z.enum(['none', 'pages']).default('none').describe('pages: include the English machine translation of each page (up to max_chars). Without it, only how many pages have one.'),
        translation_from_scan: z.number().int().min(1).default(1).describe('With translation=pages: the position of the first scan to return (1 = the first scan of the document), for paging.'),
      },
      annotations: { ...READ_ONLY, title: 'Get document' },
    },
    safe(async (args: Args) => {
      const parsed = parseId(args.document_id);
      if (!parsed || parsed.kind !== 'document') throw new Error(`Not a document id: ${args.document_id} (expected e.g. NL-HaNA_1.04.02_1968_0347-0350)`);

      // The key of a document in the index is its bare name.
      const data = await esSearch<Record<string, any>>('documents', { size: 1, _source: { excludes: ['translation'] }, query: { ids: { values: [parsed.id] } } });
      const hit = data.hits.hits[0];
      if (!hit) throw new Error(`Document ${parsed.id} is not in the documents index (it may have been re-segmented; try search_documents with inventory:${parsed.id.split('_')[2]}).`);
      const s = hit._source;

      const segments = parseAnnotated(String(s.annotatedText ?? ''));
      const format = args.text_format ?? 'plain';
      const full = format === 'none' ? '' : format === 'inline' ? renderSegments(segments, 'inline') : plainText(segments);
      const offset = args.offset ?? 0;
      const maxChars = args.max_chars ?? 12_000;
      const text = full.slice(offset, offset + maxChars);

      const entities = summariseEntities(segments, TAGGED_PER_KIND);
      const typeIds = (Array.isArray(s.type) ? s.type : s.type ? [s.type] : []).map((uri: unknown) => parseId(String(uri))?.id ?? localId(String(uri)));
      const languages = (Array.isArray(s.language) ? s.language : s.language ? [s.language] : []).map(String);
      const ids = (items: Counted[]) => items.map((item) => item.id);
      const none = () => new Map<string, string | null>();
      const [placeLabels, personLabels, shipLabels, organisationLabels, polityLabels, conceptNames] = await Promise.all([
        preferredPlaceLabels(ids(entities.linked.place)),
        labelsFor('persons', ids(entities.linked.person)).catch(none),
        labelsFor('ships', ids(entities.linked.ship)).catch(none),
        labelsFor('organisations', ids(entities.linked.group)).catch(none),
        labelsFor('polities', ids(entities.linked.polity)).catch(none),
        conceptLabels([...ids(entities.concepts), ...typeIds]),
      ]);
      const labelled = (items: Counted[], labels: Map<string, string | null>) => items.map((item) => ({ ...item, label: labels.get(item.id) ?? null }));

      const scanIds = documentScanIds(parsed.id);
      const translations = await documentTranslations(parsed.id).then((pages) => pages, (error: unknown) => String(error instanceof Error ? error.message : error));
      const located = args.locate_quote ? await locate(parsed.id, scanIds, args.locate_quote, plainText(segments)) : undefined;

      return json({
        document_id: parsed.id,
        uri: parsed.uri,
        title: s.title,
        date: dateOf(s),
        settlement: settlementParts(s.settlement).join(', ') || null,
        ...(typeIds.length ? { document_types: typeIds.map((id: string) => ({ id, label: conceptNames.get(id) ?? id, object_card_url: recordPage('thesaurus', id) })) } : {}),
        ...(languages.length ? { languages: languages.map((code: string) => ({ code, name: languageName(code) })) } : {}),
        inventory: s.inventoryNumber,
        archive_path: s.archiveDescription,
        viewer_url: viewerUrlForDocument(parsed.id),
        ...(located ? { located_quote: located } : {}),
        text:
          format === 'none'
            ? undefined
            : {
                format,
                offset,
                returned_chars: text.length,
                total_chars: full.length,
                has_more: offset + text.length < full.length,
                content: text,
              },
        translation: translationPart(translations, scanIds, args.translation ?? 'none', args.translation_from_scan ?? 1, maxChars),
        // What is the same for every page of a long text is given with the first one.
        ...(offset > 0 || (args.translation_from_scan ?? 1) > 1
          ? { not_repeated: 'tagged_entities and scans are given with the first page (offset 0, translation_from_scan 1): they are the same for every page of the document.' }
          : {
        tagged_entities: {
          totals: {
            places: entities.totals.place, persons: entities.totals.person, ships: entities.totals.ship, organisations: entities.totals.group, polities: entities.totals.polity,
            concepts: entities.totals.concepts, person_names_without_a_record: entities.totals.unlinkedPersonNames,
            note: `The number of different records, concepts and names in the whole text; each list below has the ${TAGGED_PER_KIND} most mentioned.`,
          },
          places: labelled(entities.linked.place, placeLabels),
          persons: labelled(entities.linked.person, personLabels),
          ships: labelled(entities.linked.ship, shipLabels),
          organisations: labelled(entities.linked.group, organisationLabels),
          polities: labelled(entities.linked.polity, polityLabels),
          concepts: labelled(entities.concepts, conceptNames),
          person_names_without_a_record: entities.unlinkedPersonNames,
          mentions_per_class: entities.classes,
          mentions_per_event_class: entities.events,
          note: `places, persons, ships, organisations, polities and concepts = what the words of the text are linked to (ids for get_record and for search_documents), with the spellings linked and the number of mentions; a mention is a run of tagged words (the index tags every word of a name by itself; words on one line with the same tags are one mention, over a line break only when they are linked to the same record). Classes: globalise_about topic data_model. ${RECORD_PAGES}`,
        },
        scans: {
          count: scanIds.length,
          items: scanIds.slice(0, 50).map((id) => ({ scan_id: id, viewer_url: viewerUrlForScan(id) })),
          ...(scanIds.length > 50 ? { note: `${scanIds.length - 50} more scans follow the same numbering.` } : {}),
        },
            }),
        provenance: provenance([`${config.searchBase}/${config.documentsIndex}/_search`, uriFor('document', parsed.id)], [CAVEATS.translation, CAVEATS.htr, CAVEATS.annotations, CAVEATS.documents, CAVEATS.verify], [hit._index]),
      });
    }),
  );
}

/** How much of the document is translated and, when asked, the translations of its pages up to a budget of characters. */
function translationPart(translations: PageTranslation[] | string, scanIds: string[], mode: 'none' | 'pages', fromScan: number, maxChars: number) {
  if (typeof translations === 'string') return { available: null, note: `The record of the document could not be read, so it is unknown whether it has a translation (${translations}).` };
  if (!translations.length) return { available: false, note: 'No page of this document has an English translation in its record.' };
  const base = {
    available: true,
    pages_translated: translations.length,
    scans_in_document: scanIds.length,
    made_by: [...new Set(translations.map((t) => t.made_by).filter(Boolean))],
    viewer_url: translations[0].viewer_url,
    note: TRANSLATION_NOTE,
  };
  if (mode === 'none') return { ...base, how_to_read: 'Ask again with translation="pages" for the text, or get_scan for one page; viewer_url opens the scan with the translation next to it.' };
  const position = (scanId: string) => scanIds.indexOf(scanId) + 1;
  const wanted = translations.filter((t) => position(t.scan_id) >= fromScan);
  const pages: Array<Record<string, unknown>> = [];
  let used = 0;
  for (const page of wanted) {
    if (pages.length && used + page.text.length > maxChars) break;
    pages.push({ scan_id: page.scan_id, position_in_document: position(page.scan_id) || null, text: page.text, viewer_url: page.viewer_url });
    used += page.text.length;
  }
  const next = wanted[pages.length];
  return { ...base, pages, ...(next ? { has_more: true, next_translation_from_scan: position(next.scan_id) } : { has_more: false }) };
}

/**
 * Finds a passage: first in the text of the document (where it is, which gives the scan it is most
 * likely on, and an exact snippet for the viewer), then on the scans themselves, word by word,
 * starting at that scan and moving outwards. The portal places a passage on its scan with an offset
 * database that this server does not have; the viewer link lets the portal do that itself.
 */
async function locate(documentId: string, scanIds: string[], quote: string, text: string) {
  const inText = locateInText(text, quote);
  const estimate = inText && text.length ? Math.min(scanIds.length - 1, Math.floor((inText.start / text.length) * scanIds.length)) : 0;
  const order = scanIds.map((id, i) => ({ id, i })).sort((a, b) => Math.abs(a.i - estimate) - Math.abs(b.i - estimate) || a.i - b.i);
  const candidates = order.slice(0, MAX_LOCATE_SCANS).map((c) => c.id);
  const matches: Array<{ scan_id: string; matched_words: number; quote_words: number; matched_text: string; viewer_url: string | null }> = [];
  // Small batches keep upstream load modest while still being reasonably quick.
  for (let i = 0; i < candidates.length; i += 6) {
    const batch = candidates.slice(i, i + 6);
    const pages = await Promise.all(batch.map((id) => scanTranscription(id).then((t) => ({ id, t })).catch(() => null)));
    for (const page of pages) {
      if (!page) continue;
      const found = locateQuote(page.t.words, quote);
      if (found) matches.push({ scan_id: page.id, matched_words: found.matchedWords, quote_words: found.quoteWords, matched_text: found.matchedText, viewer_url: viewerUrlForScan(page.id) });
    }
    if (matches.some((m) => m.matched_words === m.quote_words)) break;
  }
  matches.sort((a, b) => b.matched_words - a.matched_words || scanIds.indexOf(a.scan_id) - scanIds.indexOf(b.scan_id));

  let inDocument: Record<string, unknown> = { found: false, note: 'Not found in the text of the document as the index has it (it may be worded or transcribed differently).' };
  if (inText) {
    const matched = text.slice(inText.start, inText.end);
    // The viewer highlights every hit of q in the document and opens the one inside the snippet.
    const word = [...matched.matchAll(/\p{L}+/gu)].map((m) => m[0]).sort((a, b) => b.length - a.length)[0];
    const snippet = uniqueSnippet(text, inText.start, inText.end);
    inDocument = {
      found: true,
      matched_words: inText.matchedWords,
      quote_words: inText.quoteWords,
      ...(inText.matchedWords < inText.quoteWords ? { partly: `${inText.matchedWords} of the ${inText.quoteWords} words of the quote are in this passage: read text to see whether it is the passage that is meant.` } : {}),
      text: matched,
      character_offset: inText.start,
      ...(word ? { viewer_url: viewerUrlForDocument(documentId, { q: `"${word}"`, snippet }) } : {}),
      note: 'viewer_url opens the document in the Globalise viewer on the scan of this passage, with the passage marked (the portal places it on its scan); give it to the user.',
    };
  }
  return {
    quote,
    in_document_text: inDocument,
    searched_scans: candidates.length,
    search_order: inText ? `outwards from scan ${estimate + 1} of ${scanIds.length}, where the passage is by its place in the text` : 'from the first scan',
    ...(scanIds.length > MAX_LOCATE_SCANS ? { note: `Only ${MAX_LOCATE_SCANS} of ${scanIds.length} scans were searched.` } : {}),
    matches: matches.slice(0, 5),
  };
}

/**
 * The text around a passage, widened by whole words until it occurs once in the document and is at
 * least 40 characters: the viewer finds a snippet with indexOf, so a short or repeated one would
 * open another place.
 */
function uniqueSnippet(text: string, start: number, end: number, maxLength = 300): string {
  let from = start;
  let to = end;
  const unique = () => text.indexOf(text.slice(from, to)) === text.lastIndexOf(text.slice(from, to));
  while ((to - from < 40 || !unique()) && to - from < maxLength && (from > 0 || to < text.length)) {
    const before = text.slice(0, from).search(/\S+\s*$/);
    const after = /^\s*\S+/.exec(text.slice(to));
    if (from > 0) from = before < 0 ? 0 : before;
    if (after) to += after[0].length;
  }
  return text.slice(from, to).trim();
}

/** Preferred labels of places, from the place graph (or the index when the graph is not available). */
async function preferredPlaceLabels(ids: string[]): Promise<Map<string, string | null>> {
  const graph = await placeGraph().catch(() => null);
  if (!graph) return labelsFor('places', ids);
  return new Map(ids.map((id) => [id, graph.nodes.get(id)?.label ?? null]));
}
