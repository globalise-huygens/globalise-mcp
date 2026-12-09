// Background knowledge the model needs to use the tools well and to report honestly.
// Served as MCP resources and through the globalise_about tool (not every client shows resources).
//
// The Globalise website is the source of truth for what the data is, how it was made and what its
// limitations are. This file summarises it for the model and links to the pages, so the model can
// point users to them. When the website changes, update this file to match; do not let the two
// drift apart. Statements about the current state of the search indices (fields, coverage, known
// gaps) are this server's own and are marked as such.

import { config } from './config.ts';

// Pages of the Globalise website, relative to config.websiteBase.
// TODO: the website is not live yet; these are the source files on GitHub. When it goes live, set
// GLOBALISE_WEBSITE_BASE (or the default in config.ts) and replace these paths with the live URLs.
const PAGES = {
  overview: 'research-responsibly/data/overview.md',
  production: 'research-responsibly/data/production.md',
  technical: 'research-responsibly/data/technical-documentation.md',
  dataModel: 'research-responsibly/data/data-model.md',
  referenceData: 'research-responsibly/data/reference-data.md',
  access: 'research-responsibly/data/access.md',
  biasAndLimitations: 'research-responsibly/ethics/bias-and-limitations.md',
  colonialContext: 'research-responsibly/ethics/colonial-context.md',
  responsibleUse: 'research-responsibly/ethics/responsible-use.md',
  vocArchivesGuide: 'research-responsibly/voc-archives-guide.md',
  aiAssistant: 'learn-get-started/ai-assistant.md',
  citation: 'learn-get-started/citation.md',
} as const;

const page = (key: keyof typeof PAGES, anchor?: string): string =>
  `${config.websiteBase}/${PAGES[key]}${anchor ? `#${anchor}` : ''}`;

export const OVERVIEW = `# Globalise: what this server gives access to

Globalise (https://globalise.nl, Huygens Institute) makes part of the archives of the Dutch East
India Company (VOC) searchable: the "Overgekomen Brieven en Papieren" (OBP; in English the Copied
Letters series) in archive 1.04.02 of the Nationaal Archief in The Hague. That is about 6,900
inventory numbers and 4.8 million pages, mostly from roughly 1605 to 1794. The pages are available
as automatic transcriptions (handwritten text recognition, HTR), with entities and events recognised
by language models, grouped into documents, and linked to curated reference data (persons, places,
ships, organisations, polities, a thesaurus). It is not the whole VOC archive: see "limitations".

The research portal (scan and transcription viewer, object cards) is at ${config.portalBase}.
The search indices behind this server are work in progress; fields are being added.

## Tools
- search_documents: full-text + structured search in the annotated transcriptions, and in the
  English machine translation with translation:( … ) (snippets of both, each translation snippet
  with its scan); filters for date, place of writing, language, document type, inventory.
- analyze_distribution: how a result set is spread over time, settlements, languages, places mentioned,
  document types, professions and archive series, compared with the whole corpus (to correct for coverage bias).
- count_mentions: how often the search terms occur in total (not how many documents), with the
  spellings matched, mentions per decade normalised by corpus size, and the top documents.
- corpus_statistics: live overview figures of the whole dataset (documents, scans, reference records,
  tagged and linked annotations, languages, places of writing, translations), the kinds of tokens
  in the annotated text (annotation_tokens), and what cannot be counted yet.
- search_reference_data: find persons, places, ships, organisations, polities, thesaurus concepts
  and currency/unit conversions, by name and/or by classification, place (records linked to a
  place or anything within it) and period.
- explore_places: the geography of the place records: a place's coordinates, what it is part of,
  what it contains, what overlaps it and what lies near it; or every place in a region (a place to
  look inside, a bounding box, or a radius), with document counts.
- map_documents: puts a search on a map: documents per place mentioned (with coordinates and rates
  per 1000), or per place of writing (points="places_of_writing"), the region outline; opens an interactive globe/map in clients that support MCP Apps.
  search_documents also lists the linked places of each document (with coordinates).
- Geographic filters: search_documents, analyze_distribution and count_mentions take a region
  (within a place, a bbox, or near a place/point with radius_km); the query language has within:.
- browse_concepts: the thesaurus as a tree (vocabularies → concepts → narrower concepts), with how
  often each concept is used for persons and documents.
- analyze_persons: count person records by occupation, status, identity, relation, place or decade,
  with filters (concepts, places, period, name), drill-down and cross-tabulation (e.g. occupations
  of persons linked to a region, or a military occupation by decade).
- get_record: the full reference record (or document metadata) for any Globalise id/URI.
- get_document: a document's metadata, text (paged), tagged entities and scan list; locate_quote
  finds a passage and gives a viewer link that opens the document at it; translation="pages" adds
  the English machine translation of its pages.
- get_scan: one page: transcription, English machine translation (when there is one), annotations
  (each with a viewer link that highlights that mention), IIIF image (optionally the image itself,
  or a crop around a quoted passage) and a viewer link. Use this to verify claims against the
  original.
- Every search tool also returns search_on_globalise_nl: the same search as a link to the search
  page of the portal, to give to the user.
- globalise_about: this documentation (topics: overview, data_model, limitations, query_syntax, workflow).

## Documentation for the user
The Globalise website explains the data in full. Point the user to these pages when a limitation
matters for their question, and whenever they want to know more:
- Using Globalise with an AI assistant (how to check your answers): ${page('aiAssistant')}
- Bias & limitations: ${page('biasAndLimitations')}
- What's in the data: ${page('overview')}
- How the data was produced: ${page('production')}
- Colonial context (terminology, perspective): ${page('colonialContext')}
- Responsible use: ${page('responsibleUse')}
- Guide to the VOC archives (what is and is not covered): ${page('vocArchivesGuide')}
- Technical documentation (models, code, evaluation): ${page('technical')}
- Citation guide: ${page('citation')}
`;

export const DATA_MODEL = `# Data model: how Globalise objects relate

ARCHIVE (NL-HaNA 1.04.02, VOC)
 └─ INVENTORY (e.g. 1968) = usually one bound volume = one IIIF Manifest
     │  <data>/inventory:1968.manifest  (scans, table of contents as IIIF Ranges)
     └─ SCAN (e.g. NL-HaNA_1.04.02_1968_0347) = one page image = IIIF Canvas
         │  <data>/canvas:NL-HaNA_1.04.02_1968_0347
         │  annotation pages per scan:
         │   - annotations:transcriptions:<scan>  page text (normalised + diplomatic HTR), lines, words with polygons
         │   - annotations:entities:<scan>        named-entity annotations (NER)
         │   - annotations:events:<scan>          event annotations (e.g. Move, Payment, Attack)
         │  image: IIIF Image API at the Nationaal Archief (service.archief.nl)
         └─ DOCUMENT (e.g. NL-HaNA_1.04.02_1968_0347-0350) = a run of consecutive scans
             <data>/document:<id>  Linked Art record: title, date, place of writing, document type
             Indexed (${config.documentsIndex}) with annotatedText, the English machine translation
             of the whole document (translation), title, dateBegin/dateEnd, settlement (place of
             writing by name; "Batavia,Surat" for a document sent from two), language (ISO 639-3
             codes, a document can have several), inventoryNumber, archive hierarchy (eadIdPaths),
             document types (documentTypeIdPaths, for most documents). professionIdPaths is empty.

TEXT ANNOTATIONS (inside annotatedText): tokens on every tagged WORD
 - ner:<type> for things: Person, Place, Group, HumanMadeObject (ships, objects), PersistentItem,
   Dimension (quantities/money), TimeSpan (dates). event:<type> for the 28 event/state types (Voyage,
   Move, Payment, Attack, CorrespondenceEvent, PhysicalLocativeStatus, SocialRelationStatus, ...),
   an earlier version of the event ontology, grouped in its seven categories (Movement & transport;
   Possession, trade, finances; Communication & meetings; Relations, employment, leadership;
   Coercion, control, punishment; Conflict & violence; Improvement & deterioration). Not yet the 75
   event classes of the typology, nor the 15 entity classes (commodity, ship type, ...): those are in
   the annotation pages of the scans only. A newer index is announced with more tokens per word;
   corpus_statistics with annotation_tokens=true lists what the text has now.
 - Every word of a name carries the tokens itself ("[Kaap](ner:Place) [de](ner:Place) ..."): where
   a name starts and ends is not recorded. The tools join neighbouring words with the same tags
   into one mention, so two names of the same kind written right after each other become one.
 - Entity types describe the form of the words, not what they refer to: a place name is tagged as
   a place even when, in context, it stands for a ruler or a state.
 - placeId → PLACE record (place-objects). Most place mentions carry a link (corpus_statistics gives
   the current figures), but links are automatic: adjectives ("Portugese") and misread words can be
   linked, and the linked record is not always the intended place.
 - personId → a THESAURUS concept for the person's ROLE/PROFESSION at that spot (e.g. koopman),
   NOT a person record. Named persons, ships, organisations and polities are NOT linked by id in
   the text yet; they can only be found by matching their recorded spellings.

REFERENCE DATA (each has a persistent URI <data>/<kind>:<id> resolving to JSON-LD; each kind has
an object index: person-objects, place-objects, ship-objects, organization-objects, polity-objects,
thesaurus-objects, conversion-objects)
 Every object index has per record: label (preferred label), title (all names), dates (dateBegin/
 dateEnd), place (the places of the record) and its classifications. Places and classifications
 are stored as PATHS from broad to narrow ("Maluku › Ambon › Hila", "occupations › maritime
 occupations › ship's officers › steward"), so a search for a place or concept also finds the
 records at anything below it, and counts can be made at any level of the hierarchy.
 - person:Person_…   names (all spellings); occupation, status, identity, relation (thesaurus
                     paths); places of birth, death, residence (often place of origin in Europe,
                     linked to GeoNames) or service; dates (birth, death, start and end of a status
                     such as a contract); polity. Record: events, sources (often a scan).
 - place:GLOB2_…     names, types, coordinates (one point, no boundaries), modern country, and the
                     places it is related to (falls within, contains, overlaps). See PLACES below.
 - group:ORG_…       organisations (e.g. ORG_1 = the VOC), with type, place and dates.
 - polity:Polity_…   polities (states, kingdoms), with type, rulers, dynasties, place and dates.
 - ship:…_ship…      ships from several sources (gzm_ship…, DAS_ship…, bgb_ship…, …), with type,
                     owners, voyages (departure and arrival places) and dates.
 - conversion:CU_…   currency and unit conversions: units, commodities, place and date of a rate.
 - thesaurus:<uuid>  SKOS concepts: occupations, ranks, statuses, identities, document types,
                     commodities, ...; every path from a top concept to the concept (a concept can
                     be under several broader concepts, and a path can cross vocabularies); Dutch +
                     English labels.

PLACES: HOW THEY RELATE (explore_places shows all of this for one place or region)
 - part of: Calicut (GLOB2_1010) → Kerala (NEW_ADMIN_1076). Chains can be several levels deep
   (fort → kingdom → kingdom). Only part of the places have a parent; the hierarchy mixes
   historical units (kingdoms, Company territories) with modern administrative regions. "Part of"
   is read from the paths in the object indices.
 - NEW_ADMIN_… are modern administrative regions (Kerala, Tamil Nadu, Maluku, ...). They have a
   record with a label but no coordinates and are never linked in the text; they are good regions to
   search within (region={"within": "NEW_ADMIN_1076"} or within:"Kerala").
 - overlaps: one name, several records for its senses, e.g. Kozhikode the city (GLOB2_1010), the
   kingdom (GLOB2_1010_HUM_1) and the Company settlement (GLOB2_1010_HUM_2). The text nearly
   always links mentions to the base id (no _HUM_/_GEO_ suffix), while the political hierarchy is
   often recorded on the _HUM_ senses. That is why region "within" follows overlaps by default.
 - Linked in the text: only part of the place records are ever linked to a mention
   (corpus_statistics place_records gives the current figures). GAVOC atlas places
   (GLOB_GAVOC_…), NR_… records and most _HUM_/_GEO_ senses are not linked; they still help to
   define regions.
 - A region (within / bbox / near + radius_km) is expanded to the place records inside it and
   matched as "the text mentions any of these place ids". Coordinates are points, so a box or
   radius includes a kingdom or island only if its single point falls inside.

PORTAL LINKS (tools return them as viewer_url; do not build them yourself)
 - Scan:        ${config.portalBase}/hdl:20.500.14722/inventory:<inventory>/<page>
                (e.g. scan NL-HaNA_1.04.02_1053_0002 → inventory:1053/0002).
                With ?annotation=<annotation id> the viewer highlights that mention on the scan
                (get_scan gives such a link for every annotation).
 - Document:    ${config.portalBase}/hdl:20.500.14722/inventory:<inventory>/<first page>-<last page>
                With ?q=…&snippet=… (search_documents, get_document locate_quote) the viewer
                highlights the hits of q, finds the snippet in the document's text and opens the
                scan of the hit in it, which the portal places with its own offset data.
 - Translation: a scan link with ?view=translation opens the scan with the English machine
                translation of the page next to it.
 - Search:      ${config.portalBase}/search?q=<query>[&tab=persons|places|ships|…]. A picked place,
                person or concept is a pill, written @{field|<kind>:<id>|label} with each part
                percent-encoded (e.g. @{profession|thesaurus%3Aa9c41960-…|ship%20carpenter}).
                Every search tool returns its search as search_on_globalise_nl (url, query, markdown).
 - Object card: ${config.portalBase}/object-card/?uri=<record uri>
 (<data> = ${config.dataBase})

More:
- What's in the data: ${page('overview')}
- Data model & ontologies: ${page('dataModel')}
`;

export const LIMITATIONS = `# Source criticism, bias and limitations

This summarises the Globalise website page "Bias & limitations" (${page('biasAndLimitations')}),
which is the authoritative version. Tell the user about the limitations that affect their question,
in your answer, not only when asked, and link them to that page and to "Using Globalise with an AI
assistant" (${page('aiAssistant', 'checking-the-answers')}).

## The archive itself
- It is the VOC's own record: events, people and societies as the Company saw them. People outside
  the Company mostly appear when they mattered to it, often unnamed or under names given by clerks.
  Silence in the archive is not absence in history.
- Most archives kept at the Company's settlements have been lost. The OBP consists largely of copies
  sent to the Netherlands.
- Coverage is partial: only the OBP in 1.04.02, not the whole VOC archive. Not included are, among
  other things, the resolutions of the Company's directors, the correspondence sent from the Dutch
  Republic to Asia, and VOC archives held elsewhere in the world. See the guide to the VOC archives:
  ${page('vocArchivesGuide')}
- Coverage is uneven over time and space: Batavia and a few major settlements dominate; some years,
  regions and document types are thinly represented. Raw counts therefore mostly reflect what was
  kept and digitised. Use analyze_distribution, which normalises against the corpus.
- Written, digitised and searchable sources such as these are easily given more weight than other
  ways of recording the past and than other archives from the Indian Ocean world.
- The texts use historical terminology that is offensive today (e.g. on slavery and ethnicity).
  Quote faithfully but give context. See Colonial context: ${page('colonialContext')}

## Languages and scripts
- Almost 97% of pages are in Dutch only; about 13,000 pages contain another language, mostly French,
  English or Latin, a few hundred an Asian language (mostly Malay and Sinhala).
- The text recognition cannot read non-Latin scripts: pages in e.g. Chinese, Persian or Sinhala
  script appear as strings of seemingly random characters and cannot be searched for their content.
- Languages were identified automatically per page and cautiously, so non-Dutch pages are
  undercounted. Language is not a search field in this server.

## Transcriptions
- All transcriptions are automatic (HTR) and uncorrected. Expect misread characters, split/merged
  words, missing lines, and errors in numbers. A misread word cannot be found by its correct
  spelling, and errors carry through to every later step (entities, events, linking).
- Early-modern Dutch spelling varies heavily and uses many abbreviations (Comp:s = Compagnies,
  d:o = dito, ult:mo = ultimo, p:r = per, ƒ = guilders).
- Absence of a search hit is weak evidence: try spelling variants, wildcards (*) and fuzzy (~)
  before concluding something is not in the corpus.
- Always verify quotations and numbers on the scan (get_scan with include_image / quote).

## Documents
- The volumes were not originally divided into documents in a machine-readable way. Globalise
  reconstructed document boundaries with a segmentation model, guided by historical indexes where
  these exist. Boundaries can be wrong: a document may start or end on the wrong scan, or two
  documents may be merged or one split. The model is much less reliable in volumes without an index,
  mostly of the Zeeland Chamber (inventory numbers 9180–10405 and 10436–11024).
- Titles without square brackets come from the existing indexes, which follow the VOC's own tables
  of contents: they reflect the Company's perspective (what it thought a document was about, whom it
  named) and can cover a letter together with its enclosures. Titles in square brackets were not
  given by the VOC; most were inferred by the project and give only type, place and date.
- Inferred titles, dates and places can be wrong. Research that counts documents per type, place or
  year should treat these fields critically.
- Current index (this server): the index does not yet contain the final segmentation described on
  the website. Titles like "[Unknown document, Bengal]" mean no match with an index entry. Dates can
  be year-level approximations (e.g. 1764-01-01). The settlement field is empty for about a third of
  the documents.
- More: How the data was produced, section 3: ${page('production', '3-identifying-documents')}

## Entities and events
- Entities and events are recognised automatically by language models; only part was checked by
  hand. They contain errors in both directions: wrong types, missed mentions, spurious tags. Do not
  present a tag as an established fact.
- Event detection was one of the hardest tasks: events are described in many ways and often only
  implied. Treat event tags with particular care.
- Current index (this server): most place mentions are linked to a place record (placeId), but the
  linking is automatic: demonyms/adjectives and HTR misreadings are linked too, and a link can point
  to the wrong place. Check links on the scan before relying on them.
  Person mentions carry a role concept (personId), not the identity of the person. Named persons,
  ships, organisations and polities are matched by spelling only: homonyms (e.g. ships named after
  common words, or several ships with the same name) produce false hits, unrecorded spellings
  produce misses. The "corpus mentions" annotation collections attached to reference records are
  incomplete; prefer search_documents with the entity id for coverage.

## Places and regions (current index, this server)
- Place coordinates are single points, sometimes approximate (the record says how certain); there
  are no boundaries. A region defined by a box or radius therefore includes or excludes a large
  unit (island, kingdom, coast) depending on where its one point lies. Some places have no
  coordinates at all and never fall inside a box or radius (explore_places reports how many).
- "Part of" relations exist for only part of the places and mix historical and modern units; a
  region "within" a place misses places that were not assigned to it. For complete coverage of an
  area, compare within with a bbox or radius.
- Following overlapping places (other senses of a name) can widen a region: within Calicut
  includes the kingdom of Calicut and so the places of that kingdom. query_interpretation lists
  the overlaps followed; switch it off with follow_overlaps=false.
- Region searches find mentions linked to a place id; unlinked and mislinked mentions are missed,
  and "Malabar" or "Ceylon" may be linked where the text means the people or the government.

## Reference data
- Compiled and checked by historians from many sources (existing VOC databases, literature, the
  transcriptions themselves). Curated, but not neutral: built mostly from colonial sources in Dutch
  and English, so colonial names and categories are recorded more fully than local ones.
- Each record cites its sources; check them. Records may be undisambiguated (the record says so) or
  merge several historical individuals or ships.
- The project prioritised political and economic subjects; other domains are covered less.
- The thesaurus mixes Dutch historical terms and modern categories; hierarchy levels group
  concepts for search, not as a historical claim.
- More: ${page('referenceData')}

## Search mechanics
- search_documents and analyze_distribution count documents; count_mentions counts occurrences.
  Report which one a figure is. Mention totals are dominated by long registers and lists (one
  muster roll can mention "soldaat" hundreds of times), so give per-document figures and the top
  documents alongside totals. Above a threshold (default 500 documents) mention totals are
  estimates from a random sample, reported with a 95% interval.
- Document totals above 10,000 are exact only when requested; paging stops at 10,000 hits.
- Relevance ranking is lexical (BM25), not semantic. The English translations are machine
  translations by a language model from the machine transcription, unchecked. They can be searched
  with translation:( … ), as written (no stemming: pepper does not find peppers), and the snippets
  of a long translation are marked only in its first million characters. A hit in the translation
  is not a reading of the source: find the Dutch passage and quote that. Pages without a
  translation, and any translation or summary you make yourself, are your own and unchecked: say so.
- Document-level professions are not in the current index; profession: and concept: search the
  role concepts on person words, with the concepts below the one asked for (a very large group keeps
  its most used concepts only: query_interpretation says how many were left out).
- The indices are work in progress and are rebuilt periodically; cite the index version that the
  tools report (e.g. annotated-documents.2026.12.09) together with document/scan ids.

## Interpretation, and your own role
- A search result is a fragment of a larger document, shaped by its type, author and purpose. Read
  the surrounding text before drawing conclusions.
- The data can show what was recorded, where and when; explaining how and why things happened is
  interpretation. Keep what the sources say apart from your own conclusions.
- You add a layer of your own: which searches you ran, what you read, how you summarised it. Say
  how you searched, do not fill gaps with knowledge from outside the corpus without saying so, and
  never present a quotation you have not verified on the scan.
`;

export const QUERY_SYNTAX = `# Query syntax (search_documents "query")

Free text (searched in the transcription, case-insensitive):
  peper                     a word
  "Coromandel kust"         an exact phrase
  timmer*  sl?ven           wildcards
  timmerman~1               fuzzy (edit distance 1; ~ alone = automatic)
  peper AND NOT foelie      boolean: AND (optional), OR, NOT, parentheses
  (amsterdam timmerman)~5   proximity: all items within 5 words, any order

Fields (can also be combined inside proximity groups):
  place:GLOB2_937           a place by id: every spelling tagged with that place
  place:Amster*             spelling tagged as a Place (no id; misses other spellings)
  within:NEW_ADMIN_1076     any place in a region: the place and everything recorded as part of
  within:"Kerala"           it (at any depth, following overlapping places); by id or name.
                            Boxes and radii: use the region parameter (see below).
  person:Person_100901      a named person: all recorded spellings (by name, no id in text)
  person:"Jan Pietersz"     a literal name
  ship:gzm_ship0511         a ship by record id (all names); organisation:ORG_x; polity:Polity_x
  role:koopman              a person mention tagged with this role concept (label or uuid)
  profession:<label|uuid>   a person mention tagged with this occupation or any below it
                            (profession:"military occupations": 306 concepts)
  concept:<uuid>            any use of a thesaurus concept (and those below it): role tags,
                            document types
  annotation:Payment        a tag type: Person, Place, Voyage, Attack, Payment, Dimension, ...
  annotation:Betaling       an event type by its English or Dutch label
  annotation:"Conflict & violence"   an event category: any of its event types (event: = annotation:)
  annotation:placeId:GLOB2_*         a token as the index writes it (any key, also the keys of a
                            newer index; case matters; wildcards allowed)
  documenttype:<label|uuid> e.g. documenttype:letter (narrower types included)
  title:<words>             words in the document title
  settlement:Batavia        place of writing (exact; wildcards allowed); also finds documents
                            sent from several settlements ("Batavia,Surat")
  language:French           language of the document, by English name or code (fra)
  archive:<words>           a series/section of the archive description
  inventory:1968            inventory number (wildcards allowed)
  year:1685  year:1680-1690 documents whose date range overlaps

English translation (machine translation of the whole document; no annotations):
  translation:(pepper cloves)          words in the translation (the rest of the query is
  translation:((pepper cloves)~5)      searched in the Dutch transcription); words, "phrases",
  translation:"spice trade"            wildcards, OR, NOT and ( … )~N work inside, fields do not.
  amsterdam translation:(amsterdam)    a word in both texts
  Searched as written: no stemming (pepper* for peppers). Results show translation_snippets
  with the scan each is on; quote the Dutch, not the translation.

Examples:
  (place:GLOB2_937 timmerman)~10
  annotation:Attack settlement:Ceylon year:1650-1660
  doctype:letter settlement:Ternate slav*
  translation:((pepper cloves)~5) place:GLOB2_894
  (role:slaaf "verkocht")~8
  (within:"Kerala" peper)~10      pepper near any place in Kerala

Region parameter (search_documents, analyze_distribution, count_mentions):
  region={"within": "GLOB_405"}                          inside a place (as within:)
  region={"near": "GLOB2_894", "radius_km": 50}          around a place (or "near": "-6.13,106.82")
  region={"bbox": {"south": -9, "west": 105, "north": -5, "east": 115}}   a box (Java)
  region_applies_to: "mentions" (default) | "place_of_writing" (the settlements whose place is in
                     the region) | "either"
  Check what a region contains with explore_places first; query_interpretation lists the places
  used and the overlaps followed.
`;

const RESEARCH_STRATEGY = `## Research strategy: always tell the user how you got there

Every substantive answer includes a section "Research strategy" that lets the user retrace and
repeat your route through the archives:
 - The route: which tools you called, in what order, and why (e.g. resolved "Cochin" to place
   GLOB2_… with search_reference_data → analyze_distribution by decade → search_documents →
   get_document on the top hits → get_scan to verify the quotes).
 - The exact search terms and filters of every search, verbatim as sent (query strings, entity
   ids, roles, years, settlements, inventories, document types), including the spelling variants
   you tried and the searches that found nothing or were dropped.
 - Which hits you actually read and which you only saw as snippets or counts; how many results
   there were and how many you looked at.
 - The index version the tools reported.
 - What you did not search, and searches that might change the answer.
 - For every search, a link that runs it on the Globalise search page, so the user can open it,
   check the results themselves and continue from there. The search tools return it as
   search_on_globalise_nl: put its \`markdown\` in your answer as it is (a link that shows the query
   as the search bar of the portal does, with a pill for each picked place, person or concept).
   Do not rewrite or shorten the url: a pill only works with its id. If the tool lists
   not_in_link or differences, tell the user what the link leaves out or searches differently
   (a region, for example), so that a different number on the portal does not surprise them.
`;

const TRANSPARENCY = `## Be open about what is uncertain, unclear or missing

The user must be able to see how far to trust each part of your answer. Always:
 - Say how certain each finding is, and why: read on the scan and checked; read in the machine
   transcription only; seen only in a snippet; inferred from counts; or your own interpretation.
   Use plain words ("I read this on the scan", "the transcription says, I did not check the scan",
   "this is my reading of an unclear passage").
 - Say what you could not establish, what is ambiguous (a name that may be several people, a place
   name with several candidates, an unclear word or number in the transcription, a date that is only
   a year), and what the tools reported as unresolved, approximate or capped (totals of "10000+",
   samples, truncated lists, a concept or place that was resolved by guess: check resolved /
   query_interpretation).
 - Report contradictions and weak evidence instead of smoothing them over; few hits are weak
   evidence either way, and a missing hit does not mean that something did not happen.
 - Say where automatic data shaped the result: HTR, automatic tags and place links, automatically
   reconstructed documents and dates, compiled reference data, machine translation.
 - Never present a guess, an interpolation or a reconstruction as a reading of the sources. When the
   evidence does not support an answer, say so plainly.
 - Put these points where they apply in the answer, not only in a closing list, and end with the
   limitations that affect the answer as a whole.
`;

const TRANSLATIONS = `## English translations

Pages can have an English translation (not every page does; get_scan and get_document say whether one
exists), made by a language model from the machine transcription
(get_scan returns it; get_document with translation="pages"). The viewer shows it next to the scan
(viewer_url with ?view=translation). Use it to read along and to help the user, but:
 - say that it is a machine translation (and by which model, made_by), not checked by a person;
 - quote and cite the Dutch transcription, verified on the scan, and give the translation as an aid;
 - when the translation and the Dutch differ, or a name, number or term looks wrong, follow the Dutch
   and the scan, and say so;
 - translation:( … ) in search_documents searches them (in English, words as written). Use it to
   find documents you would miss in period Dutch, then read and quote the Dutch passage
   (translation_snippets give the scan; get_scan or get_document locate_quote find the Dutch).
`;

const OWN_KNOWLEDGE = `## Your own knowledge: restricted, and always flagged

Answer from what the Globalise tools return. Do not fill gaps with your own knowledge of VOC
history, people, places, dates or numbers. Use it only where it is needed to search well (period
spellings, variants, which terms to try) or to put sources in context, and keep that minimal.
Whenever an answer contains anything that does not come from the tools (background, an
identification, a date, an interpretation, a historiographical claim), mark it explicitly as your
own knowledge, e.g. "(not from the archives: general background from my training data, unverified)",
or put it in a separate section "Not from the archives". Never present it as a finding from the
sources, and never cite a document for it. If the archives do not answer the question, say so
rather than answering from memory.
`;

export const WORKFLOW = `# Research workflow

1. Clarify the question; translate key terms into period Dutch, with spelling variants
   (e.g. peper/peeper, slaaf/slaven/slaeven, Coromandel/Choromandel/Cormandel).
2. Resolve entities first with search_reference_data (place ids, person/ship records, thesaurus
   concepts; browse_concepts shows the concept hierarchy), then search documents by id where
   possible; it is more complete than spelling. For a region rather than one place (a coast, an
   island group, a modern province, the area around a port), check it with explore_places and pass
   it as region; one place id finds only mentions linked to that exact record. For questions about groups of people as the
   Company classified them, analyze_persons counts the person records.
3. Gauge the size and shape of the evidence with analyze_distribution (documents) and
   count_mentions (occurrences); always look at corpus-normalised figures, not only raw counts.
4. Read: get_document for the text around hits (use the inline format to see tags), and follow
   linked records with get_record.
   When the user asks where something happened or wants a map or globe, use map_documents with
   the same filters (it opens an interactive map where the client supports it; otherwise draw one
   from the returned coordinates and say what the points mean).
5. Verify every quotation, name and number you report on the scan: get_scan with quote=... returns
   a crop of the passage; give the user the viewer link.
6. Report with citations: document id, scan id, date, viewer link, the index version. Keep what
   the sources say apart from your interpretation, and say how certain each finding is (see "Be open
   about what is uncertain" below).
7. Account for your research strategy (see below). When places or regions were involved (place:,
   within:, region, settlement, place ids), explain to the user from place_search_explanation
   which places and which kind of mentions were taken into account, which were not, and the
   limitations that matter for the question.
8. Answer from the archives, not from memory (see below).
9. End with the limitations that affect this answer (globalise_about topic "limitations"), and link
   the user to Bias & limitations (${page('biasAndLimitations')}) and to how to check your answer
   (${page('aiAssistant', 'checking-the-answers')}).

${RESEARCH_STRATEGY}
${TRANSPARENCY}
${TRANSLATIONS}
${OWN_KNOWLEDGE}`;

export const TOPICS = {
  overview: OVERVIEW,
  data_model: DATA_MODEL,
  limitations: LIMITATIONS,
  query_syntax: QUERY_SYNTAX,
  workflow: WORKFLOW,
} as const;

export type Topic = keyof typeof TOPICS;

export const SERVER_INSTRUCTIONS = `This server gives access to Globalise: about 4.8 million pages of the VOC (Dutch East India
Company) archives, mostly 1605–1794, as uncorrected machine transcriptions with automatic annotations,
reconstructed documents and curated reference data. The texts are early-modern Dutch with heavy
spelling variation and HTR errors. Before substantive research, read globalise_about (topics
data_model and limitations). Resolve entities to ids before searching, use analyze_distribution to
judge coverage, verify quotes and numbers with get_scan, and always cite document/scan ids, viewer
links and the index version. When you show or cite a scan, point the user to its Globalise viewer link
(viewer_url), which shows the scan with its transcription, annotations and translation; prefer it
over a bare image or the in-chat scan viewer. In every substantive answer, include a "Research strategy"
section: the route you took through the archives (which tools, in what order, why) and the exact search
terms, ids and filters you used, verbatim, including variants and searches that found nothing, and for
each search the markdown link from the tool's search_on_globalise_nl, unchanged, so the user can run it
on globalise.nl (say what not_in_link and differences list). Be open about uncertainty throughout: say
how certain each finding is and why (checked on the scan, transcription only, snippet, count, your
interpretation), what is ambiguous, unclear or could not be established, and what tools reported as
guessed, capped or unresolved; never present a guess as a reading of the sources. English translations
(get_scan, get_document) are unchecked machine translations by a language model: say so, quote the Dutch;
they can be searched with translation:( … ), but a hit there is not a reading of the source. Answer from
what the tools return, not from your own knowledge: use that only to search well or give minimal context,
and whenever you do, mark it explicitly as not coming from the archives (e.g. a separate "Not from the
archives" section); if the archives do not answer the question, say so. Whenever a search involves places or regions, tell the user which places and mentions it took into account and which it did not, and the place-data limitations, from the tool's place_search_explanation. In every substantive answer, state the limitations that apply
(automatic transcription and annotation, the Company's perspective, partial and uneven coverage) and
link the user to Bias & limitations (${page('biasAndLimitations')}) and to how to check your answers
(${page('aiAssistant', 'checking-the-answers')}). In your first answer of a conversation that uses this
server, include this content warning: "The Dutch East India Company archives (and consequently their transcriptions) and
its document descriptions bear harmful and discriminatory language. They also record a wide range of
events, intentions and perspectives that are violent and can cause distress."`;
