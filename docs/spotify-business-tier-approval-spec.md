# Spotify Business Tier approval

Status: ready-for-agent

Goal: get Music Gippity approved for Spotify's Business Tier, so any listener
can sign in without being allow-listed. The process, the form answers and the
KYB route are in `docs/spotify-business-tier-application.md`; this spec covers
the changes the app needs before the application goes in, and the application
itself.

## Problem Statement

Music Gippity is on Spotify's Personal tier: the owner plus five listeners the
owner adds by hand. Anyone else who signs in gets nothing. Since 8 December
2026 Spotify no longer asks for 250 000 monthly active users before granting
the Business Tier; it asks for a registered business (the owner's sole
proprietorship qualifies on paper), a public product, KYB verification, and an
app that complies with the Developer Terms and Developer Policy that take
effect for existing apps on 7 January 2027.

The previous application was rejected on a policy point (Spotify Content
reaching an AI model). That was fixed, but reading the new Terms against the
code shows the app still breaks them in four ways a reviewer can find:

1. **Persistent copies of Spotify Content.** A saved playlist keeps Spotify's
   album title, cover art URL and release year for every song. Drafts and
   generation state keep the same, plus Spotify's recording title, artists,
   album id, duration and ISRC, and whether the listener already knew each
   song (derived from their library). Generation checkpoints keep resolved
   recordings forever. The Terms allow only temporary storage "essential for
   the immediate operation" of the app, require deleting it once that need is
   met, and say "You may not store Spotify Content indefinitely."
2. **Spotify Content sent to third parties.** Evidence lookups ask
   MusicBrainz, Deezer, Last.fm and lrclib about the resolved recording: its
   Spotify ISRC, title, artist, album and duration. The Terms say "do not
   transfer Spotify Content to third parties", with an exception only for
   processors such as hosting.
3. **A copy of the owner's listening data in a public repository.** The eval
   listener snapshot commits the owner's top, saved and recent tracks (Spotify
   ids, ISRCs, artists) to GitHub.
4. **Stale and imprecise application material.** The application notes still
   list a scope the app no longer requests, the data-storage answer and the
   privacy page describe storage the app does not match, and the new Policy
   bans "an agent or assistant (including any AI agent or AI assistant)", so
   any wording that presents the curator as one invites a rejection.

## Solution

- A playlist, a draft and finished generation state keep the listener's
  brief, the curator's picks in the curator's own words, reasons, evidence
  from open databases, and Spotify **ids** only. Everything Spotify says about
  a recording (title, artists, album, cover art, year, duration, ISRC) is
  fetched from Spotify when the listener views the playlist, so it is always
  current, and lives only in memory and short-lived caches.
- Whether the listener already knows a song is shown while the known set is
  in hand and is never written to the database.
- A running generation may hold resolved recordings in its checkpoints so it
  can resume; when the generation ends (completed, failed or cancelled), the
  Spotify Content in its checkpoints is deleted.
- Open databases are asked about the **pick** (the curator's artist and
  title), never about Spotify's recording. Their answers are matched to the
  recording inside the app, for example by comparing ISRCs locally, so
  evidence keeps recording-level precision without anything Spotify supplied
  leaving the app.
- The eval listener snapshot leaves the repository; evals read the listener's
  known set live, hold it in memory, and discard it.
- A one-off migration scrubs Spotify Content already stored in production.
- The privacy page, the application notes and the form answers describe
  exactly what the app stores and sends. Nothing presents the curator as an
  agent or assistant.
- Once those changes are live, the owner submits the Business application
  under the sole proprietorship, and after approval the README and app copy
  stop telling listeners they need to be allow-listed.

## User Stories

### Application

1. As the owner, I want to apply for the Business Tier under my sole
   proprietorship, so that Music Gippity can serve listeners beyond five.
   - 1.1 The application is submitted for the existing Music Gippity app (same
     client id) through Spotify's Business application, with the company
     details exactly as on the 開業届.
   - 1.2 The application is submitted only after stories 4 to 13 are deployed
     to production, because Spotify reviews the live app against the form.
   - 1.3 The application notes record the submission date, the status (In
     review, Live or Rejected) and, on rejection, Spotify's stated reason
     verbatim.
   - 1.4 If KYB rejects a sole proprietorship, the notes record that, and the
     app stays on the Personal tier with no code reverted.
2. As a Spotify reviewer, I want the form answers to match the live app and
   its privacy page, so that I can approve without follow-up questions.
   - 2.1 Every scope named in the application notes is one the app requests at
     sign-in, and every scope the app requests is named with its feature.
   - 2.2 The data-storage answer lists exactly what the app persists after
     this spec: profile and tokens, briefs and settings, curator picks and
     reasons, open-database evidence, Spotify ids, and generation progress
     while a generation runs.
   - 2.3 The third-party answer says open databases are asked only about the
     curator's picks, and nothing Spotify supplied is sent to them.
   - 2.4 The app description describes a playlist generator whose model
     proposes song names and never acts on the listener's Spotify account
     without a click.
3. As the owner, I want the dashboard's app description and website fields to
   match the live app, so that the reviewer reads one consistent story.
   - 3.1 The dashboard description (256 characters) is updated to the text in
     the application notes before submitting, and the notes record the date.

### Storage of Spotify Content

4. As a listener, I want my saved playlists to show current Spotify details,
   so that cover art and titles are never stale.
   - 4.1 Opening a saved playlist shows each recording's title, artists, album
     and cover art as Spotify returns them at that moment.
   - 4.2 A playlist requests only the rows the listener can see, at most 50
     recordings per Get Several Tracks request and at most two requests in
     flight. Where that endpoint is not offered, each row falls back to Get
     Track with at most four requests in flight. No new OAuth scope is
     needed.
   - 4.3 If Spotify is unavailable or the listener's token has lapsed, the
     playlist still opens: each row shows the curator's artist and title and
     its Spotify link, the missing details are marked as unavailable, and the
     listener can retry. No stored copy stands in.
   - 4.4 A recording Spotify no longer returns (removed or not playable in the
     listener's market) is shown as unavailable on Spotify, keeps its slot,
     and can be replaced like any unresolved slot.
   - 4.5 Spotify attribution (logo, link back, unmodified artwork) is as it is
     today on every row and playlist header.
5. As a listener, I want the app to keep only what it needs about my songs, so
   that my data matches what the privacy page promises.
   - 5.1 After a playlist is saved, the database holds for each song: the
     curator's (or listener's) artist and title, the Spotify recording id, the
     slot's order, origin and resolution tier, the reason, and open-database
     evidence. It holds no Spotify title, artist, album, cover art, release
     year, duration or ISRC.
   - 5.2 The same holds for drafts and for generation state, whether the
     generation is running, finished or abandoned.
   - 5.3 The exported playlist's Spotify id is kept so the app can link to it.
6. As a listener, I want the "you know this" marker while I build a playlist,
   so that I can see which songs are new to me.
   - 6.1 While a generation that read the known set is streaming or open in
     the same session, each song shows its familiarity as it does today.
   - 6.2 Familiarity is never written to a draft, a playlist or generation
     state. A playlist reopened later shows no familiarity marker, which is
     the existing meaning of "the known set was not read".
   - 6.3 Discover's known-track cap and replacement behaviour are unchanged
     during the generation.
7. As a listener, I want an interrupted generation to resume where it
   stopped, so that I do not wait for it to start over.
   - 7.1 A running generation's checkpoints may hold resolved recordings and
     resume exactly as today.
   - 7.2 When a generation reaches completed, failed or cancelled, every
     checkpoint of that generation holds no Spotify Content, in the same
     transaction that records the terminal state.
   - 7.3 A generation that stops without reaching a terminal state is ended by
     the existing recovery past its deadline, and 7.2 then applies.
   - 7.4 Retrying a finished generation starts a new generation, as today; it
     never depends on a scrubbed checkpoint.
8. As the owner, I want Spotify Content already in production removed, so
   that the app complies from the moment the application goes in.
   - 8.1 A migration removes Spotify's album title, cover art URL and year from
     saved songs, and Spotify recording fields, ISRCs and familiarity from
     every stored draft, generation state and finished generation's
     checkpoints.
   - 8.2 After the migration every saved playlist opens and shows current
     details per story 4.
   - 8.3 The migration is idempotent and leaves rows without Spotify Content
     unchanged.

### Third parties

9. As a listener, I want evidence-based checks to keep working, so that hard
   rules (era, no vocals, exclusions) still hold.
   - 9.1 Every request to MusicBrainz, Deezer, Last.fm, lrclib and ListenBrainz
     is built from the pick (the curator's artist and title), from
     identifiers those services issued themselves, or from the brief, never
     from anything Spotify returned.
   - 9.2 The app matches open-database results to the resolved recording
     inside the app; when a result's ISRC equals the recording's ISRC the
     evidence is identity-level, as today.
   - 9.3 When no result can be matched to the recording, that source counts
     as unknown, which is the existing rule for a source that does not
     answer, and the playlist is never blocked by it.
   - 9.4 A pick resolved with version drift gets evidence only from results
     matched to the drifted recording, never from the pick's original
     version.
   - 9.5 The recording-evidence eval shows no drop in identity-level evidence
     coverage larger than the owner accepts; the eval report states the
     before and after figures.
10. As the owner, I want my own listening history out of the public
    repository, so that it is not a published copy of Spotify Content.
    - 10.1 The committed listener snapshot is deleted from the repository.
    - 10.2 Evals that need a known set read it live from the owner's account
      at run time, hold it in memory and discard it at exit; nothing is
      written to disk or committed.
    - 10.3 Eval reports and notes in the repository contain no Spotify ids,
      ISRCs or Spotify-sourced metadata.
    - 10.4 Whether to purge the snapshot from Git history is recorded as the
      owner's decision in the application notes.
11. As the owner, I want the AI model boundary to stay as strict as before,
    so that the earlier rejection reason cannot return.
    - 11.1 No engine request, including the eval judge's, carries Spotify
      Content.

### Wording and disclosure

12. As a reviewer, I want nothing in the app to present the curator as an
    agent or assistant, so that Policy III.3 is plainly not engaged.
    - 12.1 The app's UI, page titles, metadata, privacy and terms pages,
      README and application notes never call the curator or the app an
      agent or an assistant.
    - 12.2 In-app play and pause stay listener-initiated buttons; nothing
      starts or changes playback on its own.
13. As a listener, I want the privacy page to say exactly what is stored and
    who is asked about my songs, so that I can trust it.
    - 13.1 "What we store" lists the items in 5.1 and 5.3, says Spotify
      details are fetched from Spotify when shown and not kept, and says
      generation progress is deleted when a generation ends.
    - 13.2 The third-party section says open databases are asked about the
      curator's suggestions only.
    - 13.3 Disconnect still deletes everything at once, and deletion requests
      sent through GitHub are still honoured within five days.

### After approval

14. As any Spotify listener, I want to sign in without being allow-listed, so
    that I can use the app.
    - 14.1 After Spotify marks the app Live, the README and any app copy that
      mentions allow-listing say the app is open to any Spotify account.
    - 14.2 The application notes record the approval date.
15. As a developer, I want a failing test whenever Spotify Content would be
    stored or sent to a third party, so that compliance does not regress.
    - 15.1 The boundary test fails if any sentinel string from the fake
      Spotify (other than an id in an allowed field) is found in any request
      to a non-Spotify host or in any database row after the run.

## Implementation Decisions

- **Allowed persistent Spotify data.** Spotify recording ids on slots, the
  exported playlist's id, and the listener's Spotify profile and tokens
  (Spotify Personal Data, kept until disconnect as section V of the Terms
  requires). Nothing else from Spotify outlives a running generation.
- **Persistence boundary.** The song shape the client and stream use keeps
  its Spotify fields, so the wizard, rerank and caps work as today. A single
  persisted song shape, with no Spotify display fields, ISRC or familiarity,
  is what drafts, playlists, generation state and finished checkpoints
  accept; converting to it is the only way to write a song. Spotify fields
  are dropped there, not at each caller.
- **Saved songs table.** Its album title, album cover and album year columns
  are dropped. Title and artist hold the curator's or listener's words, never
  Spotify's.
- **Display lookup.** A playlist read joins persisted slots with Spotify's
  current track details, fetched with the listener's token in the listener's
  market (`market=from_token`). Spotify removed Get Several Tracks for
  Development Mode in February 2026; its December 2026 changelog restores it
  for Personal, and the Business reference documents it. Rows that near the
  screen in the same render share one Get Several Tracks request (at most 50
  ids, two requests in flight); answers come in the order asked, so a
  relinked recording maps to its saved id. Where the endpoint answers 403 or
  404, the server falls back to Get Track, at most four in flight. Get
  Playlist Items is not used: every playlist the app exports is private, and
  reading one needs `playlist-read-private`, a scope the app does not ask
  for. All calls share the rate-limit handling of every Spotify call
  (Retry-After on 429). A playlist card looks up only the covers it shows,
  through the same path. Results live in the client's query cache, keyed by
  recording id. No server-side shared cache, and Spotify's artwork is shown
  straight from its CDN, never through the Next.js image optimizer, which
  would keep a copy in its disk cache.
- **Checkpoints.** Phase outputs keep their shape while a run is active. The
  terminal-state transition replaces Spotify-bearing outputs with their
  persisted form (or deletes them where nothing is needed afterwards) in the
  transaction that records the state. Recovery's existing deadline handling
  covers abandoned runs.
- **Evidence lookups.** The recording reference the evidence module accepts
  splits into what may be sent (the pick's artist and title, the brief, and
  identifiers issued by the open databases) and what may only be compared
  locally (the Spotify ISRC, title, artists, album and duration). Source
  queries become searches by pick (MusicBrainz recording search, Deezer
  search, Last.fm track info, lrclib search), and matching to the recording
  happens in the app. Popularity sources follow the same rule.
- **Evals.** The listener snapshot file and its snapshot script go; the eval
  listener reads the known set live through the existing listener interface.
  The judge keeps receiving tracks as the curator named them.
- **Migration.** Expand and contract, so a rollback keeps working. Release 1
  adds the new song columns and scrubs existing rows as in story 8 into a
  shape the previous build still reads, before its deploy. The previous
  build keeps writing until the deploy and while its in-flight generations
  drain, and a rollback reopens that window, so release 2 runs the scrub
  again after the drain and only then drops the album columns. Production
  has no migration ledger, so each file is applied by hand as the owner's
  step under the delivery policy; the procedure is in the durable
  generation document.
- **Workflow payloads.** The Workflow event log keeps every step's arguments
  and result after a run ends, outside the scrub of finished checkpoints.
  Steps therefore pass only the generation id and read their inputs from
  the run's checkpoints.
- **Order of delivery.** Tests first; then the persistence boundary and
  display lookup; then checkpoints; then evidence; then evals; then copy and
  notes; then the migration and deploy; then the owner's application.
- **Domain language.** "Recording" stays "a specific Spotify track ... by
  Spotify ID and ISRC" in memory; the glossary gains that a persisted
  recording is its Spotify ID only. "Evidence" gains that sources are asked
  about the pick and matched locally.

## Testing Decisions

- **One seam: the existing Spotify content boundary test.** It already runs a
  full generation with a fake Spotify that answers with sentinel strings and
  asserts no engine request carries one. It is extended, before any
  implementation, and seen failing:
  - every request to a non-Spotify host carries no sentinel (fails today on
    evidence lookups);
  - after the run reaches a terminal state, no row in any table holds a
    sentinel, except a sentinel id in a slot's Spotify id or the exported
    playlist id (fails today on songs, drafts and checkpoints);
  - opening the saved playlist through the playlist read path returns the
    fake Spotify's current details and writes no sentinel to the database.
  The run goes through the durable generation entry point against an
  in-memory libSQL database, as the durable generation tests do, so storage
  is checked where it really happens.
- **Migration.** A test seeds legacy rows containing sentinels into a
  database built from the migrations, applies the scrub migration twice and
  asserts no sentinel remains and saved playlists still parse. Prior art: the
  durable generation tests that build the schema from migration files.
- **Evidence precision.** Covered by the recording-evidence eval run before
  and after the change, not by new unit tests.
- **Existing tests stay green:** account deletion, Spotify attribution, known
  marker, slot caps, resolution, durable generation, playlist recovery.
- No tests for copy or documentation changes.

## Out of Scope

- The Partner tier.
- Monetisation of any kind; the app stays free and ad-free.
- New scopes, endpoints or features beyond what the app does today.
- Rewriting Git history to purge the listener snapshot (owner's decision,
  story 10.4).
- Changes to the curator, intent, candidates or rerank beyond the evidence
  inputs.
- Recomputing familiarity when a saved playlist is reopened (it would read
  the listener's library on every view, which Terms IV.2.4(b) discourages).

## Further Notes

- Spotify's pages say nothing about sole proprietorships, KYB documents,
  review time or a demo requirement. The Terms let Spotify request any
  information during review (VI.3); answer such requests in the application
  notes so the next attempt has them.
- The Terms do not carve Spotify ids out of the no-persistent-copies rule.
  This spec keeps ids because a saved playlist cannot be shown or linked
  without them, and says so on the form. If the reviewer objects, the fallback
  is to keep saved playlists only until they are exported to Spotify, then
  keep the exported playlist link alone.
- The known set (top, saved and recent tracks) is read once per generation and
  compared in memory; Policy III.13 forbids analysing Spotify Content, which
  this comparison could be read as. If the reviewer objects, drop the three
  library scopes, familiarity and Discover's known-track cap together.
- The ISRC-to-third-party finding is an interpretation of Terms IV.2.5 and
  Policy III.5; neither names ISRCs. Fixing it costs little precision because
  matching moves into the app rather than disappearing.
- Every deploy, migration and Spotify dashboard change in this spec follows
  the personal delivery and metered-spend policies; the application and KYB
  are the owner's steps.
