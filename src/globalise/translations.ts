// English translations of the pages of a document. The record of a document on id.globalise.nl
// has, for each page (part[]), the transcription it carries and, in carries.referred_to_by, a
// text classified as a translation (aat:300027389) with the model that made it and when. The
// viewer shows it next to the scan (?view=translation); see findTranslation of @globalise/metadata
// in globalise-research-portal-experimental. The translations are machine translations of the
// machine transcription, so they add their own errors to those of the HTR. They are not in the
// search index yet: they cannot be searched, only read.

import { fetchJson } from '../util/http.ts';
import { uriFor, viewerUrlForTranslation } from './ids.ts';

const TRANSLATION = 'http://vocab.getty.edu/aat/300027389';

type Obj = Record<string, any>;
const list = (value: unknown): Obj[] => (Array.isArray(value) ? value : value ? [value as Obj] : []);
const classifiedAs = (node: Obj, type: string) => list(node.classified_as).some((c) => c?.id === type);

export interface PageTranslation {
  scan_id: string;
  language: string;
  text: string;
  /** The software (a language model) that made it, and when. */
  made_by: string | null;
  made_on: string | null;
  viewer_url: string | null;
}

export const TRANSLATION_NOTE =
  'Machine translations into English, made by a language model (made_by) from the machine transcription of the page, not by a person and not checked. They inherit every transcription error and add their own (misread names, numbers, terms, omissions, and wording that sounds more certain than the original). Use them to read along, never as the source: quote and cite the Dutch transcription, and check it against the scan. The translations cannot be searched yet.';

/** The page that a part of a document record shows, as a scan id. */
function scanOf(part: Obj): string | null {
  for (const image of list(part.shows).flatMap((shown) => list(shown.digitally_shown_by))) {
    const fromId = /canvas:([^/#?]+)$/.exec(String(image.id ?? ''))?.[1];
    if (fromId) return fromId;
    if (typeof image._label === 'string' && /^NL-HaNA_[\d.]+_\w+_\w+$/.test(image._label)) return image._label;
  }
  return null;
}

/** The translation of each page of a document that has one, in the order of the document. */
export async function documentTranslations(documentId: string): Promise<PageTranslation[]> {
  const record = await fetchJson<Obj>(uriFor('document', documentId));
  return list(record.part).flatMap((part) => {
    const scanId = scanOf(part);
    const text = list(part.carries)
      .flatMap((carried) => list(carried.referred_to_by))
      .find((node) => classifiedAs(node, TRANSLATION) && typeof node.content === 'string');
    if (!scanId || !text) return [];
    const assignment = list(text.assigned_by)[0];
    return [
      {
        scan_id: scanId,
        language: list(text.language)[0]?._label ?? 'English',
        text: String(text.content),
        made_by: list(assignment?.carried_out_by)[0]?._label ?? null,
        made_on: assignment?.timespan?.begin_of_the_begin ?? null,
        viewer_url: viewerUrlForTranslation(scanId),
      },
    ];
  });
}

/** The translation of one page, from the record of the document it is in. */
export async function pageTranslation(documentId: string, scanId: string): Promise<PageTranslation | null> {
  return (await documentTranslations(documentId)).find((page) => page.scan_id === scanId) ?? null;
}
