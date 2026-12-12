# Globalise MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets LLM tools (Claude,
ChatGPT, Cursor, VS Code Copilot, …) do source-critical research in the
[Globalise](https://globalise.nl) VOC archives: the machine transcriptions, their entity and event
annotations, their English machine translations, and the Globalise reference data (persons, places,
ships, organisations, polities, thesaurus, conversions).

Status: **prototype**. It runs against the work-in-progress indices at `search.globalise.nl` and the
persistent data at `id.globalise.nl` (the old host `data.globalise.huygens.knaw.nl` is still accepted
in input).

## What it can do

| Tool | Purpose |
| --- | --- |
| `globalise_about` | Built-in documentation: data model, limitations and bias, query syntax, research workflow |
| `search_documents` | Full-text and structured search (entities by id, roles, occupations with those below them, event types and categories, any annotation token, dates, settlement, language, inventory, document type, proximity, **geographic region**), and in the **English translation** (`translation:( … )`), with highlighted snippets of both (each translation snippet with its scan), document types, languages, the linked places of each document (with coordinates; optional GeoJSON) and viewer links |
| `analyze_distribution` | Spread of a result set over decades, settlements, languages, places mentioned, document types, professions, archive series, **normalised against the whole corpus** |
| `map_documents` | The places mentioned in a result set, or its places of writing, on a **globe / map** (MCP App: Equal Earth or orthographic, drag, zoom, click a place to list its documents); coordinates, counts and rates per 1000 for clients without apps |
| `count_mentions` | Total occurrences of the search terms (not documents): spellings matched, mentions per decade normalised by corpus size, top documents; exact up to 500–2,000 documents, otherwise a sample estimate with a 95% interval |
| `corpus_statistics` | Live overview figures: documents, scans, inventories, places of writing, languages, translations, records per kind of reference data, documents with tags/linked places, the kinds of tokens in the annotated text, optional mention estimates |
| `search_reference_data` | Find persons, places, ships, organisations, polities, concepts and currency/unit conversions by any spelling and/or by classification, place (including places within it) and period, with dates, places, types and corpus mention counts |
| `explore_places` | Place geography: coordinates, part-of chains, contained, overlapping and nearby places; or every place in a region (within a place, bounding box, radius), with document counts |
| `browse_concepts` | The thesaurus as a tree: vocabularies, concepts, every path from a top concept, broader/narrower, with usage counts for persons and documents |
| `analyze_persons` | Count person records by occupation, status, identity, relation, **place** or **decade**: filters (concepts, places, period, name), drill-down, cross-tabulation, sample persons |
| `get_record` | Any record by id/URI, summarised: names, statuses, dates, sources, all linked records (to navigate the graph); inventories list their documents |
| `get_document` | A document's metadata, text (plain or with inline tags), tagged entities, scans, and the **English translation** of its pages (`translation: "pages"`, paged); can locate a quote in the text and among its scans, with a viewer link that opens the document at the passage |
| `get_scan` | One page: normalised and diplomatic transcription, **English translation** (when the page has one), annotations (each with a viewer link that highlights it), IIIF image, viewer links (also with the translation next to the scan), and the image itself (whole page or **a crop around a quoted passage**) so the model and user can check the handwriting |

Regions: `search_documents`, `analyze_distribution` and `count_mentions` take
`region` = `{within: <place>}`, `{bbox: {south, west, north, east}}` or `{near: <place or "lat,lon">, radius_km}`
(combined criteria are intersected), and the query language has `within:<place>`. A region is
expanded, from the coordinates and the hierarchy paths in the object indices (`place` fields, broad
to narrow), to the place ids that occur in the text. The place graph is loaded once and cached for 6
hours (`src/globalise/places.ts`).

The object indices (`person-objects`, `place-objects`, `ship-objects`, `organization-objects`,
`polity-objects`, `thesaurus-objects`, `conversion-objects`) share one shape, described in
`src/globalise/records.ts`: keys are `<kind>:<id>`, and places and classifications are paths with a
`.tree` subfield, so a place or concept matches everything below it.

**The documents index** is `annotated-documents.2026.12.09` (`GLOBALISE_DOCUMENTS_INDEX`), as in the
portal (globalise-research-portal-experimental PRs #63 and #65). The alias `documents` stays on the
index before it until the portal moves it; a next version of the same structure needs only the
variable, and `documents` once the alias has moved. What the index has and how it writes it is in
`src/globalise/documentFields.ts`:

- Annotations are tokens on **every tagged word**: `ner:Place` for a thing, `event:Payment` for an
  event, `placeId:`, `personId:` (was `type:` at the first word of a span). Runs of words with the
  same tags are joined into one mention for display, viewer links and counts (`mergeRuns`,
  `tallyFragments`); a tagged phrase is one that contains a tagged word (`span_containing`). Token
  keys the code does not know are kept and shown (`[word]{Place eventClass:Arriving}`), can be
  searched as `annotation:<key>:<value>`, and are listed by `corpus_statistics` with
  `annotation_tokens: true`: a newer index with more tokens per word is announced.
- `event:` / `annotation:` take an event type by name or by its English or Dutch label, and the
  seven event categories (all their types), as the portal does.
- `translation`: the English machine translation of the whole document, searched with
  `translation:( … )` (standard analyzer: no stemming). Its snippets are marked only in the first
  999,999 characters (the highlighter fails a part of the index for a longer text) and placed on
  their scan through the page translations of the document record.
- `language` (ISO 639-3, by English name or code: `language:French`), `dateBegin`/`dateEnd`.
- `settlement` joins the settlements of a document sent from more than one (`Batavia,Surat`): a
  settlement is found in, and counted with, every value it is part of. `src/data/settlementPlaces.ts`
  (copied from the portal) has the place record of each, for maps and for regions as place of
  writing.
- `professionIdPaths` is empty: `profession:` and `concept:` search the role concepts on person
  words, with every concept below the one asked for in the thesaurus (at most 350 in one search;
  a larger group keeps those most used by person records, and says so).
- `documentTypeIdPaths` is filled for most documents; document types are shown by their labels.

**Request size.** The search server answers 500 for request bodies over about 10.5 KB. Bodies over
4 KB are sent gzipped (which it accepts), lists of ids are split into requests that fit
(`batchesThatFit`), and a request that is still too large is not sent but fails with a message
(`GLOBALISE_MAX_REQUEST_BYTES`). An answer that a part of the index did not give (`_shards.failed`)
is an error, not a result.

The server also exposes the documentation as MCP resources (`globalise://docs/…`) and a
`research_question` prompt.

**Transparency.** Every tool response includes a `provenance` block: the endpoints queried, the
dated index version (e.g. `annotated-documents.2026.12.09`) and the caveats that apply to that
particular query, such as "names matched by spelling, not id". Responses also include a
`query_interpretation` showing how typed names were resolved to ids. The server instructions and
`globalise_about` (topic `workflow`) require the assistant to state how certain each finding is and
why: checked on the scan, transcription only, snippet, count, or its own interpretation. It must also
say what is ambiguous, unclear or could not be established, and list the limitations that apply.

**Search links.** Every search tool (`search_documents`, `analyze_distribution`, `count_mentions`,
`map_documents`, `search_reference_data`, `analyze_persons`) returns `search_on_globalise_nl`: the
same search on the portal's search page (`https://globalise.nl/search?q=…&tab=…`). It has three
parts:

- `url`: opens the search.
- `query`: the query as the search bar holds it; pasted into the bar, it is the same search.
- `markdown`: a link that shows the query as the search bar does. Text is in code, and each picked
  place, person or concept is a pill with an icon, e.g.
  ``[🔎 `(amsterdam apeldoorn)~5` 👤 profession: **ship carpenter**](https://globalise.nl/search?q=…)``.

Pills are written as the portal writes them: `@{field|<kind>:<id>|label}`, each part
percent-encoded. The assistant is told to put this link in its "Research strategy" section
unchanged. Some parts of an MCP search cannot be expressed in the portal, such as a region with
every place in it, or an annotation type that the portal has no field for. The link leaves those out
and lists them in `not_in_link`. Where the portal searches differently, `differences` says how: it
expands plain words to spelling variants, for example, and finds named records only inside a
mention of their kind. See `src/globalise/portalSearch.ts`.

**Translations.** Document records on `id.globalise.nl` carry an English translation per page
(`part[].carries.referred_to_by`, classified `aat:300027389`), made by a language model from the
machine transcription. `get_scan` and `get_document` return them with the model that made each one
and a viewer link with `?view=translation`. They are labelled as unchecked machine translations,
and the assistant is told to quote the Dutch. The documents index has the same translations as one
text per document, which `translation:( … )` searches (`src/globalise/translations.ts`).

## Use it

Uses pnpm (11.25.0, pinned in `package.json` like the portal) and Node 26. pnpm downloads Node 26
for the project scripts if your system Node is older (`devEngines.runtime`). As in the portal,
dependencies must be at least a week old (`minimumReleaseAge` in `pnpm-workspace.yaml`).

```bash
pnpm install
pnpm smoke           # calls every tool against the live services
pnpm test            # unit tests
pnpm typecheck
pnpm inspect         # MCP Inspector UI
```

### Local (stdio): Claude Desktop, Claude Code, Cursor, VS Code

```json
{
  "mcpServers": {
    "globalise": { "command": "node", "args": ["/path/to/globalise-mcp/src/stdio.ts"] }
  }
}
```

Use the full path to a Node 26 binary as `command` if `node` on your PATH is older; desktop apps
often don't see your shell's PATH.

Claude Code: `claude mcp add globalise -- node /path/to/globalise-mcp/src/stdio.ts`.
Once published to npm, this becomes `npx -y @globalise/mcp`.

### Hosted (Streamable HTTP)

```bash
pnpm start:http      # serves http://localhost:3001/mcp, health check at /healthz
```

The hosted server is at `https://mcp.globalise.nl/mcp` (health check: `https://mcp.globalise.nl/healthz`).
Users add that URL as a custom/remote connector in their client.
The endpoint is stateless, read-only and needs no authentication.

## Architecture

```
src/
  server.ts            tool/resource/prompt registration (createServer)
  stdio.ts, http.ts    entry points; fetchHandler.ts = Web-standard Request→Response handler
  knowledge.ts         data model, limitations, query syntax, workflow (served to the model);
                       summarises and links to the Globalise website, which is the source of truth
  tools/               one file per tool
  globalise/           domain logic: ids & links, ES client, query language (port of
                       globalise-search/unified), annotated-text parsing, Linked Art summaries,
                       scan/IIIF/annotation access, object-index helpers (records.ts),
                       links to globalise.nl/search (portalSearch.ts), translations
  util/                fetch with timeout + cache + concurrency cap, LRU cache, rate limiter
```

The code uses the portal's conventions: pnpm, ESM, strict TS, `.ts` imports, erasable syntax only.
It runs on Node 26.
That means it runs without a build step and can move into the portal monorepo as `packages/mcp`.

## Deployment and load

Run it as its **own container** behind Traefik (see `Dockerfile`), not inside the portal process:

- **Isolation.** A burst of LLM tool calls can't starve the portal's SSR process or crash it.
  The MCP service can be scaled, throttled or switched off independently.
- **Load is on Elasticsearch, wherever the MCP runs.** The real risk is heavy queries (aggregations, big
  documents) on the shared ES cluster, which also serves the portal. Mitigations built in:
  - an upstream concurrency cap per instance (`GLOBALISE_MAX_CONCURRENT_UPSTREAM`, default 8);
  - a response cache (15 min);
  - request timeouts;
  - page-size and result-window limits;
  - a per-client rate limit (`GLOBALISE_RATE_LIMIT_PER_MINUTE`, default 60).
- **Recommended at the edge:** Traefik `rateLimit` and `inFlightReq` middlewares on the MCP route,
  and ideally a separate ES proxy route or user for MCP traffic, so it can be throttled
  independently.
- `search.globalise.nl` is publicly reachable already, so the MCP adds no new exposure. It does make
  heavy querying much easier, though.

Configuration (environment variables): `GLOBALISE_SEARCH_BASE`, `GLOBALISE_DOCUMENTS_INDEX`, `GLOBALISE_MAX_REQUEST_BYTES`, `GLOBALISE_DATA_BASE`,
`GLOBALISE_PORTAL_BASE`, `GLOBALISE_REQUEST_TIMEOUT_MS`, `GLOBALISE_MAX_CONCURRENT_UPSTREAM`,
`GLOBALISE_CACHE_TTL_MS`, `GLOBALISE_RATE_LIMIT_PER_MINUTE`, `GLOBALISE_USAGE_LOG_URL`, `PORT`, `MCP_PATH`.

## Usage log

To see what the server is used for and what finds nothing, the hosted server keeps its tool calls,
without who made them. The portal stores them: the MCP runs on another host than the portal, so
it can't write to the portal's log folder.

| kept | not kept |
|---|---|
| the tool, and its arguments as JSON (cut to 1,000 characters) | IP address (the rate limiter reads it, but it isn't kept), user agent, client name, session |
| the number of results, for the tools that count (search_documents, count_mentions, analyze_distribution, map_documents, analyze_persons, search_reference_data); `10000` from search_documents means 10,000 or more | the user's prompt: it never reaches this server, the model writes the arguments |
| whether it failed, how long it took (ms), the server version | |
| the time in UTC, to the minute | |

- **How.** `src/util/usageLog.ts`. `fetchHandler.ts` reads the tool calls in a request (from a copy),
  and after the response is on its way, their results. The calls are collected in memory and
  sent in **one POST a minute** (none when there were none) to `GLOBALISE_USAGE_LOG_URL`. Neither
  side waits for the other: a call is answered before it is logged, and the portal only adds rows
  to SQLite, without touching Elasticsearch. On `SIGTERM` (docker stop) the last calls are sent.
- **When the portal is away**, a batch is tried again the next minute (on a network error, 5xx or
  429; not on another 4xx). At most 1,000 calls wait; more are dropped, and the number dropped is
  sent along.
- **On or off.** On in the container (`NODE_ENV=production`), sent to
  `${GLOBALISE_PORTAL_BASE}/api/mcp-log` (`https://globalise.nl/api/mcp-log`); off in
  development, the tests and the stdio server. `GLOBALISE_USAGE_LOG_URL` sets another address, or
  `off`.
- **The portal side** (`/api/mcp-log` in globalise-research-portal-experimental) checks each batch,
  writes it to the database named by `MCP_LOG_DB`, and deletes the entries after twelve months.
  Its ARCHITECTURE.md ("The MCP log") says how to read it.

## Data issues found while building this

- Manifest `TextPositionSelector`s into `inventory:<n>.txt` drift by about one character per
  preceding scan (e.g. scan 0347 of inventory 1968: selector 381176, actual 380831). The per-scan
  `annotations:transcriptions:<scan>` pages are correct and are what this server uses.
- The "Corpus mentions" annotation collections on reference records are far from complete
  (32 for Amsterdam, against ~53,000 documents with a linked Amsterdam tag in the index).
- Thesaurus URIs only resolve to JSON-LD with exactly `Accept: application/ld+json`. Any other
  Accept header, even one that includes it with a q-value, redirects to Skosmos HTML (404 for some
  concepts).
- Person records label people "Person Identified by …"; names
  are only in the index (`title`) and in `is_appellative_subject_of`. (`person-objects` has dates;
  the old `persons` index had none.)
- Object indices, December 2026 build (also in DECISIONS.md 268–269 of the experimental portal):
  some ways write a place id in small letters (`place:glob_77` for `GLOB_77`; read as the record
  here); a few levels have no record; most persons are linked only to "Asia" (`GLOB2_903`) and to a
  GeoNames place of origin, so person counts for Asian places are small.

## Roadmap

- Use the event classes of the typology and the entity classes (commodity, ship type, …) once the
  index has them as tokens; they are found already as `annotation:<key>:<value>`.
- Back to the alias `documents` once it points at an index with this structure.
- Embed the Globalise viewer in the chat via [MCP Apps](https://modelcontextprotocol.io) (`ui://`
  resources), for clients that support it.
- Link named persons, ships and organisations by id once the annotations carry those ids.
- Publish to npm and host at a stable URL.
