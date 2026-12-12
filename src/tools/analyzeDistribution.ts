import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config } from '../config.ts';
import { overlapsYears } from '../globalise/compile.ts';
import { esSearch } from '../globalise/es.ts';
import { conceptLabels } from '../globalise/concepts.ts';
import { countParts, DATE_BEGIN, languageName } from '../globalise/documentFields.ts';
import { hasRegion, placeCountsInResult, placeGraph, regionOf, type PlaceNode } from '../globalise/places.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';
import { buildFromArgs, documentFilterShape, type DocumentFilterArgs } from './documentFilters.ts';

const DIMENSIONS = ['decade', 'year', 'settlement', 'language', 'place', 'document_type', 'archive_series'] as const;
type Dimension = (typeof DIMENSIONS)[number];

type Args = DocumentFilterArgs & { dimensions?: Dimension[]; top?: number; archive_depth?: number };

function aggsFor(dimensions: Dimension[], top: number, archiveDepth: number): Record<string, unknown> {
  const aggs: Record<string, unknown> = {};
  for (const dim of dimensions) {
    if (dim === 'decade' || dim === 'year') aggs.years = { date_histogram: { field: DATE_BEGIN, calendar_interval: 'year', min_doc_count: 1 } };
    // All values: a document from several settlements has them joined ("Batavia,Surat"), counted per part below.
    if (dim === 'settlement') aggs.settlement = { terms: { field: 'settlement', size: 2000, missing: '' } };
    if (dim === 'language') aggs.language = { terms: { field: 'language', size: 200, missing: '' } };
    if (dim === 'document_type') aggs.document_type = { terms: { field: 'documentTypeIdPaths.tree', size: top } };
    if (dim === 'archive_series') {
      aggs.archive_series = {
        terms: { field: 'eadIdPaths.tree', size: top, include: `([^|]+\\|){${archiveDepth - 1}}[^|]+` },
        aggs: { sample: { top_hits: { size: 1, _source: ['archiveDescription', 'eadIdPaths'] } } },
      };
    }
  }
  return aggs;
}

interface Bucket {
  key: string;
  label: string;
  count: number;
  corpus_count: number;
  per_1000_corpus_documents: number;
}

const rate = (count: number, corpus: number) => (corpus ? Math.round((count / corpus) * 10_000) / 10 : 0);

export function registerAnalyzeDistribution(server: McpServer) {
  server.registerTool(
    'analyze_distribution',
    {
      title: 'Analyse how results are distributed',
      description:
        'Shows how the documents matching a search (same filters as search_documents) are spread over decades/years, places of writing, languages, places mentioned (dimension "place": linked place tags; within the region when one is given, otherwise all linked places), document types and archive series, next to the same breakdown for the whole corpus. per_1000_corpus_documents corrects for the very uneven coverage of the archive: use it, not raw counts, to compare periods or places.',
      inputSchema: {
        ...documentFilterShape,
        dimensions: z.array(z.enum(DIMENSIONS)).min(1).max(7).default(['decade', 'settlement']),
        top: z.number().int().min(3).max(50).default(15).describe('Buckets per dimension (time dimensions are always complete).'),
        archive_depth: z.number().int().min(2).max(7).default(4).describe('Level in the archive hierarchy for archive_series: 3 = the series (Overgekomen brieven en papieren), 4 = the series per chamber (default), 5 = a range of inventory numbers, 6 = the inventory, 7 = a part of an inventory (few have parts).'),
      },
      annotations: { ...READ_ONLY, title: 'Analyse distribution' },
    },
    safe(async (args: Args) => {
      const dimensions: Dimension[] = [...new Set<Dimension>(args.dimensions ?? ['decade', 'settlement'])];
      const top = args.top ?? 15;
      const built = await buildFromArgs(args);
      const aggs = aggsFor(dimensions, top, args.archive_depth ?? 4);

      // The corpus to compare with: the same aggregations without the search, in the years of the
      // search. Without those years a decade at the edge of a year filter would be compared with all
      // of its documents, and a settlement with those of every period.
      const baseline = built.years ? overlapsYears(built.years.from, built.years.to)! : { match_all: {} };
      const [result, corpus] = await Promise.all([
        esSearch('documents', { size: 0, track_total_hits: true, query: built.query, aggs }),
        esSearch('documents', { size: 0, track_total_hits: true, query: baseline, aggs: { ...aggs, ...termsForAllKeys(aggs) } }),
      ]);
      const r = result.aggregations ?? {};
      const c = corpus.aggregations ?? {};

      const corpusCount = (agg: string, key: string) => (c[agg]?.buckets ?? []).find((b: any) => String(b.key_as_string ?? b.key) === key)?.doc_count ?? 0;
      const out: Record<string, unknown> = {};

      if (dimensions.includes('year') || dimensions.includes('decade')) {
        const years = new Map<number, number>();
        const corpusYears = new Map<number, number>();
        for (const b of r.years?.buckets ?? []) years.set(new Date(b.key).getUTCFullYear(), b.doc_count);
        for (const b of c.years?.buckets ?? []) corpusYears.set(new Date(b.key).getUTCFullYear(), b.doc_count);
        const series = (bucketOf: (y: number) => number, label: (k: number) => string) => {
          const grouped = new Map<number, { count: number; corpus: number }>();
          for (const [year, corpusN] of corpusYears) {
            const k = bucketOf(year);
            const entry = grouped.get(k) ?? { count: 0, corpus: 0 };
            entry.corpus += corpusN;
            entry.count += years.get(year) ?? 0;
            grouped.set(k, entry);
          }
          return [...grouped.entries()]
            .sort((a, b) => a[0] - b[0])
            .filter(([, v]) => v.count > 0 || v.corpus > 0)
            .map(([k, v]) => ({ key: String(k), label: label(k), count: v.count, corpus_count: v.corpus, per_1000_corpus_documents: rate(v.count, v.corpus) }));
        };
        if (dimensions.includes('decade')) out.decade = series((y) => Math.floor(y / 10) * 10, (k) => `${k}s`).filter((b) => b.count > 0 || b.corpus_count > 50);
        if (dimensions.includes('year')) out.year = series((y) => y, String).filter((b) => b.count > 0);
      }

      if (dimensions.includes('place')) out.place = await placeDistribution(built.query, baseline, args, top);

      if (dimensions.includes('settlement')) {
        const parts = (buckets: any[]) => {
          const counted = (buckets ?? []).map((b: any) => ({ value: String(b.key), count: Number(b.doc_count) }));
          const none = counted.filter((c) => !c.value.trim()).reduce((sum, c) => sum + c.count, 0);
          return [...countParts(counted), ...(none ? [{ value: '', count: none }] : [])];
        };
        const corpusParts = new Map(parts(c.settlement_all?.buckets ?? c.settlement?.buckets).map((p) => [p.value, p.count]));
        out.settlement = parts(r.settlement?.buckets)
          .sort((a, b) => b.count - a.count)
          .slice(0, top)
          .map((p) => {
            const corpusN = corpusParts.get(p.value) ?? 0;
            return { key: p.value, label: p.value || '(no settlement recorded)', count: p.count, corpus_count: corpusN, per_1000_corpus_documents: rate(p.count, corpusN) } satisfies Bucket;
          });
      }

      if (dimensions.includes('language')) {
        out.language = (r.language?.buckets ?? []).slice(0, top).map((b: any) => {
          const corpusN = corpusCount('language_all', b.key) || corpusCount('language', b.key);
          return { key: b.key, label: b.key ? languageName(String(b.key)) : '(no language recorded)', count: b.doc_count, corpus_count: corpusN, per_1000_corpus_documents: rate(b.doc_count, corpusN) } satisfies Bucket;
        });
      }

      if (dimensions.includes('document_type')) {
        const dim = 'document_type';
        const buckets = r[dim]?.buckets ?? [];
        const ids = buckets.flatMap((b: any) => String(b.key).split('|'));
        const labels = await conceptLabels(ids);
        out[dim] = buckets.map((b: any) => {
          const corpusN = corpusCount(`${dim}_all`, b.key) || corpusCount(dim, b.key);
          return {
            key: String(b.key).split('|').at(-1) ?? String(b.key),
            label: String(b.key).split('|').map((id) => labels.get(id) ?? id).join(' > '),
            count: b.doc_count,
            corpus_count: corpusN,
            per_1000_corpus_documents: rate(b.doc_count, corpusN),
          } satisfies Bucket;
        });
      }

      if (dimensions.includes('archive_series')) {
        out.archive_series = (r.archive_series?.buckets ?? []).map((b: any) => {
          const depth = String(b.key).split('|').length;
          const sample = b.sample?.hits?.hits?.[0]?._source;
          const label = String(sample?.archiveDescription ?? '').split(' • ').slice(1)[depth - 1] ?? 'archive section';
          const corpusN = corpusCount('archive_series_all', b.key) || corpusCount('archive_series', b.key);
          return { key: b.key, label, count: b.doc_count, corpus_count: corpusN, per_1000_corpus_documents: rate(b.doc_count, corpusN) } satisfies Bucket;
        });
      }

      const notes: string[] = [];
      if (dimensions.includes('settlement')) notes.push('settlement: a document sent from more than one settlement counts for each of them.');
      if (dimensions.includes('language')) notes.push('language: a document can have more than one language and then counts for each.');

      const matched = result.hits.total.value;
      const corpusTotal = corpus.hits.total.value;
      return json({
        matching_documents: matched,
        corpus_documents: corpusTotal,
        ...(built.years ? { corpus_is: `the documents of ${built.years.from === built.years.to ? built.years.from : `${built.years.from}–${built.years.to}`}: the years of this search` } : {}),
        share_of_corpus: `${rate(matched, corpusTotal)} per 1000`,
        search_on_globalise_nl: built.portal,
        query_interpretation: built.resolutions,
        ...(built.recordMatching ? { record_matching: built.recordMatching } : {}),
        ...(built.spellingVariants ? { spelling_variants: built.spellingVariants } : {}),
        ...(built.referenceData ? { reference_data: built.referenceData } : {}),
        ...(built.placeExplanation ? { place_search_explanation: built.placeExplanation } : {}),
        distributions: out,
        ...(notes.length ? { notes } : {}),
        how_to_read:
          `count = matching documents in the bucket; corpus_count = all documents of the corpus in that bucket (for place: all documents mentioning that place)${built.years ? ', within the years of this search' : ''}; per_1000_corpus_documents normalises for coverage. Small corpus_counts make rates unstable. Documents are counted by their start date. A year: inside brackets or under OR in the query is not taken for the years of the search: use year_from and year_to.`,
        provenance: provenance([`${config.searchBase}/${config.documentsIndex}/_search`], [...built.caveats, CAVEATS.coverage], [await indexVersion('documents')]),
      });
    }),
  );
}

/**
 * For terms dimensions, the corpus baseline must include the result's buckets even when they are
 * not among the corpus' top N. A large `size` on a copy of each terms agg covers that.
 */
function termsForAllKeys(aggs: Record<string, any>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [name, agg] of Object.entries(aggs)) {
    if (!agg.terms) continue;
    extra[`${name}_all`] = { terms: { ...agg.terms, size: 2000 } };
  }
  return extra;
}

/**
 * Places mentioned in the result set: one filters aggregation per 1000 candidate places. The
 * candidates are the linked places of the region, or every linked place when there is no region.
 * The baseline is the number of documents mentioning the place in the whole corpus.
 */
async function placeDistribution(query: Record<string, unknown>, baseline: Record<string, unknown>, args: Args, top: number) {
  const graph = await placeGraph();
  const candidates: PlaceNode[] = hasRegion(args.region) ? regionOf(graph, args.region).linked : [...graph.nodes.values()].filter((n) => n.documents > 0);
  const counts = await placeCountsInResult(query, candidates);
  const topEntries = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, top);
  // The documents that mention each of these places in the corpus to compare with: all of it, or its years.
  const inCorpus = 'match_all' in baseline ? null : await placeCountsInResult(baseline, topEntries.map(([id]) => graph.nodes.get(id)!));
  return topEntries
    .map(([id, count]) => {
      const node = graph.nodes.get(id)!;
      return {
        key: id,
        label: node.label,
        ...(node.point ? { lat: node.point.lat, lon: node.point.lon } : {}),
        part_of: node.parents.map((p) => graph.nodes.get(p)?.label ?? p),
        count,
        corpus_count: inCorpus ? (inCorpus.get(id) ?? 0) : node.documents,
        per_1000_corpus_documents: rate(count, inCorpus ? (inCorpus.get(id) ?? 0) : node.documents),
      };
    });
}
