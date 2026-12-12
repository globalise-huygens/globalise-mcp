import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config, type IndexKey } from '../config.ts';
import { DATE_BEGIN } from '../globalise/documentFields.ts';
import { esSearch } from '../globalise/es.ts';
import { viewerUrlForDocument } from '../globalise/ids.ts';
import { labelsFor } from '../globalise/lookup.ts';
import { overlapsYears } from '../globalise/compile.ts';
import { ENTITY_CLASSES, EVENT_CATEGORIES, EVENT_TYPES, type EntityClass } from '../globalise/documentFields.ts';
import { countEstimate, countExact, topEntries, UNTOLD, type CorpusCount } from '../globalise/mentions.ts';
import { indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';
import { buildFromArgs, documentFilterShape, type DocumentFilterArgs } from './documentFilters.ts';

type Args = DocumentFilterArgs & { max_exact_documents?: number; sample_size?: number; top_documents?: number };

const WHAT_COUNTS =
  'A mention is one occurrence in the transcription of what the search asks for: a word, a phrase, a tagged name, a mention linked to a record or concept, an event. The index marks every word that matched, one by one, and has no mark for where a name starts and ends. Marked words next to each other are counted as one mention when they are one thing: words linked to the same record or concept (a name of four words is one, also over a line break), words tagged as the same class on one line (so two names right after each other on a line are one mention, and a list with a name per line is a mention per line), and the different words of a phrase. The same plain word twice is two mentions. For words near each other, ( … )~N, only the words of a match are marked. A region (the parameter) says which documents are meant: its places are not counted, unless the search has nothing else to count. A document is read to its first 10,000 marked passages: a total with capped_documents is a lower bound. Counts come from the search highlighter.';

const TERMS_LISTED = 20;
const SPELLINGS_LISTED = 40;

export function registerCountMentions(server: McpServer) {
  server.registerTool(
    'count_mentions',
    {
      title: 'Count mentions (not documents)',
      description:
        'Counts how often the search terms occur in the transcriptions in total (search_documents and analyze_distribution count documents). Same filters as search_documents; the query or entities must contain something that occurs in the text (words, phrases, names, ids of records or concepts, events). Returns the total, the terms that matched (for a concept with the concepts below it: the mentions per concept), the spellings actually matched (useful with wildcards, and with ids: every spelling linked to a person, place or concept), mentions per decade normalised by corpus size, and the documents with most mentions. Exact up to max_exact_documents matching documents, otherwise estimated from a random sample with a 95% interval. Every word of a name is marked; a run of such words counts as one mention. Words in the English translation (translation:( … )) narrow the documents but are not counted.',
      inputSchema: {
        ...documentFilterShape,
        max_exact_documents: z.number().int().min(10).max(2000).default(500).describe('Count every document when the search matches at most this many; otherwise estimate from a sample.'),
        sample_size: z.number().int().min(50).max(500).default(300).describe('Documents in the random sample for estimates.'),
        top_documents: z.number().int().min(0).max(25).default(10),
      },
      annotations: { ...READ_ONLY, title: 'Count mentions' },
    },
    safe(async (args: Args) => {
      const built = await buildFromArgs(args);
      if (!built.marksText) {
        throw new Error(
          built.searchesTranslation
            ? 'count_mentions counts occurrences in the Dutch transcription, and this search only has words in the translation (translation:( … )). Add the Dutch words, a name, an id or an event to count, or use search_documents for the documents whose translation matches.'
            : 'Nothing in this search occurs in the text (only filters such as year, settlement or document type). Add words, a phrase, a name, an id or an event to count mentions of.',
        );
      }

      const total = await esSearch('documents', { size: 0, track_total_hits: true, query: built.query });
      const documents = total.hits.total.value;
      const maxExact = args.max_exact_documents ?? 500;
      const result: CorpusCount = documents === 0
        ? { mode: 'exact', documents: 0, mentions: 0, documentsCounted: 0, capped: 0, tally: { total: 0, byTerm: new Map(), bySurface: new Map() }, perDocument: [] }
        : documents <= maxExact
          ? await countExact(built.query, documents, built.markQuery)
          : await countEstimate(built.query, documents, Math.min(args.sample_size ?? 300, documents), built.markQuery);

      const counts = result.perDocument.map((d) => d.mentions).sort((a, b) => a - b);
      const exact = result.mode === 'exact';

      return json({
        matching_documents: documents,
        mentions: exact
          ? { mode: 'exact', total: result.mentions }
          : {
              mode: 'estimate',
              estimate: result.mentions,
              interval_95: result.interval,
              sample_documents: result.documentsCounted,
              sample_mentions: result.tally.total,
              note: `Estimated from a random sample of ${result.documentsCounted} of ${documents} documents. ${maxExact < 2000 ? 'Raise max_exact_documents (up to 2000) or narrow' : 'Narrow'} the search for a count in every document.`,
            },
        per_document: counts.length
          ? { mean: round(result.tally.total / counts.length), median: counts[Math.floor(counts.length / 2)], max: counts.at(-1), ...(exact ? {} : { based_on: 'sample' }) }
          : null,
        ...(result.capped ? { capped_documents: `${result.capped} document(s) have more marked passages than are read (10,000 each): the number of mentions is at least what is given.` } : {}),
        by_query_term: await labelled(topEntries(result.tally.byTerm, TERMS_LISTED)),
        spellings_found: topEntries(result.tally.bySurface, SPELLINGS_LISTED).map((e) => ({ spelling: e.key, mentions: e.count })),
        ...(result.tally.byTerm.size > TERMS_LISTED || result.tally.bySurface.size > SPELLINGS_LISTED
          ? {
              lists_cut: [
                ...(result.tally.byTerm.size > TERMS_LISTED ? [`by_query_term has the ${TERMS_LISTED} most frequent of ${result.tally.byTerm.size} terms`] : []),
                ...(result.tally.bySurface.size > SPELLINGS_LISTED ? [`spellings_found has the ${SPELLINGS_LISTED} most frequent of ${result.tally.bySurface.size} spellings`] : []),
              ].join('; '),
            }
          : {}),
        ...(exact && documents ? { by_decade: await byDecade(result, built.years) } : {}),
        top_documents: [...result.perDocument]
          .sort((a, b) => b.mentions - a.mentions)
          .slice(0, args.top_documents ?? 10)
          .map((d) => ({ document_id: d.identifier, title: d.title, date_start: d.dateBegin, settlement: d.settlement ?? null, mentions: d.mentions, viewer_url: viewerUrlForDocument(d.identifier) })),
        ...(exact ? {} : { breakdowns_note: 'by_query_term, spellings_found and top_documents are based on the sample.' }),
        what_counts: WHAT_COUNTS,
        search_on_globalise_nl: built.portal,
        query_interpretation: built.resolutions,
        ...(built.recordMatching ? { record_matching: built.recordMatching } : {}),
        ...(built.spellingVariants ? { spelling_variants: built.spellingVariants } : {}),
        ...(built.referenceData ? { reference_data: built.referenceData } : {}),
        ...(built.placeExplanation ? { place_search_explanation: built.placeExplanation } : {}),
        provenance: provenance(
          [`${config.searchBase}/${config.documentsIndex}/_search`],
          [...built.caveats, 'HTR errors hide some occurrences; long registers and lists can dominate totals, so also look at per-document figures and top_documents.'],
          [await indexVersion('documents')],
        ),
      });
    }),
  );
}

const round = (n: number) => Math.round(n * 10) / 10;

/** The index with the records of each kind of token that links a word to a record or concept. */
const INDEX_OF_TOKEN: Record<string, IndexKey> = { thesaurus: 'concepts', place: 'places', person: 'persons', ship: 'ships', group: 'organisations', polity: 'polities' };

/** The terms that matched, each token of a record or concept (thesaurus:<id>, person:<id>) with its label. */
async function labelled(terms: Array<{ key: string; count: number }>) {
  const parsed = terms.map(({ key }) => /^(thesaurus|place|person|ship|group|polity):(\S+)$/.exec(key));
  const labels = new Map<string, string | null>();
  await Promise.all(
    Object.keys(INDEX_OF_TOKEN).map(async (kind) => {
      const ids = parsed.filter((match) => match?.[1] === kind).map((match) => match![2]);
      if (!ids.length) return;
      for (const [id, label] of await labelsFor(INDEX_OF_TOKEN[kind], ids).catch(() => new Map<string, string | null>())) labels.set(`${kind}:${id}`, label);
    }),
  );
  // A token of a class or an event by what it is; the group of a word that the index gave without its tags.
  const said = (key: string): string | undefined => {
    const [kind, value] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (key === UNTOLD) return 'the index marks these words without their tags (a word with a sign behind it), so it is not known which concept or record of the search each is';
    if (kind === 'nerClass') return `tagged as ${ENTITY_CLASSES[value as EntityClass] ?? value}, and found by its words: not linked to a record or concept of the search`;
    if (kind === 'events') return `the event ${EVENT_TYPES.find((event) => event.type === value)?.label ?? value}`;
    if (kind === 'eventClass') return `an event of the category ${Object.values(EVENT_CATEGORIES).find((category) => `thesaurus:${category.concept}` === value)?.label ?? value}`;
    return undefined;
  };
  return terms.map(({ key, count }) => ({ term: key, ...((labels.get(key) ?? said(key)) ? { label: labels.get(key) ?? said(key) } : {}), mentions: count }));
}

/** Mentions per decade, next to the corpus size of that decade (documents, in the years of the search), to normalise. */
async function byDecade(result: CorpusCount, years: { from: number; to: number } | null) {
  const corpus = await esSearch('documents', {
    size: 0,
    query: years ? overlapsYears(years.from, years.to)! : { match_all: {} },
    aggs: { years: { date_histogram: { field: DATE_BEGIN, calendar_interval: 'year', min_doc_count: 1 } } },
  });
  const corpusByDecade = new Map<number, number>();
  for (const b of corpus.aggregations?.years?.buckets ?? []) {
    const decade = Math.floor(new Date(b.key).getUTCFullYear() / 10) * 10;
    corpusByDecade.set(decade, (corpusByDecade.get(decade) ?? 0) + b.doc_count);
  }
  const mentions = new Map<number, { mentions: number; documents: number }>();
  for (const d of result.perDocument) {
    const year = Number(d.dateBegin?.slice(0, 4));
    if (!Number.isFinite(year)) continue;
    const decade = Math.floor(year / 10) * 10;
    const entry = mentions.get(decade) ?? { mentions: 0, documents: 0 };
    entry.mentions += d.mentions;
    entry.documents += 1;
    mentions.set(decade, entry);
  }
  return [...mentions.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([decade, v]) => {
      const corpusDocs = corpusByDecade.get(decade) ?? 0;
      return {
        decade: `${decade}s`,
        mentions: v.mentions,
        documents: v.documents,
        corpus_documents: corpusDocs,
        mentions_per_1000_corpus_documents: corpusDocs ? round((v.mentions / corpusDocs) * 1000) : null,
      };
    });
}
