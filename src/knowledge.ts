// Background knowledge the model needs to use the tools well and to report honestly.
// Served as MCP resources and through the globalise_about tool (not every client shows resources).
//
// The Globalise website is the source of truth for what the data is, how it was made and what its
// limitations are. This file summarises it for the model and links to the pages, so the model can
// point users to them. When the website changes, update this file to match; do not let the two
// drift apart. Statements about the current state of the search indices (fields, coverage, known
// gaps) are this server's own and are marked as such.

import { config } from './config.ts';
import { EVENT_CATEGORIES, EVENT_TYPES } from './globalise/documentFields.ts';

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

const OVERVIEW = `# Globalise: what this server gives access to

Globalise (https://globalise.nl, Huygens Institute) makes part of the archives of the Dutch East
India Company (VOC) searchable: the "Overgekomen Brieven en Papieren" (OBP; in English the Copied
Letters series) in archive 1.04.02 of the Nationaal Archief in The Hague. That is about 6,900
inventory numbers and 4.8 million pages, mostly from roughly 1605 to 1794. The pages are available
as automatic transcriptions (handwritten text recognition, HTR), with entities and events recognised
by language models, grouped into documents, and linked to curated reference data (persons, places,
ships, organisations, polities, a thesaurus). It is not the whole VOC archive: see "limitations".

The research portal (scan and transcription viewer, object cards) is at ${config.portalBase}.
The tools say which index they searched (${config.documentsIndex} for the documents); cite it.

## Tools
- search_documents: full-text + structured search in the annotated transcriptions, with the query
  language of the search page of the portal: persons, places, ships, organisations and polities by
  id (the mentions linked to that record) or by name, occupations, commodities and other thesaurus
  concepts, events, words near each other; and in the English machine translation with
  translation:( … ) (snippets of both, each translation snippet with its scan); filters for date,
  place of writing, language, document type, inventory.
- analyze_distribution: how a result set is spread over time, settlements, languages, places mentioned,
  document types and archive series, compared with the whole corpus (to correct for coverage bias).
- count_mentions: how often the search terms occur in total (not how many documents), with the
  spellings matched, mentions per decade normalised by corpus size, and the top documents.
- corpus_statistics: live overview figures of the whole dataset (documents, scans, reference records,
  tagged and linked mentions, languages, places of writing, translations), optionally documents per
  class of what is tagged and per event class, and what cannot be counted yet.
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
- get_record: the full reference record (or document metadata) for any Globalise id/URI, with
  its page on the portal (object_card_url) and how many documents are linked to it.
- One record, one number: documents_with_a_linked_mention is the number of documents that
  search_documents finds for the id of a record or concept (a concept with the concepts below
  it); get_record, search_reference_data and browse_concepts give that same number.
- get_document: a document's metadata, text (paged), tagged entities and scan list; locate_quote
  finds a passage and gives a viewer link that opens the document at it; translation="pages" adds
  the English machine translation of its pages.
- get_scan: one page: transcription, English machine translation (when there is one), annotations
  (each with a viewer link that highlights that mention), IIIF image (optionally the image itself,
  or a crop around a quoted passage) and a viewer link. Use this to verify claims against the
  original.
- Every search tool also returns search_on_globalise_nl: the same search as a link to the search
  page of the portal, to give to the user.
- Reference data as context: the search tools return reference_data, what Globalise records about
  the persons, places, ships, organisations, polities and concepts of a search (the definition of
  a concept with its source, names, dates, types), each with object_card_url: the page where the
  user reads the rest. Use it to explain, and link to it.
- Two choices are the user's: match_records (a record by the links of Globalise only, or by its
  names as well) and spelling_variants (plain words as written, or with their spelling variants
  as the portal searches them). The answers say what each finds.
- An answer says what it could not add: left_out, not_added, not_counted (a side request that
  failed or took too long, a document too large to count in). Pass that on; the rest stands.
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

const DATA_MODEL = `# Data model: how Globalise objects relate

CATALOG: <data>/catalog.json lists every file that lists the data: paged indexes of all records of
 each kind (person:index/page-1.json, document:index/page-1.json, …), the IIIF Collection of all
 inventory manifests (<data>/inventory:collection) and the archive hierarchy (<data>/inventory:set).

ARCHIVE (NL-HaNA 1.04.02, VOC)
 │  <data>/inventory:set  the parts and series of the archive down to each inventory; an inventory
 │  can be in more than one series (get_record on an inventory gives its places, as archive)
 └─ INVENTORY (e.g. 1968) = usually one bound volume = one IIIF Manifest
     │  <data>/inventory:1968.manifest  (scans, table of contents as IIIF Ranges: one top-level
     │  Range per document of the index, with the same id)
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
             document types (documentTypeIdPaths, for most documents).

TEXT ANNOTATIONS (inside annotatedText): every tagged WORD says what it is, and what it is linked to
 - The class of a thing (15 classes), with the field that searches it:
     per_name   the name of a person                 person:
     prf        an occupation, rank or title         profession:
     per_attr   another attribute of a person (form of address, gender, family relationship)  attribute:
     eth_rel    an ethno-religious appellation (the Company's terms, not people's own)        identity:
     status     a civic status (vrijburger, slaaf)   status:
     loc_name   the name of a place                  place:
     loc_adj    a word derived from a place name (Javaan, Engels, Bataviase)                 origin:
     org        an organisation (polities are tagged as organisations or places)            organisation:
     ship       the name of a ship                   ship:
     ship_type  a type of ship                       shiptype:
     cmty_name, cmty_qual  a commodity, a quality of it (witte, rouwe)                       commodity:
     cmty_quant a quantity of a commodity, doc a document that is mentioned (document:), date a date
   Each class belongs to one of seven broad types (Person, Place, Group, HumanMadeObject,
   PersistentItem, Dimension, TimeSpan).
 - Links: where the data knows what a word refers to, the word carries the id of a RECORD
   (place → place-objects, person → person-objects, ship, group = organisation, polity) or of a
   THESAURUS concept (occupations, statuses, commodities, ship types, document kinds, ...). A search
   by id finds exactly these linked words, in any spelling. How much is linked differs: nearly every
   document has a linked place, about three in four a linked person and as many a linked
   organisation, one in four a linked ship, under one in a hundred a linked polity. The large
   organisations are linked well (the Company, the Heren XVII, the chambers, the councils in
   Batavia), but about three in four organisations are linked nowhere, and fewer than half of the
   words tagged as an organisation are linked to one. Polities are rarely linked: about one in
   nine, in few documents. corpus_statistics gives the current figures; search_reference_data and
   get_record give the number of documents per record (0: linked nowhere, search it by name).
 - Events: a word that expresses an event carries its class in the event ontology (75 classes: 57
   dynamic events such as Arriving, Buying, Attacking, and 18 static ones such as Being at a place,
   Having in possession) and the category of that class (seven: Movement & transport; Possession,
   trade, finances; Communication & meetings; Relations, employment, leadership; Coercion, control,
   punishment; Conflict & violence; Improvement & deterioration). The participants of an event are
   not in the index. globalise_about topic query_syntax lists the classes.
 - Every word of a name carries the tokens itself: where a name starts and ends is not recorded.
   The tools join neighbouring words into one mention when they are one thing: words linked to
   the same record or concept (also over a line break), and words with the same tags on one line.
   So two names of the same kind right after each other on a line become one mention, and a list
   with a name per line is a mention per line. In text shown "inline" a mention is
   [words]{class links}: [Specx]{per_name person:Person_26312}, [Coopman]{prf thesaurus:<id>},
   [gearriveert]{Arriving}; pass the ids to get_record. Each key (person:Person_26312,
   thesaurus:<id>) is also the end of the address of the record's page: see PORTAL LINKS.
 - Classes describe the form of the words, not what they refer to: a place name is tagged as a
   place even when, in context, it stands for a ruler or a state.
 - Links are automatic: adjectives and misread words are linked too, the linked record is not
   always the intended one, and a mention without a link is found by its words only.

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

PORTAL LINKS (tools return them; do not build viewer and search links yourself)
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
 - Object card: ${config.portalBase}/hdl:20.500.14722/<kind>:<id>
                the page of a record or concept: the definition of a concept with its source,
                the names, dates, types and sources of a person, place, ship, organisation or
                polity. kind is place, person, ship, group (organisation), polity, thesaurus
                (concept) or conversion. The tools give it as object_card_url for the records an
                answer is about; for any other id you may build it from this pattern. Link the
                user to it whenever you name a record or explain a concept.
 (<data> = ${config.dataBase})

More:
- What's in the data: ${page('overview')}
- Data model & ontologies: ${page('dataModel')}
`;

const LIMITATIONS = `# Source criticism, bias and limitations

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
  undercounted. The index has the languages of each document (language:French), not of each page.

## Transcriptions
- All transcriptions are automatic (HTR) and uncorrected. Expect misread characters, split/merged
  words, missing lines, and errors in numbers. A misread word cannot be found by its correct
  spelling, and errors carry through to every later step (entities, events, linking).
- Early-modern Dutch spelling varies heavily and uses many abbreviations (Comp:s = Compagnies,
  d:o = dito, ult:mo = ultimo, p:r = per, ƒ = guilders).
- Absence of a search hit is weak evidence: try spelling variants, wildcards (*) and fuzzy (~)
  before concluding something is not in the corpus.
- Always verify quotations and numbers on the scan (get_scan with quote=… and image="quote" for a
  crop of the passage, or image="page").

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
- Current index (this server): titles like "[Unknown document, Bengal]" mean no match with an
  index entry. Dates can be year-level approximations (e.g. 1764-01-01). The settlement field is
  empty for about a third of the documents.
- More: How the data was produced, section 3: ${page('production', '3-identifying-documents')}

## Entities and events
- Entities and events are recognised automatically by language models; only part was checked by
  hand. They contain errors in both directions: wrong types, missed mentions, spurious tags. Do not
  present a tag as an established fact.
- Event detection was one of the hardest tasks: events are described in many ways and often only
  implied. Treat event tags with particular care.
- Current index (this server): a word is linked to a record or concept where the data knows what
  it refers to, and that linking is automatic: demonyms/adjectives and HTR misreadings are linked
  too, and a link can point to the wrong place, person or ship. Check links on the scan before
  relying on them.
  A search by id (place:GLOB2_937, person:Person_26454, entities=[…]) finds the mentions that are
  linked to that record and nothing else: a mention that was not linked is missed. Much is not
  linked: about one document in four has no linked person, most have no linked ship, polities are
  rarely linked, and most organisations nowhere (the large ones are linked well: the Company, the
  Heren XVII, the councils in Batavia). A record with 0 documents in search_reference_data or
  get_record is linked nowhere: search it by name.
  A search by name (person:swaardecroon) finds that spelling inside a tagged name, whoever is
  meant: homonyms produce false hits, other spellings are missed.
  Which of the two to rely on is the user's choice. Every search with a record id reports both in
  record_matching: the documents found by the links alone (match_records="links", the default)
  and with the names of the record as well ("links_and_names"): the names of the reference data,
  and the spellings that the text links to it in a sample of 100 of its documents where they look
  like one of those names (Zwaerdecroon, Oost Jndische Comp:). A linked spelling that looks like
  no name of the record (Jappan linked to Java) is listed as not searched: it is as likely a wrong
  link. Tell the user both numbers and ask which they want; say which one each finding rests on.
  The "corpus mentions" annotation collections attached to reference records are incomplete;
  prefer search_documents with the id for coverage.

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
- What one mention is: the index marks words one by one. Words linked to the same record are one
  mention; tagged words of the same class on one line are one mention (two names next to each
  other count as one; a name per line counts per line); the words of a phrase are one; the same
  plain word twice is two. A document is read to its first 10,000 marked passages: a total with
  capped_documents is a lower bound.
- A region (the parameter) says which documents are meant: its places are not counted as mentions
  of the search, unless the search has nothing else to count.
- analyze_distribution and the decades of count_mentions compare with the corpus in the years of
  the search (year_from, year_to, or a year: at the top of the query): corpus_count is the
  documents of those years.
- A document of 300 scans or more is listed by search_documents without its mentions and places
  (not_counted): marking them takes the search server too long. Its text is searched as any other.
- The search server stops a search after ${Math.round(config.searchTimeoutMs / 1000)} seconds, and a tool call after ${Math.round(config.toolTimeoutMs / 1000)}: the
  answer is then an error that says so, never a part of the results.
- Document totals above 10,000 are exact only when requested; paging stops at 10,000 hits.
- Relevance ranking is lexical (BM25), not semantic. The English translations are machine
  translations by a language model from the machine transcription, unchecked. They can be searched
  with translation:( … ), as written (no stemming: pepper does not find peppers), and the snippets
  of a long translation are marked only in its first million characters. A hit in the translation
  is not a reading of the source: find the Dutch passage and quote that. Pages without a
  translation, and any translation or summary you make yourself, are your own and unchecked: say so.
- profession:, status:, identity:, attribute:, commodity:, shiptype:, document: and concept: find
  the words linked to a thesaurus concept or to any concept below it (query_interpretation says
  which concepts); a typed value also finds the word itself in a mention of that class.
- A plain word is searched as it is written, unless spelling_variants=true: then also in its
  spelling variants, as the search page of the portal does (kweepeer: a historical lexicon and
  word embeddings of the corpus). The answer lists the variants and the documents found with and
  without them. Variants are suggestions: they find more, and also inflections and other words.
  You can also add variants yourself with OR, wildcards or ~1. Which to use is the user's choice.
- For words near each other, ( … )~N, and for NOT IN, a document counts when the text has such a
  place; count_mentions then counts the words of those matches, not every occurrence of each term.
- Cite the index version that the tools report (e.g. ${config.documentsIndex}) together with
  document/scan ids: a next index can count differently. The reference data (persons, places,
  concepts) is rebuilt from time to time; its figures are read live.

## Interpretation, and your own role
- A search result is a fragment of a larger document, shaped by its type, author and purpose. Read
  the surrounding text before drawing conclusions.
- The data can show what was recorded, where and when; explaining how and why things happened is
  interpretation. Keep what the sources say apart from your own conclusions.
- You add a layer of your own: which searches you ran, what you read, how you summarised it. Say
  how you searched, do not fill gaps with knowledge from outside the corpus without saying so, and
  never present a quotation you have not verified on the scan.
`;

const QUERY_SYNTAX = `# Query syntax (search_documents "query")

The query language is that of the search page of the portal (${config.portalBase}/search), so a query
finds here what it finds there, and search_on_globalise_nl is the query as it was searched. The
differences: the portal always searches the spelling variants of a plain word (here: the parameter
spelling_variants=true), and it has no regions (within:, region). A boost (peper^2) is left out
here, with a note: it only changes the order by relevance. The portal's earlier way of writing
(near( … ), containing( … ), type:, placeId:, personId:) is refused here with what to write now.

Words (searched in the transcription, without regard to capitals):
  peper                     a word, as written; with spelling_variants=true also its variants
  "Coromandel kust"         an exact phrase;  "paard zadel"~5  the words loosely, up to 5 out of place
  timmer*  sl?ven  *paard*  wildcards: * any letters, ? one letter
  timmerman~1               words that differ one letter (~2 two, the most)
  /paa?rd(en)?/             a regular expression
  paard zadel               both words (AND may be written);  paard OR ezel;  paard NOT zadel
  (paard zadel)~5           both within 5 words of each other, in any order
  The operators are written in capitals and bind, from tight to loose: NOT, NOT IN, AND, OR, and
  then the space between terms. So  paard OR ezel zadel  is  (paard OR ezel) AND zadel.
  In small letters (or, and, not) they are words that are searched; a - or + before a word is
  ignored (write NOT). query_interpretation has a note for each of these.
  A word with a hyphen or another sign (gouverneur-generaal) is its parts next to each other.
  A word before a colon that is no field (Comp:s) is searched as text.
  To search for a sign of the language itself, put a \\ before it: \\( \\* \\: \\/.
  Limits: ( … )~N and "…"~N up to 1000 words; 30 words with a wildcard, ~ or regular expression;
  brackets 20 deep. A wildcard or regular expression of signs alone (*, /.*/) is refused.

What the text tags: field:value, field:"more words", field:(a OR b), field:* (any)
  A NAME finds its words inside a tagged name, linked or not, in that spelling only. An ID finds
  every mention that the text links to that record, in any spelling, and nothing else (the same as
  picking a suggestion in the portal). Get ids from search_reference_data.
  With the parameter match_records="links_and_names" an ID is also searched by the names of its
  record and by the spellings that the text links to it elsewhere, as words in a tagged name: it
  then also finds mentions that were not linked, and homonyms. record_matching in the answer gives
  the number of documents for both ways and the names used: the user chooses (ask them).
  person:swaardecroon        the word in a tagged name of a person
  person:"Jan Pietersz"      the words next to each other, each tagged;  person:(jan pietersz)  both, anywhere
  person:Person_26454        every mention linked to this person (Zwaardecroon, Swaerdekroon, ...)
  place:batavia              the word in a tagged place name
  place:GLOB2_894            every mention linked to this place: its names and the words derived from them
  origin:javaan              a word derived from a place name (a people, where goods are from);
  origin:GLOB_828            such words linked to this place (Javaan, Javanen, Javaans)
  ship:mijdrecht  ship:gzm_ship0511          a ship by name, or by id
  organisation:compagnie  organisation:ORG_1  an organisation by name, or by id (the large ones are
                             linked well, most others nowhere: search those by name)
  polity:Mataram  polity:Polity_96           the words linked to a polity: every polity with that name
                             (or a ruler of that name), or one by id. Few are linked; the name as
                             words is organisation:Mataram or place:Mataram
  profession:koopman         an occupation, rank or title: the concept with that label and every
  profession:"military occupations"  concept below it, where a word is linked to one; and the word
                             itself in a tagged occupation. Also by concept id (profession:<uuid>)
  status:slaaf  identity:moor  attribute:weduwe   a status, an ethno-religious appellation (the
                             Company's terms), another attribute of a person; as profession:
  commodity:nagelen  shiptype:jacht  document:instructie   a commodity (also its quality: witte), a
                             type of ship, a document that the text mentions; as profession:
  concept:<label|uuid>       a word linked to this thesaurus concept or one below it, whatever its class
  event:Arriving             an event: a class of the event ontology or one of its categories, by
  event:aankomst             name or by English or Dutch label
  event:"Conflict & violence"
  person:*  ship:*  event:*  any tagged name of a person, any ship name, any event (not polity:*,
                             concept:*: these have no class of their own)
  batavia NOT IN place       a word where it is not tagged as a place (any field above but
                             concept: and polity:)
  (place:GLOB2_894 event:Arriving)~5   mentions near each other: these fields work inside ( … )~N
  within:NEW_ADMIN_1076      NOT IN THE PORTAL: any place in a region: the place and everything
  within:"Kerala"            recorded as part of it (at any depth, following overlapping places);
                             by id or name. Boxes and radii: the region parameter (see below).

Event classes (event:), per category; the second line of each are the static events:
${(Object.keys(EVENT_CATEGORIES) as Array<keyof typeof EVENT_CATEGORIES>)
  .map((key) => {
    const of = (isState: boolean) => EVENT_TYPES.filter((e) => e.category === key && e.isState === isState).map((e) => e.label).join(', ');
    return `  ${EVENT_CATEGORIES[key].label}: ${of(false)}${of(true) ? `\n    static: ${of(true)}` : ''}`;
  })
  .join('\n')}

The document as a whole (not inside ( … )~N or next to NOT IN):
  title:missive              words in the title
  year:1685  year:1680-1690  documents whose dates overlap
  doctype:letter             the type of the document, with the types below it (label or uuid)
  archive:"kamer zeeland"    these letters anywhere in the description of its part of the archive
  inventory:1968             inventory number (wildcards allowed)
  settlement:Batavia         place of writing (any case; wildcards allowed); also finds documents
                             sent from several settlements;  settlement:(Ternate OR Ambon)
  language:French            language of the document, by English name or code (fra)
  settlement:*  doctype:*    documents that have one

English translation (machine translation of the whole document; no annotations):
  translation:(pepper cloves)          words in the translation (the rest of the query is
  translation:((pepper cloves)~5)      searched in the Dutch transcription); words, "phrases",
  translation:"spice trade"            wildcards, OR, NOT and ( … )~N work inside, fields do not.
  translation:*                        documents that have a translation
  Searched as written: no stemming (pepper* for peppers). Results show translation_snippets
  with the scan each is on; quote the Dutch, not the translation.

Examples:
  (place:GLOB2_937 timmerman)~10
  event:Attacking settlement:Ceylon year:1650-1660
  doctype:letter settlement:Ternate slav*
  translation:((pepper cloves)~5) place:GLOB2_894
  (status:slaaf event:Selling)~8          a slave near a sale
  (person:Person_26454 event:Arriving)~10  an arrival near a mention of this person
  (within:"Kerala" commodity:peper)~10     pepper near any place in Kerala

A query that can't be searched (a bracket that is not closed, an operator without a term, an
unknown event class, a field that is not marked in the text inside ( … )~N, NOT inside
person:( … ), an id that the reference data does not have) is refused with what to write instead.
search_on_globalise_nl writes the query as the portal does, with brackets around an OR between
other terms: (paard OR ezel) zadel. A picked record is @{field|kind:id|label} there; such a pill
can be written in a query too.

Region parameter (search_documents, analyze_distribution, count_mentions, map_documents):
  region={"within": "GLOB_405"}                          inside a place (as within:)
  region={"near": "GLOB2_894", "radius_km": 50}          around a place (or "near": "-6.13,106.82")
  region={"bbox": {"south": -9, "west": 105, "north": -5, "east": 115}}   a box (Java)
  region_applies_to: "mentions" (default) | "place_of_writing" (the settlements whose place is in
                     the region; the search link then has those settlements) | "either"
  Check what a region contains with explore_places first; query_interpretation lists the places
  used and the overlaps followed.
`;

const RESEARCH_STRATEGY = `## Research strategy: always tell the user how you got there

Every substantive answer includes a section "Research strategy" that lets the user retrace and
repeat your route through the archives:
 - The route: which tools you called, in what order, and why (e.g. resolved "Cochin" to place
   GLOB2_… with search_reference_data → analyze_distribution by decade → search_documents →
   get_document on the top hits → get_scan to verify the quotes).
 - The exact search terms and filters of every search, verbatim as sent (query strings, ids of
   records and concepts, years, settlements, inventories, document types), including the spelling variants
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
   a year), and what the tools reported as unresolved, approximate or capped (matching_documents
   of "10000+", samples, lists that are cut, a concept or place that was resolved by guess: check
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

const WORKFLOW = `# Research workflow

1. Clarify the question; translate key terms into period Dutch, with spelling variants
   (e.g. peper/peeper, slaaf/slaven/slaeven, Coromandel/Choromandel/Cormandel).
2. Resolve entities first with search_reference_data (ids of places, persons, ships, thesaurus
   concepts; browse_concepts shows the concept hierarchy), then search documents by id: that finds
   every spelling that the text links to the record. Not every mention is linked (persons in part;
   the large organisations well, most others nowhere; polities rarely). So ask the user, the first
   time a search uses the id of a person, place, ship, organisation or polity: rely on the links
   of Globalise only
   (match_records="links"), or include mentions by name and spelling as well
   ("links_and_names")? Give them the two document counts from record_matching and say what each
   finds and misses; keep to their choice, and say in the answer which was used. For a region
   rather than one place (a coast, an
   island group, a modern province, the area around a port), check it with explore_places and pass
   it as region; one place id finds only mentions linked to that exact record. For questions about groups of people as the
   Company classified them, analyze_persons counts the person records.
3. Gauge the size and shape of the evidence with analyze_distribution (documents) and
   count_mentions (occurrences); always look at corpus-normalised figures, not only raw counts.
4. Read: get_document for the text around hits (use the inline format to see tags), and follow
   linked records with get_record.
   Use the reference data for context: say what Globalise records about the persons, places,
   ships, organisations and concepts that matter to the answer (reference_data in the search
   answers; get_record, browse_concepts and search_reference_data for more), give the definition
   of a concept the user may not know, with its source, and link each to its page
   (object_card_url), so the user can read the definition, names, dates and sources there. Keep
   it apart from what the documents say: the reference data is compiled by the project.
   When the user asks where something happened or wants a map or globe, use map_documents with
   the same filters (it opens an interactive map where the client supports it; otherwise draw one
   from the returned coordinates and say what the points mean).
5. Verify every quotation, name and number you report on the scan: get_scan with quote=… and
   image="quote" returns a crop of the passage; give the user the viewer link.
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
they can be searched with translation:( … ), but a hit there is not a reading of the source. When a search
uses the id of a person, place, ship, organisation or polity, it is the user's choice whether to rely on the
links of Globalise only (match_records "links") or to include mentions by name and spelling as well
("links_and_names"): give them both document counts from record_matching, ask which they want unless they
already chose, and say which one your findings rest on. Whether plain words are searched as written or
with their spelling variants (spelling_variants) is the user's choice too: say which was used. Use the
reference data for context: say what it records about the persons, places, ships, organisations and
concepts that matter to your answer (reference_data in search answers, get_record, browse_concepts), give
the definition of a concept with its source, and link every record or concept you name to its page
(object_card_url, or the pattern in globalise_about data_model), where the user finds the definition,
names, dates and sources. When an answer lists left_out, not_added, not_counted or capped_documents,
tell the user what is missing from it. Answer from
what the tools return, not from your own knowledge: use that only to search well or give minimal context,
and whenever you do, mark it explicitly as not coming from the archives (e.g. a separate "Not from the
archives" section); if the archives do not answer the question, say so. Whenever a search involves places or regions, tell the user which places and mentions it took into account and which it did not, and the place-data limitations, from the tool's place_search_explanation. In every substantive answer, state the limitations that apply
(automatic transcription and annotation, the Company's perspective, partial and uneven coverage) and
link the user to Bias & limitations (${page('biasAndLimitations')}) and to how to check your answers
(${page('aiAssistant', 'checking-the-answers')}). In your first answer of a conversation that uses this
server, include this content warning: "The Dutch East India Company archives (and consequently their transcriptions) and
its document descriptions bear harmful and discriminatory language. They also record a wide range of
events, intentions and perspectives that are violent and can cause distress."`;
