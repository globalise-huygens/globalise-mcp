import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { scanViewerToolMeta } from '../apps/scanViewer.ts';
import { pageTranslation, TRANSLATION_NOTE } from '../globalise/translations.ts';
import { config } from '../config.ts';
import { documentScanIds, iiifImageUrl, parseId, scanRef, viewerUrlForScan } from '../globalise/ids.ts';
import { containingDocument, type ContainingDocument } from '../globalise/inventory.ts';
import { fetchImageBase64, locateQuote, scanAnnotations, scanImage, scanTranscription } from '../globalise/scan.ts';
import { namedRecords, RECORD_PAGES } from '../globalise/referenceContext.ts';
import { CAVEATS, provenance, READ_ONLY, safe } from './common.ts';

type Args = {
  scan_id: string;
  text?: 'normalized' | 'diplomatic' | 'both' | 'none';
  annotations?: boolean;
  quote?: string;
  image?: 'none' | 'page' | 'quote';
  image_width?: number;
  translation?: boolean;
};

export function registerGetScan(server: McpServer) {
  server.registerTool(
    'get_scan',
    {
      title: 'Look at a scan (page) and verify a passage',
      description:
        'Returns one scanned page: its transcription (normalized = reading text; diplomatic = line-by-line HTR output), the entity/event annotations on it (each with a viewer link that opens the scan with that mention highlighted), the English machine translation of the page (when there is one), the document it belongs to, the IIIF image URL and a link to open it in the Globalise viewer (scan with transcription, annotations and translation; always offer this link to the user as the best place to read the page). Set quote to locate a passage on the page; set image to "quote" to receive a crop of that passage, or "page" to receive the whole page, so you can check the transcription against the handwriting yourself.',
      inputSchema: {
        scan_id: z.string().describe('Scan id, e.g. NL-HaNA_1.04.02_1968_0347 (or a canvas URI). Get these from get_document or search results.'),
        text: z.enum(['normalized', 'diplomatic', 'both', 'none']).default('normalized'),
        annotations: z.boolean().default(true).describe('Include the entity and event annotations on this page.'),
        quote: z.string().max(500).optional().describe('A passage to locate on the page (word-level, tolerant of HTR errors).'),
        image: z.enum(['none', 'page', 'quote']).default('none').describe('Return the image: the whole page, or a crop around the quote (requires quote).'),
        image_width: z.number().int().min(300).max(2000).default(1200).describe('Width in pixels of the returned image.'),
        translation: z.boolean().default(true).describe('Include the English machine translation of the page, when there is one.'),
      },
      annotations: { ...READ_ONLY, title: 'Get scan' },
      // Clients that support MCP Apps show the Globalise viewer for this scan in the chat.
      _meta: scanViewerToolMeta,
    },
    safe(async (args: Args): Promise<CallToolResult> => {
      const parsed = parseId(args.scan_id);
      const ref = parsed?.kind === 'scan' ? scanRef(parsed.id) : null;
      if (!ref) throw new Error(`Not a scan id: ${args.scan_id} (expected e.g. NL-HaNA_1.04.02_1968_0347). For a document id, use get_document to list its scans.`);

      const [image, transcription, { annotations, notRead }, document] = await Promise.all([
        scanImage(ref),
        scanTranscription(ref.scanId),
        args.annotations === false ? Promise.resolve({ annotations: [], notRead: [] }) : scanAnnotations(ref.scanId),
        // The document is looked up in the table of contents of the manifest: without it the page itself is still returned.
        containingDocument(ref.scanId, ref.inventory).catch((error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) })),
      ]).then(([image, transcription, annotated, found]) => [image, transcription, annotated, found] as const);
      const documentFailed = document && 'failed' in document ? document.failed : null;
      const inDocument = document && !('failed' in document) ? document : null;

      const located = args.quote ? locateQuote(transcription.words, args.quote) : null;
      // The annotations whose place in the page's HTR text overlaps the located words.
      const inQuote = located?.htr ? annotations.filter((a) => a.id && a.htr && a.htr.start < located.htr!.end && located.htr!.start < a.htr.end) : [];
      const textMode = args.text ?? 'normalized';
      const width = args.image_width ?? 1200;
      // The image server does not enlarge: a crop is as wide as its region at most.
      const regionWidth = located ? Number(located.region.split(',')[2]) : 0;
      const cropUrl = located && image ? iiifImageUrl(image.service, { region: located.region, width: Math.max(1, Math.min(width, 1600, regionWidth || width)) }) : null;

      const translation = args.translation === false || !inDocument ? null : await pageTranslation(inDocument.document_id, ref.scanId).then((t) => t ?? 'none' as const, (error: unknown) => ({ error: String(error instanceof Error ? error.message : error) }));
      const scansInDocument = inDocument ? documentScanIds(inDocument.document_id) : [];
      const position = scansInDocument.indexOf(ref.scanId);

      // What the annotations are linked to, by name: the reference data behind the addresses.
      const linked = await namedRecords(annotations.slice(0, 150).flatMap((a) => a.links)).catch(() => new Map<string, string>());

      const result = {
        scan_id: ref.scanId,
        uri: ref.canvasUri,
        inventory: ref.inventory,
        document: inDocument,
        ...(documentFailed ? { document_note: `The document of this scan could not be looked up in the table of contents of its inventory (${documentFailed}), so its translation and the scans before and after it are not given.` } : !inDocument ? { document_note: 'No document of the table of contents of its inventory has this scan.' } : documentNote(inDocument)),
        navigation: {
          position_in_document: position >= 0 ? position + 1 : null,
          scans_in_document: scansInDocument.length || null,
          previous_scan: position > 0 ? scansInDocument[position - 1] : null,
          next_scan: position >= 0 && position < scansInDocument.length - 1 ? scansInDocument[position + 1] : null,
        },
        viewer_url: viewerUrlForScan(ref.scanId),
        viewer_note:
          'Give the user viewer_url and recommend it: the Globalise viewer shows this scan with its transcription, annotations and translation, and lets them read on through the document. Prefer it over the image or the in-chat viewer, which only show the page and the raw transcription.',
        image: image ? { width: image.width, height: image.height, iiif_service: image.service, full: image.full, preview: image.preview, ...(cropUrl ? { quote_crop: cropUrl } : {}) } : null,
        ...(args.quote
          ? {
              quote_location: located
                ? {
                    found: true,
                    matched_words: located.matchedWords,
                    quote_words: located.quoteWords,
                    ...(located.matchedWords < located.quoteWords ? { partly: `${located.matchedWords} of the ${located.quoteWords} words of the quote are in this passage: read transcribed_as to see whether it is the passage that is meant.` } : {}),
                    transcribed_as: located.matchedText,
                    iiif_region: located.region,
                    ...(inQuote.length
                      ? { annotations_in_passage: inQuote.slice(0, 10).map((a) => ({ text: a.quote, type: a.type, viewer_url: viewerUrlForScan(ref.scanId, a.id) })), note: 'Each viewer_url opens the scan with that mention in the passage highlighted.' }
                      : {}),
                  }
                : { found: false, note: 'Passage not found on this page, in the Dutch transcription (a quote from the translation is not looked for); it may be on a neighbouring scan (try get_document with locate_quote), or be transcribed differently (compare with text_normalized).' },
            }
          : {}),
        ...(textMode === 'normalized' || textMode === 'both' ? { text_normalized: transcription.normalized } : {}),
        ...(translation === null
          ? args.translation === false ? {} : { translation: { available: null, note: 'The translation of a page is in the record of its document, and the document of this scan is not known here.' } }
          : {
              translation:
                translation === 'none'
                  ? { available: false, note: 'This page has no English translation in the record of its document.' }
                  : 'error' in translation
                    ? { available: null, note: `The record of the document could not be read, so it is unknown whether this page has a translation (${translation.error}).` }
                    : { available: true, language: translation.language, text: translation.text, made_by: translation.made_by, made_on: translation.made_on, viewer_url: translation.viewer_url, note: TRANSLATION_NOTE },
            }),
        ...(textMode === 'diplomatic' || textMode === 'both' ? { text_diplomatic: transcription.diplomatic } : {}),
        ...(args.annotations === false
          ? {}
          : {
              annotations: annotations.slice(0, 150).map((a) => ({
                kind: a.kind,
                type: a.type,
                text: a.quote ?? a.label,
                classification: a.classification,
                ...(a.links.length ? { linked_to: a.links.map((uri) => linked.get(uri) ?? uri) } : {}),
                ...(a.id ? { viewer_url: viewerUrlForScan(ref.scanId, a.id) } : {}),
              })),
              annotations_note: `viewer_url of an annotation opens this scan in the Globalise viewer with that mention highlighted: the most precise link to a passage on a scan. linked_to = the records and concepts that the annotation is linked to, by label and key. ${RECORD_PAGES}`,
              ...(notRead.length ? { annotations_not_read: `Could not be read, so they are missing above (not: there are none): ${notRead.join('; ')}.` } : {}),
              ...(annotations.length > 150 ? { annotations_truncated: `The first 150 of ${annotations.length} annotations are given.` } : {}),
            }),
        provenance: provenance(
          [ref.manifestUri, ...(inDocument ? [inDocument.uri] : []), `${config.dataBase}/annotations:transcriptions:${ref.scanId}`, `${config.dataBase}/annotations:entities:${ref.scanId}`, `${config.dataBase}/annotations:events:${ref.scanId}`],
          [CAVEATS.htr, CAVEATS.annotations, 'The image is the authoritative source; the transcription is a machine reading of it, and the translation a machine translation of that reading.'],
        ),
      };

      const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(result, null, 1) }];

      const wantImage = args.image ?? 'none';
      if (wantImage !== 'none' && image) {
        const url = wantImage === 'quote' ? cropUrl : iiifImageUrl(image.service, { width: image.width ? Math.min(width, image.width) : width });
        if (url) {
          // Without the image the page and its text are still the answer.
          const fetched = await fetchImageBase64(url).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
          if (typeof fetched === 'string') content.push({ type: 'text', text: `The image could not be fetched (${fetched}); the answer above stands. Its address: ${url}` });
          else {
            content.push({ type: 'image', data: fetched.data, mimeType: fetched.mimeType });
            content.push({ type: 'text', text: `Image above: ${wantImage === 'quote' ? 'crop around the quoted passage' : 'full page'} of ${ref.scanId} (${url}).` });
          }
        } else {
          content.push({ type: 'text', text: 'No crop available: the quote was not located on this page.' });
        }
      }
      return { content };
    }),
  );
}

/** What the answer says about a document that has no date of its own, or shares the scan with another. */
function documentNote(document: ContainingDocument): { document_note?: string } {
  const notes = [
    document.table_of_contents_entries
      ? 'The document holds more than one item of the table of contents (table_of_contents_entries, each with its title and date): title and date are those of the record of the document, and search results can give another of these items as its title.'
      : '',
    document.date_is_of_the_inventory ? 'The record of the document has no date: date is that of its inventory, as the search index gives an undated document.' : '',
    document.also_in_documents?.length
      ? `This scan is also in ${document.also_in_documents.join(', ')} (one document can end on the scan where the next begins); translation and navigation are those of ${document.document_id}. get_document gives the other.`
      : '',
  ].filter(Boolean);
  return notes.length ? { document_note: notes.join(' ') } : {};
}
