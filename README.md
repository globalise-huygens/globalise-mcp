# Globalise MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets LLM tools (Claude,
ChatGPT, Cursor, VS Code Copilot, …) do source-critical research in the
[Globalise](https://globalise.nl) VOC archives: the machine transcriptions, their entity and event
annotations, their English machine translations, and the Globalise reference data (persons, places,
ships, organisations, polities, thesaurus, conversions).

Status: **version 1.0.0**, the first public release, hosted at `https://mcp.globalise.nl/mcp`. It
runs against the indices of the portal at `search.globalise.nl` (documents:
`annotated-documents.2026.12.10`) and the persistent data at `id.globalise.nl` (the old host `data.globalise.huygens.knaw.nl` is still accepted
in input).

## What it can do

| Tool | Purpose |
| --- | --- |
| `globalise_about` | Built-in documentation: data model, limitations and bias, query syntax, research workflow |
| `search_documents` | Full-text and structured search with **the query language of the portal's search page**: persons, places, ships, organisations and polities by id (the mentions linked to that record) or by name, occupations, statuses, commodities, ship types and other thesaurus concepts with those below them, the 75 event classes and their categories, `( … )~N` proximity, `NOT IN`, dates, settlement, language, inventory, document type, and a **geographic region**; and in the **English translation** (`translation:( … )`). Returns highlighted snippets of both (each translation snippet with its scan), document types, languages, the linked places of each document (with coordinates; optional GeoJSON) and viewer links |
| `analyze_distribution` | Spread of a result set over decades, settlements, languages, places mentioned, document types, archive series, **normalised against the whole corpus** |
| `map_documents` | The places mentioned in a result set, or its places of writing, on a **globe / map** (MCP App: Equal Earth or orthographic, drag, zoom, click a place to list its documents); coordinates, counts and rates per 1000 for clients without apps |
| `count_mentions` | Total occurrences of the search terms (not documents): spellings matched, mentions per decade normalised by corpus size, top documents; counted in every document up to 500–2,000 documents, otherwise a sample estimate with a 95% interval |
| `corpus_statistics` | Live overview figures: documents, scans, inventories, places of writing, languages, translations, records per kind of reference data, documents with tagged names and with mentions linked to places, persons, ships, organisations, polities and concepts, optional counts per class and event class, optional mention estimates |
| `search_reference_data` | Find persons, places, ships, organisations, polities, concepts and currency/unit conversions by any spelling and/or by classification, place (including places within it) and period, with dates, places, types, definitions and the number of documents linked to each |
| `explore_places` | Place geography: coordinates, part-of chains, contained, overlapping and nearby places; or every place in a region (within a place, bounding box, radius), with document counts |
| `browse_concepts` | The thesaurus as a tree: vocabularies, concepts, every path from a top concept, broader/narrower, with usage counts for persons and documents |
| `analyze_persons` | Count person records by occupation, status, identity, relation, **place** or **decade**: filters (concepts, places, period, name), drill-down, cross-tabulation, sample persons |
| `get_record` | Any record by id/URI, summarised: names, statuses, dates, sources, all linked records (to navigate the graph), its page on the portal and the documents linked to it; inventories list their documents (from the table of contents of their manifest) and their places in the archive (from the inventory set) |
| `get_document` | A document's metadata, text (plain or with inline tags), what its text is linked to (places, persons, ships, organisations, polities, concepts), scans, and the **English translation** of its pages (`translation: "pages"`, paged); can locate a quote in the text and among its scans, with a viewer link that opens the document at the passage |
| `get_scan` | One page: the document it is in (from the table of contents of its manifest), normalised and diplomatic transcription, **English translation** (when the page has one), annotations (each with a viewer link that highlights it), IIIF image, viewer links (also with the translation next to the scan), and the image itself (whole page or **a crop around a quoted passage**) so the model and user can check the handwriting |

**The search is the portal's.** The query language, the fields and the Elasticsearch queries are a
port of the search page of the portal (globalise-research-portal-experimental, branch `search-vibe`:
its `MANUAL.md`, `packages/searchfield/src/lucene`, `packages/search/src/fields` and
`indices/documents/compileQuery.server.ts`), so a query finds here what it finds on
globalise.nl/search. Three files hold it:

- `src/globalise/documentFields.ts`: what the index has and how it writes it (the tokens, the 15
  classes, the 75 event classes and 7 categories, the fields of the query language). The one place
  to change when the index changes.
- `src/globalise/query.ts`: the parser (query → tree), what it refuses, and the writer (tree → query).
- `src/globalise/compile.ts`: tree → Elasticsearch query.

**`pnpm parity` checks it** against the portal itself, on the live index (`scripts/parity.ts`). It
reads the portal's parser, compiler and `MANUAL.md` from its git repository at a ref (into a
temporary folder; nothing is changed there) and checks that:

1. the example queries of the manual find the numbers of documents that the manual gives;
2. every query (those of the manual and some eighty more, the parameters of a search, a record
   with its names) compiles to the same Elasticsearch query as the portal compiles its search
   link to, and the link reads there as the portal writes it;
3. what the portal refuses ("Mistakes in a query"), this server refuses;
4. 5,000 random queries are refused with a sentence or compile to what their link compiles to.

It does not compare: the lookups themselves (which concepts a label gives: both compilers get
the lookups of this server; the counts of the manual's examples go through them), the links to
the tabs with records (`search_reference_data`, `analyze_persons`), and the notices of the portal.

For a next index: `GLOBALISE_DOCUMENTS_INDEX=<index> pnpm parity`, once the portal has counted its
manual on it. `GLOBALISE_PORTAL_REPO` and `GLOBALISE_PORTAL_REF` say where the portal is (default:
`../globalise-research-portal-experimental`, `origin/search-vibe`).

Not as the portal, and said in the answers: spelling variants are an option (below); a boost
(`peper^2`) is left out with a note; an id after a field of its kind (`place:GLOB2_894`) is that
record, as a picked suggestion is there; the portal's earlier way of writing (`near( … )`,
`containing( … )`, `type:`, `placeId:`, `personId:`), which it keeps for old links, is refused with
what to write now; and there are regions (`within:`, `region`).

`src/globalise/lookup.ts` looks up, before compiling, what the values refer to: an id in a field of
its kind is that record (`place:GLOB2_937`, `person:Person_26454`: what a picked suggestion is in
the portal), a label in a concept field is every concept with that label with the concepts below
it, a name after `polity:` every polity with that name.

**The documents index** is `annotated-documents.2026.12.10` (`GLOBALISE_DOCUMENTS_INDEX`), as in the
portal. The alias `documents` stays on an earlier index until the portal moves it; a next version of
the same structure needs only the variable.

- The text and its annotations are one field. Every tagged **word** has tokens: its type
  (`ner:Person`), its class (`nerClass:per_name`), the record it is linked to (`place:GLOB2_894`,
  `person:…`, `ship:…`, `group:…`, `polity:…`), the concept it is linked to (`thesaurus:<id>`), or
  the class and the category of an event (`events:Arriving`, `eventClass:thesaurus:<id>`). So "inside
  a mention", "near" and `NOT IN` are `intervals` queries on that field.
- **By identity or by name.** An id finds the words that the index links to the record, whatever
  their spelling. A name finds its words inside a mention of the class of the field. Persons, ships,
  organisations and polities are linked by id since this index: the earlier workaround (matching
  every recorded spelling of a record as a phrase) is gone.
- **How much is linked** differs per kind, and the texts of the server say so (`LEAST_LINKED` in
  `src/globalise/documentFields.ts`, the topics of `src/knowledge.ts`). The index was written again
  under the same name between 13 and 17 December 2026, with the organisations linked. Counted on
  18 December, of 337,872 documents: a linked place in 97%, a linked person in 75%, a linked
  organisation in 73% (245,320; 3% before), a linked ship in 25%, a linked polity in 0.7% (2,344).
  75 of the 270 organisations are linked: the Company (ORG_1) in 217,937 documents (5,393 before),
  the Batavia High Council of Justice in 42,189, the Heren XVII in 41,994; 15 in 1,000 documents or
  more, 195 nowhere. In a random sample of 200 documents 45% of the words tagged as an
  organisation were linked to one (of the mentions about 35%: `corpus_statistics` with
  `estimate_mentions` estimates both numbers since then). 32 of the 277 polities are linked, Mataram in 1,168 documents
  and three others in 100 or more. So a search by id is the way for a large organisation, and a
  search by name for most others and for polities: `documents_with_a_linked_mention` says for
  every record which of the two it is (`linkedAdvice` in `src/globalise/usage.ts`).
- A concept is searched with every concept below it (the text has a token for a concept itself). A
  large group (all commodities: 4,100 concepts) is one search; its tokens are divided over `terms`
  queries of at most 30,000 bytes, because the highlighter fails on more.
- The highlighter marks what the query itself asks for: the snippets of a search need no query of
  their own, and a count of mentions marks the search without its region. For words near each
  other it marks the words of a match only. It marks words one by one, and the
  index has no mark for where a name starts and ends: marked words next to each other are one
  mention when they are linked to the same record or concept (also over a line break), when they
  have the same class and stand on one line, or when they are the words of a phrase; the same plain
  word twice is two mentions (`tallyFragments`, `mergeRuns`).
- `translation`: the English machine translation of the whole document, searched with
  `translation:( … )` (no stemming; capitals and accents don't matter). Its snippets are marked only in the first
  999,999 characters (the highlighter fails a part of the index for a longer text) and placed on
  their scan through the page translations of the document record.
- `settlement` joins the settlements of a document sent from more than one (`Batavia,Surat`): a
  settlement is found in, and counted with, every value it is part of. `settlementId` is empty in
  the index: `src/data/settlementPlaces.ts` (copied from the portal, which reads it from the
  records of the documents) has the place record of each of the 35 settlements, for maps and for
  regions as place of writing. Nothing else says where a settlement is.
- A document of 300 scans or more is listed without its mentions and places: marking them takes
  the search server up to 18 seconds for one document. The answer says so (`not_counted`).

**By the links of Globalise, or by name as well: the user chooses.** A record that is given by id
(a person, place, ship, organisation or polity) is found by the mentions that the data links to it:
`match_records: "links"`, the default, and what a pill is in the portal. With
`match_records: "links_and_names"` it is also searched by name: the names of its record, and the
spellings that the text links to it in a random sample of 100 of its documents where they look
like one of those names (each word of four letters or more is a word of a name, give or take a
letter in four, or its start or end: *Zwaerdecroon*, *Oost Jndische Comp:*; one of them the last
word of a name, which tells it apart; none a word made from a name, as *Javaanse*), each as words inside
a tagged name (`person:(@{…} OR "henric zwaerdecroon" OR …)`; a polity as an organisation or a
place). That finds mentions that were not linked, and homonyms. The linking is automatic, so a
spelling can be linked to the wrong record (*Jappan* and *Iafna* to Java): a linked spelling that
looks like no name of the record is listed as `linked_spellings_not_searched` and not searched.
Every answer with such a record has `record_matching`: which way was used, the number of documents
for both, the names and spellings, and an instruction to ask the user which they want. The choice
is the same for every kind of record: an organisation is searched as a person is, not as a polity.
On 18 December 2026 the Company (ORG_1) had 217,937 documents by its links and 220,551 with its
names (5,393 and 18,069 on 12 December, before its mentions were linked); the Heren XVII (ORG_90)
41,994 and 42,174; Mataram (Polity_6) 1,168 and 3,106; Hendrick Swaardecroon 8,470 and 9,173; Java
(GLOB_828) 72,512 and 79,488; Jan Jansz Lemmet (Person_769) 152 and 318 (1,411 on 12 December when
*Jan Jansz* alone was searched as his name). An organisation that is linked nowhere has 0 for both
when the texts do not write its recorded names (Batavia District Council, ORG_157). The search link holds
the query as it was searched, names included (`recordNames`, `resembles` and `withNames` in
`src/globalise/lookup.ts`). An id that the reference data does not have, and that no text is
linked to, is refused.

**Plain words as written, or with their spelling variants: the user chooses too.** With
`spelling_variants: true` every plain word of a query is also searched in its spelling variants,
as the search page of the portal does: from kweepeer (`GLOBALISE_KWEEPEER_BASE`), which answers with
a historical lexicon and with word embeddings of the corpus (`src/globalise/variants.ts`, after the
portal's `queryExpansion/`; the words are sent as they are written, as the portal sends them).
`(paard zadel)~5` finds 66 documents as written and 679 with variants.
The answer has `spelling_variants`: the variants per word and the number of documents with and
without them; without the option it says that the words were searched as written. The link to the
portal has the words as written, since the portal adds the variants itself.

**The reference data as context.** The search tools return `reference_data`: what Globalise records
about the persons, places, ships, organisations, polities and concepts of a search. For a concept
that is its definition with the source it cites (from the record of the concept, which says the
language of each definition; a concept with more senses has more of them, and the answer says
so), its other labels, its vocabulary and what it is below; for a person, ship, organisation or
polity its names, years, types and places; for a place its names, types and what it is part of. Each
has `object_card_url`, the page on the portal where a user reads the rest, and the assistant is
told to use this for context and to link to it. `search_reference_data` and `browse_concepts` give
the same definition of a concept, `get_scan` names what an annotation is linked to,
`search_documents` gives the page of each document type, and the tags of a text name what a word
is linked to by its key (`thesaurus:<id>`, `person:<id>`), which is the end of the address of its
page (`src/globalise/referenceContext.ts`; `recordPage` in `ids.ts` makes every such address).

**One record, one number.** The number of documents that the text links to a record or concept is
counted in one place (`src/globalise/usage.ts`), with the query that `search_documents` runs for
its id: a concept with the concepts below it. `get_record` (`corpus_usage`),
`search_reference_data` and `browse_concepts` give it as `documents_with_a_linked_mention`; a
concept also has `linked_to_this_concept_itself` and `documents_of_this_type`. The smoke run
checks that the four tools agree.

**Not in the portal: regions.** `search_documents`, `analyze_distribution`, `count_mentions` and
`map_documents` take `region` = `{within: <place>}`, `{bbox: {south, west, north, east}}` or
`{near: <place or "lat,lon">, radius_km}` (combined criteria are intersected), and the query language
has `within:<place>`. A region is expanded, from the coordinates and the hierarchy paths in the
object indices, to the place ids that occur in the text. As place of writing
(`region_applies_to: "place_of_writing"`) it is the settlements whose place is in the region, and
the search link has those settlements. The place graph is loaded once and cached for 6 hours
(`src/globalise/places.ts`): after a rebuild of the object indices, restart the server.

The object indices (`person-objects`, `place-objects`, `ship-objects`, `organization-objects`,
`polity-objects`, `thesaurus-objects`, `conversion-objects`) share one shape, described in
`src/globalise/records.ts`: keys are `<kind>:<id>`, and places and classifications are paths with a
`.tree` subfield, so a place or concept matches everything below it.

**Request size.** The search server takes 1 MB (it took 10 KB from 9 to 11 December 2026; what was
built for that is gone). Bodies over 4 KB are sent gzipped, and a body that is still too large is
not sent but fails with a message (`GLOBALISE_MAX_REQUEST_BYTES`). An answer that a part of the
index did not give (`_shards.failed`), or that the search server stopped after its time limit
(`timed_out`), is an error, not a result, and is not kept in the cache.

**When something fails or is slow.** The documents of a search, the record of `get_record` and the
page of `get_scan` are the answer; what is added to them from another request (mentions and places
per document, the labels of document types, the scans of translation snippets, the names and
counts of the index, the annotations, the document of a scan) is left out when that request fails,
and the answer names it (`left_out`, `not_added`, `annotations_not_read`, `document_note`). Spelling
variants that kweepeer does not give in 5 seconds are left out with a note. Every request has a
time limit, also the wait for a free slot, and a tool call answers within 90 seconds.

The server also exposes the documentation as MCP resources (`globalise://docs/…`) and a
`research_question` prompt.

**Transparency.** Every tool response includes a `provenance` block: the endpoints queried, the
dated index version (e.g. `annotated-documents.2026.12.10`) and the caveats that apply to that
particular query, such as "a search by id finds only the mentions that the text links to that record". Responses also include a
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
  ``[🔎 `(` 👤 person: **Hendrick Swaardecroon** `event:Arriving)~10`](https://globalise.nl/search?q=…)``.

The link is the query tree of the search written out (`toParts` in `query.ts`), so it is the query
as it was searched, with every id as a pill: `@{field|<kind>:<id>|label}`, each part
percent-encoded, as the portal writes them. The assistant is told to put this link in its "Research
strategy" section unchanged. A region is left out of the link and listed in `not_in_link`;
`differences` says whether the plain words were searched as written (the portal adds their spelling
variants) or with their variants. See
`src/globalise/portalSearch.ts`.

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
pnpm test            # unit tests: every field and parameter as a compiled query, the parser, the limits
pnpm typecheck
pnpm smoke           # 90 calls of every tool against the live services, each with a check; one record,
                     # one number; one link of every kind opened; the size of the answers
pnpm parity          # the search against the portal's own parser, compiler and manual (see above)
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
  globalise/           domain logic: ids & links, ES client, the query language of the portal
                       (documentFields.ts, query.ts, compile.ts, lookup.ts), annotated-text
                       parsing, Linked Art summaries, scan/IIIF/annotation access, object-index
                       helpers (records.ts), the count of linked documents (usage.ts), links to
                       globalise.nl/search (portalSearch.ts), translations
  util/                fetch with timeout + cache + concurrency cap, LRU cache, rate limiter
scripts/               smoke.ts (live check of every tool), parity.ts (against the portal)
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
  - an upstream concurrency cap per instance (`GLOBALISE_MAX_CONCURRENT_UPSTREAM`, default 8), with
    a limit on the wait for a slot (`GLOBALISE_MAX_QUEUE_MS`, 20 s);
  - a response cache (15 min) with a budget of characters of answers and requests
    (`GLOBALISE_CACHE_CHARS`, 50 million: some hundreds of MB of memory);
  - time limits: the search server stops a search after 20 s (`GLOBALISE_SEARCH_TIMEOUT_MS`), a
    request is given up after 30 s, a tool call answers within 90 s (`GLOBALISE_TOOL_TIMEOUT_MS`)
    and no request is sent any more for a call that was stopped;
  - limits on a query: 2,000 characters, 30 wildcards or regular expressions, brackets 20 deep, 50
    lookups, no wildcard or regular expression of signs alone;
  - page-size and result-window limits;
  - a per-client rate limit that counts every tool call, also in a list of JSON-RPC messages
    (`GLOBALISE_RATE_LIMIT_PER_MINUTE`, default 60). The client is the address that the reverse
    proxy adds to `X-Forwarded-For`: set `GLOBALISE_TRUSTED_PROXIES` to the number of proxies in
    front of the server that add one (default 1; 0 without a proxy). What stands before those
    addresses was sent by the client and is not trusted.
- **No login, so input is checked.** An id is letters, digits and `_ . + -` only (it becomes part
  of the address of a record, which the id service redirects to the object store); a name with a
  wildcard is searched as values, never as a query string; the body of a request is read to 1 MB.
- **What leaves the server.** Requests go to `search.globalise.nl`, to `id.globalise.nl` (which
  redirects to the object store at SURF) and, only with `spelling_variants`, the plain words of a
  query to `kweepeer.globalise.nl`. One request goes outside Globalise: the image of a scan
  (`get_scan` with `image`) is fetched from the IIIF server of the Nationaal Archief
  (`service.archief.nl`), as is every tile of the scan viewer app, by the user's own client.
  Nothing about a user or a query is logged or sent anywhere else.
- **Recommended at the edge:** Traefik `rateLimit` and `inFlightReq` middlewares on the MCP route,
  and ideally a separate ES proxy route or user for MCP traffic, so it can be throttled
  independently.
- `search.globalise.nl` is publicly reachable already, so the MCP adds no new exposure. It does make
  heavy querying much easier, though.

Configuration (environment variables; `src/config.ts` and `src/http.ts`): `GLOBALISE_SEARCH_BASE`,
`GLOBALISE_DOCUMENTS_INDEX`, `GLOBALISE_DATA_BASE`, `GLOBALISE_PORTAL_BASE`, `GLOBALISE_KWEEPEER_BASE`,
`GLOBALISE_WEBSITE_BASE`, `GLOBALISE_USER_AGENT`; `GLOBALISE_REQUEST_TIMEOUT_MS`,
`GLOBALISE_SEARCH_TIMEOUT_MS`, `GLOBALISE_TOOL_TIMEOUT_MS`, `GLOBALISE_MAX_CONCURRENT_UPSTREAM`,
`GLOBALISE_MAX_QUEUE_MS`, `GLOBALISE_MAX_REQUEST_BYTES`, `GLOBALISE_MAX_RECORD_BYTES`,
`GLOBALISE_CACHE_ENTRIES`, `GLOBALISE_CACHE_CHARS`, `GLOBALISE_CACHE_TTL_MS`;
`GLOBALISE_RATE_LIMIT_PER_MINUTE`, `GLOBALISE_TRUSTED_PROXIES`, `PORT`, `HOST`, `MCP_PATH`.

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
- Documents index of 10 December 2026: 26,499 documents link *Macassar* to `place:GLOB_819`, whose
  record in `place-objects` is *Hazenspruit*; the index before linked these mentions to
  `GLOB2_E_19` (29,992 documents) and to `GLOB_189`, Makassar (11,426; now 513). The other most
  linked places agree with their records. Until it was written again (13–17 December 2026)
  organisations were linked in 3% of the documents; since then in 73%, but 195 of the 270
  organisations nowhere, and polities in under 1% (32 of 277; the portal's DECISIONS.md 417 and
  454): those are searched by name.
- The record of a very long document is larger than this server reads (25 MB): 28 MB for
  NL-HaNA_1.04.02_7619_0023-0938 (916 scans), 36 MB for NL-HaNA_1.04.02_9032_1397-4222. The
  translations of its pages are in that record, so `get_document`, `get_scan` and the translation
  snippets of a search say that they could not be read.
- The sources of a person record are often scans of other series of archive 1.04.02 (the pay
  ledgers: `nl-hana_1.04.02_6616_0299.jpg`), which Globalise does not have: no viewer link.
- The descriptions of a concept in `thesaurus-objects` have no language (the record of the concept
  has): the definitions are read from the records.
- Object indices, December 2026 build (also in DECISIONS.md 268–269 of the experimental portal):
  some ways write a place id in small letters (`place:glob_77` for `GLOB_77`; read as the record
  here); a few levels have no record; most persons are linked only to "Asia" (`GLOB2_903`) and to a
  GeoNames place of origin, so person counts for Asian places are small.

## Roadmap

- Back to the alias `documents` once it points at an index with this structure.
- Drop `src/data/settlementPlaces.ts` when an index fills `settlementId`.
- Publish to npm.
