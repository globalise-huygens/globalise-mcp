import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config, INDICES } from '../config.ts';
import { conceptLabels, conceptRecord, resolveConceptInput, type ResolvedConcept } from '../globalise/concepts.ts';
import { esSearch, type EsQuery } from '../globalise/es.ts';
import { localId, recordPage, wayLeaves } from '../globalise/ids.ts';
import { placeGraph, placeName, resolvePlace, type PlaceGraph } from '../globalise/places.ts';
import { checkYears, conceptClause, displayName, namePatternClause, periodClause, placeClause, placeOrOverlapsClause, yearSpan } from '../globalise/records.ts';
import { portalSearch } from '../globalise/portalSearch.ts';
import type { Pill } from '../globalise/query.ts';
import { CAVEATS, indexVersion, json, provenance, READ_ONLY, safe } from './common.ts';

const CONCEPT_DIMENSIONS = ['occupation', 'status', 'identity', 'relation'] as const;
const DIMENSIONS = [...CONCEPT_DIMENSIONS, 'place', 'decade'] as const;
type ConceptDimension = (typeof CONCEPT_DIMENSIONS)[number];
type Dimension = (typeof DIMENSIONS)[number];

/** The fields of person-objects with ways to thesaurus concepts. */
const FIELD: Record<ConceptDimension, string> = {
  occupation: 'personOccupation',
  status: 'personStatus',
  identity: 'personIdentity',
  relation: 'personRelation',
};

/**
 * The field of the query language that the persons tab of the portal searches each of them with.
 * It has none for a relation: concept: searches every concept field of a person, the relations too.
 */
const PORTAL_FIELD: Record<ConceptDimension, string> = { occupation: 'profession', status: 'status', identity: 'identity', relation: 'concept' };

/** Decade of the first recorded date of a person (begin, else end). */
const DECADE_SCRIPT = {
  source:
    "if (doc['dateBegin'].size() > 0) { return doc['dateBegin'].value.getYear(); } if (doc['dateEnd'].size() > 0) { return doc['dateEnd'].value.getYear(); } return null;",
};

type Args = {
  group_by?: Dimension;
  under?: string;
  cross_with?: Dimension;
  cross_under?: string;
  occupation?: string[];
  status?: string[];
  identity?: string[];
  place?: string[];
  year_from?: number;
  year_to?: number;
  name?: string;
  top?: number;
  cross_top?: number;
  sample?: number;
};

const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

const PERSONS_CAVEAT =
  'Person records are reference data, not a census: most (status "Contractant") are Company employees from muster-roll data, so counts show who the Company recorded and how it classified them. Dates are those on the record (birth, death, the start and end of a status such as a contract), not a lifespan; many records have only some of them. Places are places of birth, death, residence (often place of origin in Europe, linked to GeoNames) or service.';

export function registerAnalyzePersons(server: McpServer) {
  server.registerTool(
    'analyze_persons',
    {
      title: 'Analyse person records by occupation, status, identity, place or period',
      description:
        'Counts the Globalise person records (person-objects) by thesaurus classification (occupation, status, identity, relation), by place (places of birth, death, residence or service, including places within them) or by decade of the first recorded date. Filter by classifications, places, period and/or name; group by the concepts or places directly below a concept or place (under; default: the top level); optionally cross-tabulate with a second dimension (e.g. occupation by decade). Drill down by passing a group id as under. Use browse_concepts to see the concept hierarchy and explore_places for places. Returns counts, shares, how many persons fall outside the listed groups, and sample persons to check.',
      inputSchema: {
        group_by: z.enum(DIMENSIONS).default('occupation').describe('What to count by.'),
        under: z.string().optional().describe('Concept or place (id or label/name): group by what is directly below it (e.g. "Militaire beroepen", or a region such as "Maluku"). Default: the top level. Not for decade.'),
        cross_with: z.enum(DIMENSIONS).optional().describe('Second dimension to break each group down by (e.g. decade).'),
        cross_under: z.string().optional().describe('Concept or place for the cross_with groups (what is below it). Default: the top level.'),
        occupation: z.array(z.string()).max(10).optional().describe('Only persons with any of these occupations (concept ids or labels; narrower concepts included).'),
        status: z.array(z.string()).max(10).optional().describe('Only persons with any of these statuses.'),
        identity: z.array(z.string()).max(10).optional().describe('Only persons with any of these identities.'),
        place: z.array(z.string()).max(10).optional().describe('Only persons linked to any of these places or a place within them (place ids or names).'),
        year_from: z.number().int().min(1000).max(2000).optional().describe('Only persons with a recorded date in or after this year (or spanning it).'),
        year_to: z.number().int().min(1000).max(2000).optional().describe('Only persons with a recorded date in or before this year (or spanning it).'),
        name: z.string().max(200).optional().describe('Only persons with a recorded name containing these words (wildcards allowed).'),
        top: z.number().int().min(3).max(100).default(25).describe('Groups to return.'),
        cross_top: z.number().int().min(1).max(30).default(5).describe('Cross-tabulated groups per group.'),
        sample: z.number().int().min(0).max(20).default(5).describe('Sample persons matching the filters, to check against their records.'),
      },
      annotations: { ...READ_ONLY, title: 'Analyse persons' },
    },
    safe(async (args: Args) => {
      const groupBy = args.group_by ?? 'occupation';
      const top = args.top ?? 25;
      const resolutions: Resolution[] = [];
      const graph = groupBy === 'place' || args.cross_with === 'place' || args.place?.length ? await placeGraph() : null;

      const filter: EsQuery[] = [];
      const pills: Pill[][] = [];
      for (const dim of ['occupation', 'status', 'identity'] as const) {
        const inputs = args[dim] ?? [];
        if (!inputs.length) continue;
        const resolved = await Promise.all(inputs.map(resolveConceptInput));
        resolved.forEach((r, i) => resolutions.push(resolution(dim, inputs[i], r)));
        filter.push({ bool: { should: resolved.map((r) => conceptClause(FIELD[dim], r.id)), minimum_should_match: 1 } });
        pills.push(resolved.map((r) => ({ field: PORTAL_FIELD[dim], id: `thesaurus:${r.id}`, label: r.label })));
      }
      if (args.place?.length && graph) {
        const places = args.place.map((input) => resolvePlace(graph, input));
        places.forEach((p, i) =>
          resolutions.push({
            field: 'place',
            input: args.place![i],
            resolved_to: placeName(graph, p.node.id),
            method: `${p.method}; persons linked to it${p.node.overlaps.length ? `, to a record that overlaps it (${p.node.overlaps.map((id) => placeName(graph, id)).join(', ')})` : ''} or to a place within ${p.node.overlaps.length ? 'them' : 'it'}`,
          }),
        );
        filter.push({ bool: { should: places.map((p) => placeOrOverlapsClause(p.node)), minimum_should_match: 1 } });
        pills.push(places.map((p) => ({ field: 'place', id: `place:${p.node.id}`, label: p.node.label ?? p.node.id })));
      }
      checkYears(args.year_from, args.year_to);
      const period = periodClause(args.year_from, args.year_to);
      if (period) filter.push(period);
      if (args.name?.trim()) {
        const text = args.name.trim();
        filter.push(/[*?]/.test(text) ? namePatternClause(text, ['title']) : { match: { title: { query: text, operator: 'and' } } });
      }

      const groups = await groupsFor(groupBy, args.under, filter, resolutions, graph);
      if (groups.under) filter.push(groups.under.clause);
      const query = filter.length ? { bool: { filter } } : { match_all: {} };
      const cross = args.cross_with ? await groupsFor(args.cross_with, args.cross_under, filter, resolutions, graph) : null;

      const data = await esSearch<Record<string, unknown>>('persons', {
        size: args.sample ?? 5,
        _source: ['title', 'dateBegin', 'dateEnd', 'personOccupation'],
        track_total_hits: true,
        query,
        aggs: {
          groups: { ...groups.agg, ...(cross ? { aggs: { cross: cross.agg } } : {}) },
          ...(groups.ids.length ? { in_any_group: { filter: { bool: { should: groups.ids.map((id) => groups.clause(id)), minimum_should_match: 1 } } } } : {}),
          with_any_value: { filter: groups.exists },
        },
      });

      const total = data.hits.total.value;
      const aggs = data.aggregations ?? {};
      const buckets = readBuckets(groups, aggs.groups).map((b) => ({ ...b, cross: cross && b.raw ? readBuckets(cross, b.raw.cross) : undefined }));
      const labels = await labelsOf([groups, ...(cross ? [cross] : [])], [...buckets.map((b) => b.key), ...buckets.flatMap((b) => b.cross?.map((c) => c.key) ?? [])], graph);
      const inAny = groups.kind === 'decade' ? (aggs.with_any_value?.doc_count ?? 0) : (aggs.in_any_group?.doc_count ?? 0);
      const withValue = aggs.with_any_value?.doc_count ?? 0;

      const notes: string[] = [];
      if (groups.kind !== 'decade') notes.push('A person can be in several groups (several occupations or places, or one concept on several paths), so shares can add up to more than 100%.');
      else notes.push('Decade = decade of the first recorded date on the person record (a birth date, else the start of the first status such as a contract, else an end date).');
      if (total && !withValue) notes.push(`None of the matching persons has a ${groupBy} value. Try another group_by.`);
      if (cross && args.cross_with && !cross.ids.length && cross.kind !== 'decade') notes.push(`None of the matching persons has a ${args.cross_with} value, so there is no cross-tabulation.`);
      if (!total && groups.under) notes.push(`No matching person has ${groups.under.label} as ${groupBy}. It may belong to another dimension: try group_by "status" or "identity", or check it with browse_concepts.`);
      if (groups.under && total > inAny) notes.push(`persons_not_in_listed_groups have ${groups.under.label} itself, without anything below it.`);
      if (groups.kind === 'place' || args.cross_with === 'place' || args.place?.length) notes.push('Most person records are linked only to "Asia" (GLOB2_903, typically the place of death "in Asia" in muster rolls) and to a place of origin in Europe (GeoNames); few name a place of service in Asia, so counts for Asian places are small and partial.');
      if (groups.kind === 'place' && !groups.under) notes.push('Top-level places only: places with a hierarchy are counted at their broadest level (often a modern region), places without one (most GeoNames places of origin) as themselves. GeoNames places have no label in the index and are shown by their address.');

      const sorted = groups.kind === 'decade' ? buckets.sort((a, b) => Number(a.key) - Number(b.key)) : buckets.sort((a, b) => b.count - a.count).slice(0, top);
      return json({
        persons_matching: total,
        group_by: groupBy,
        groups_from: groups.description,
        groups: sorted.map((b) => ({
          id: b.key,
          label: labels.get(b.key) ?? b.key,
          persons: b.count,
          share_percent: percent(b.count, total),
          ...(b.cross
            ? {
                [`by_${args.cross_with}`]: (cross!.kind === 'decade' ? b.cross.sort((x, y) => Number(x.key) - Number(y.key)) : b.cross.sort((x, y) => y.count - x.count).slice(0, args.cross_top ?? 5)).map((c) => ({
                  id: c.key,
                  label: labels.get(c.key) ?? c.key,
                  persons: c.count,
                  share_of_group_percent: percent(c.count, b.count),
                })),
              }
            : {}),
        })),
        groups_with_persons: buckets.length,
        ...(groups.kind !== 'decade' ? { groups_considered: groups.ids.length } : {}),
        persons_in_listed_groups: inAny,
        persons_not_in_listed_groups: total - inAny,
        persons_without_any_value: total - withValue,
        ...(cross ? { cross_groups_from: cross.description } : {}),
        ...(resolutions.length ? { query_interpretation: resolutions } : {}),
        search_on_globalise_nl: await portalSearch({
          pills: groups.under
            ? [...pills, [{ field: groups.kind === 'place' ? 'place' : PORTAL_FIELD[groupBy as ConceptDimension], id: `${groups.kind === 'place' ? 'place' : 'thesaurus'}:${groups.under.id}`, label: groups.under.label }]]
            : pills,
          text: args.name?.trim() || undefined,
          yearFrom: args.year_from,
          yearTo: args.year_to,
          tab: 'persons',
          differences: ['The portal lists the persons; it does not count them by group. Its Occupation and other filters next to the results show counts per value.'],
        }),
        sample_persons: await samplePersons(data.hits.hits),
        notes,
        drill_down: 'Pass a group id as under (same group_by) to break it down further; open sample persons with get_record to check how they were classified and from which source; list persons by name with search_reference_data.',
        provenance: provenance(
          [`${config.searchBase}/${INDICES.persons}/_search`],
          [PERSONS_CAVEAT, CAVEATS.referenceData],
          [data.hits.hits[0]?._index ?? (await indexVersion('persons'))],
        ),
      });
    }),
  );
}

type Resolution = { field: string; input: string; resolved_to: string; method: string; alternatives?: ResolvedConcept['alternatives'] };

const resolution = (field: string, input: string, r: ResolvedConcept): Resolution => ({
  field,
  input,
  resolved_to: `${r.label} (${r.id})`,
  method: r.method,
  ...(r.alternatives?.length ? { alternatives: r.alternatives } : {}),
});

interface Groups {
  kind: 'concept' | 'place' | 'decade';
  ids: string[];
  /** The aggregation that makes one bucket per group. */
  agg: Record<string, unknown>;
  clause: (id: string) => EsQuery;
  exists: EsQuery;
  description: string;
  under?: { id: string; label: string; clause: EsQuery };
  known: Map<string, string>;
}

const filtersAgg = (ids: string[], clause: (id: string) => EsQuery) => ({
  filters: { filters: Object.fromEntries((ids.length ? ids : ['none']).map((id) => [id, ids.length ? clause(id) : { match_none: {} }])) },
});

/** The groups of a dimension: what is directly below `under`, or the top level used in the data. */
async function groupsFor(dim: Dimension, underInput: string | undefined, filter: EsQuery[], resolutions: Resolution[], graph: PlaceGraph | null): Promise<Groups> {
  if (dim === 'decade') {
    if (underInput) throw new Error('under does not apply to decade; filter with year_from/year_to instead.');
    return {
      kind: 'decade',
      ids: [],
      agg: { histogram: { script: DECADE_SCRIPT, interval: 10, min_doc_count: 1 } },
      clause: () => ({ match_all: {} }),
      exists: { bool: { should: [{ exists: { field: 'dateBegin' } }, { exists: { field: 'dateEnd' } }], minimum_should_match: 1 } },
      description: 'decade of the first recorded date',
      known: new Map(),
    };
  }

  if (dim === 'place') {
    if (!graph) throw new Error('The place data could not be loaded.');
    const clause = (id: string) => (/^https?:/.test(id) ? { match_phrase: { place: id } } : placeClause(id));
    const exists = { exists: { field: 'place' } };
    if (underInput) {
      const resolved = resolvePlace(graph, underInput);
      const node = resolved.node;
      resolutions.push({ field: 'place groups', input: underInput, resolved_to: placeName(graph, node.id), method: resolved.method });
      if (!node.children.length) throw new Error(`${placeName(graph, node.id)} has no places recorded as part of it. Filter on it instead (place: ["${node.id}"]), or use explore_places to see its relations.`);
      const ids = node.children;
      return {
        kind: 'place',
        ids,
        agg: filtersAgg(ids, clause),
        clause,
        exists,
        description: `places recorded as part of ${placeName(graph, node.id)}; only persons linked to it (or a place within it) are counted`,
        under: { id: node.id, label: node.label, clause: placeClause(node.id) },
        known: new Map(ids.map((id) => [id, graph.nodes.get(id)?.label ?? id])),
      };
    }
    const query = filter.length ? { bool: { filter } } : { match_all: {} };
    const data = await esSearch('persons', { size: 0, query, aggs: { roots: { terms: { field: 'place.tree', size: 150, include: '[^|]+' } } } });
    const ids = (data.aggregations?.roots?.buckets ?? []).map((b: { key: string }) => (b.key.startsWith('place:') ? localId(b.key) : b.key));
    return { kind: 'place', ids, agg: filtersAgg(ids, clause), clause, exists, description: 'top-level places (the 150 with most persons)', known: new Map() };
  }

  const field = FIELD[dim];
  const clause = (id: string) => conceptClause(field, id);
  const exists = { exists: { field } };
  if (underInput) {
    const resolved = await resolveConceptInput(underInput);
    resolutions.push(resolution(`${dim} groups`, underInput, resolved));
    const record = await conceptRecord(resolved.id);
    if (record.type === 'ConceptScheme') throw new Error(`${resolved.label} is a whole vocabulary, not a concept. Leave under empty for the top level, or pick one of its concepts with browse_concepts.`);
    if (!record.narrower.length) throw new Error(`${resolved.label} (${resolved.id}) has no narrower concepts to group by. Filter on it instead (${dim}: ["${resolved.id}"]).`);
    const ids = record.narrower.map((n) => n.id);
    return {
      kind: 'concept',
      ids,
      agg: filtersAgg(ids, clause),
      clause,
      exists,
      description: `narrower concepts of ${resolved.label} (${resolved.id}); only persons classified under it are counted`,
      under: { id: resolved.id, label: resolved.label, clause: clause(resolved.id) },
      known: new Map(record.narrower.map((n) => [n.id, n.label])),
    };
  }
  const query = filter.length ? { bool: { filter } } : { match_all: {} };
  const data = await esSearch('persons', { size: 0, query, aggs: { roots: { terms: { field: `${field}.tree`, size: 200, include: '[^|]+' } } } });
  const ids = (data.aggregations?.roots?.buckets ?? []).map((b: { key: string }) => localId(b.key));
  return { kind: 'concept', ids, agg: filtersAgg(ids, clause), clause, exists, description: `top level of the ${dim} hierarchy`, known: new Map() };
}

type Bucket = { key: string; count: number; raw?: Record<string, any> };

function readBuckets(groups: Groups, agg: Record<string, any> | undefined): Bucket[] {
  if (!agg) return [];
  if (groups.kind === 'decade') {
    return (agg.buckets ?? []).filter((b: any) => b.doc_count > 0).map((b: any) => ({ key: String(Math.round(b.key)), count: b.doc_count, raw: b }));
  }
  return Object.entries<any>(agg.buckets ?? {})
    .filter(([key, b]) => key !== 'none' && b.doc_count > 0)
    .map(([key, b]) => ({ key, count: b.doc_count, raw: b }));
}

async function labelsOf(groupSets: Groups[], keys: string[], graph: PlaceGraph | null): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  for (const set of groupSets) for (const [id, label] of set.known) labels.set(id, label);
  const concepts = groupSets.some((g) => g.kind === 'concept') ? keys.filter((k) => !labels.has(k) && /^[0-9a-f-]{36}$/i.test(k)) : [];
  for (const [id, label] of await conceptLabels(concepts)) labels.set(id, label);
  for (const key of keys) {
    if (labels.has(key)) continue;
    if (/^\d+$/.test(key)) labels.set(key, `${key}s`);
    else if (graph?.nodes.has(key)) labels.set(key, graph.nodes.get(key)!.label);
  }
  return labels;
}

async function samplePersons(hits: Array<{ _id: string; _source: Record<string, unknown> }>) {
  const occupations = hits.map((h) => wayLeaves(h._source.personOccupation));
  const labels = await conceptLabels(occupations.flat());
  return hits.map((h, i) => {
    const id = localId(h._id);
    const years = yearSpan(h._source);
    return {
      id,
      name: displayName('persons', h._source, id),
      ...(years.from ? { years: years.from === years.to ? `${years.from}` : `${years.from}–${years.to}` } : {}),
      ...(occupations[i].length ? { occupations: occupations[i].map((c) => labels.get(c) ?? c) } : {}),
      object_card_url: recordPage('person', id),
    };
  });
}
