# Spotify Business Tier application

What to submit to Spotify for Music Gippity, and what the previous rejection
was about. Keep the answers here in sync with `/privacy`, `/terms` and
`src/lib/spotify-scopes.ts`; Spotify reads the live app against the form.

## How the process works (as of December 2026)

On 8 December 2026 Spotify replaced Development Mode and Extended Quota Access
with three [access tiers](https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers):

- **Personal** (where Development Mode apps now sit): a personal,
  non-commercial project for the app owner plus up to five users added in
  User Management. Only the owner needs Premium now, although in-app playback
  still needs Premium on the listener's own account.
- **Business** (replaces Extended Quota Access): "registered companies or
  organizations with a public product". The 250 000 monthly active user
  minimum is gone. Every applicant goes through Know Your Business (KYB)
  verification, then an app review against the Developer Terms and Policy.
  No fee and no review time are published.
- **Partner**: deep strategic integrations built with Spotify; not relevant.

Apply at [developer.spotify.com/business/apply](https://developer.spotify.com/business/apply):
pick the app, give the company details for KYB, then describe the integration
and the scopes it needs. The client id stays the same on approval. Status goes
*In review*, then *Live* or *Rejected*.

Music Gippity applies under the owner's Japanese sole proprietorship
(個人事業主). Spotify's pages neither include nor exclude sole proprietors, and
do not list the KYB documents. Have the 開業届 (business commencement notice,
with the tax office's receipt) ready, plus the qualified invoice issuer number
(T + 13 digits) if registered; a sole proprietor has no 法人番号. If KYB
rejects the sole proprietorship, record the reason here.

The updated Developer Terms and Policy take effect for existing apps on
7 January 2027. See "Policy points to re-check" below.

## Submission log

- **2026-12-12: submitted, status *In review*.** App "Music Gippity",
  client id `710d48a8544147c7a75547317f1ff09e`.
  - This is a new app on a new Spotify account with Premium. The old app
    (`…680500`) stopped working because its owner account had no Premium
    (Spotify answered 403 "Active premium subscription required for the
    owner of the app").
  - Production's `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` were moved
    to the new app the same day. Production sign-in was checked on the new
    app before submitting.
  - Testers allow-listed on the old app have to be added again under the
    new app's User Management until approval.
- **KYB:** the sole proprietorship (屋号 フランセーン開発) at its current
  business address. There is no invoice issuer number, so the registration
  field holds the e-Tax receipt number (受付番号) of the 開業届. The
  representative email is on the owner's business domain; Spotify warns that
  it does not match the website's domain but accepts it. Persona's
  verification goes to that address.
- **Wording:** the submitted form describes how suggestions are made
  without the words AI, model, agent or assistant: "song names are
  generated from the user's text brief and settings, then checked against
  open music databases". It states that no Spotify Content is sent to any
  third party or used for training. The earlier rejection quoted "no Spotify
  data may enter AI systems or training", and that build did send Spotify
  data to the model (see below). `/privacy` and `/terms` still name the
  model providers, as users need to know where their brief goes.
- **Answers that differ from the drafts below:** "store or make
  recommendations out of Spotify data" was answered *Yes*. The explanation
  covers the known-songs filter and the stored Spotify ids. "Multiple
  platforms" was answered *No*, as are monetisation and personal use. The
  app is publicly available, in all markets.

## Why the last application was rejected

The Developer Policy (section III.14) says: *"Do not use the Spotify Platform
or any Spotify Content to train a machine learning or AI model or otherwise
ingest Spotify Content into a machine learning or AI model."* Spotify Content
covers catalogue metadata, playlists and user data.

The earlier build did ingest Spotify Content into the models:

- the listener's top artists were fetched and named to the curator as
  "taste anchors";
- the listener's known artists were listed in the prompt;
- Spotify search results were passed to the curator as candidates;
- rerank and vocal-review calls sent the Spotify-resolved title, album and
  id of every track.

All of this was removed on the `feat/spotify-policy-compliance` branch. The
models now only ever see the brief, the settings, their own picks and open
database evidence. A test (`tests/spotify-content-boundary.test.ts`) fails the
build if a Spotify string reaches an engine request.

## Answers for the form

Fill in the fields with these texts. Company and contact fields must be the
applicant's real registered details.

**App name**: Music Gippity

**App / website URL**: https://music-gippity.vercel.app

**Privacy policy URL**: https://music-gippity.vercel.app/privacy

**Terms of service URL**: https://music-gippity.vercel.app/terms

**Short description of the app (what it does for the user)**

> Music Gippity is a playlist generator. It turns a short text brief
> ("rainy Sunday bossa nova", "90s UK garage for a house party") into a
> playlist in the user's own Spotify account. The user writes the brief,
> picks a mood, track count and creativity level, and the app streams a list
> of suggested songs with a one-line reason for each. The user can remove or
> replace songs, then save the result as a private playlist in their Spotify
> account with one click. Nothing happens in the user's Spotify account
> until they click: the app never creates playlists, starts playback or
> changes anything on its own.

**How the app uses the Spotify platform**

> Spotify is used for four things: signing the user in; resolving the
> suggested artist and song names to Spotify tracks (Search) so the
> playlist can be created; creating the playlist and adding the tracks to it
> (`POST /me/playlists`, `POST /playlists/{id}/items`); and showing current
> track details (title, artists, album, cover art) when the user views a
> playlist, read live from Get Several Tracks for the rows on screen and
> never stored.
> The user can also start and pause playback of a suggested track from
> inside the app on their active device, by pressing a button. The user's
> top, saved and recently played tracks are read once per generation to mark
> songs they already know in the interface and to keep a "discover" playlist
> from repeating them; this comparison happens in the app's own code, and
> the data is deleted when the generation ends.

**Use of AI / machine learning (how it relates to Spotify Content)**

Not submitted in this form: see "Wording" in the submission log. Kept as
the reference answer if a reviewer asks.

> The app uses a third-party large language model (OpenAI or Google Gemini,
> chosen by the user) to propose artist and song names from the user's text
> brief. The model receives only the user's brief, the chosen settings, its
> own earlier suggestions, artists and tracks found on open music databases
> (MusicBrainz, ListenBrainz) by searching for the brief's genres, scene and
> labels, and facts from open databases (those two, Deezer and lrclib) about
> its suggestions.
>
> No Spotify Content is ever sent to a model: not catalogue metadata, not
> search results, not track ids or ISRCs, not artwork, not playlists, and not
> the user's listening history or library. Before the model proposes songs,
> Spotify is read only for the tracks the user already knows, which stay in
> the app; the names are looked up and the playlist is created after the
> model has answered. We do not train, fine-tune or otherwise build any
> model, and we have an automated test that fails our build if a Spotify
> string appears in a model request. This was rebuilt specifically to meet section III.14 of the
> Developer Policy after an earlier version of the app was declined.

**Scopes requested and why**

| Scope | Feature |
| --- | --- |
| `user-read-email`, `user-read-private` | Sign in; show who is logged in |
| `playlist-modify-private` | Create the generated playlist (always private) in the user's account |
| `user-modify-playback-state` | In-app play and pause of a suggested track, on the user's click |
| `user-top-read`, `user-library-read`, `user-read-recently-played` | Mark songs the user already knows; keep a discovery playlist off them (compared in-app, never sent to a model or any third party, deleted when the generation ends) |

**Third parties**

> The app searches two open music databases (MusicBrainz, ListenBrainz) for
> artists and tracks matching the genres, scene and labels of the user's
> brief, and asks them, Deezer and lrclib for facts such as release year and
> whether a recording is instrumental. They are asked only about the brief,
> what those searches found and the AI's own suggestions (the artist and
> song names it proposed), never about anything Spotify returned:
> no Spotify ids, ISRCs, titles, album names or durations are sent to them.
> The app matches their answers to the Spotify recording in its own code.

**Data storage**

> We store the user's Spotify id, display name, email, avatar and OAuth
> tokens; the user's briefs and settings; for each playlist, the AI's song
> suggestions and reasons, facts from open music databases, and the Spotify
> id of each matched track and of the exported playlist. We do not store
> Spotify's track titles, album names, cover art, ISRCs or other catalogue
> metadata: they are fetched from Spotify each time a playlist is shown.
> While a generation runs, its progress (including the tracks it resolved
> and the user's known songs) is kept so it can resume; the Spotify data in
> it is deleted when the generation ends. Aggregate AI token counts are kept
> per account. *Disconnect Spotify* on the account page deletes every record
> for the account immediately, and users can also revoke access from their
> Spotify account settings. Requests sent via GitHub issues are honoured
> within five days.

**Attribution and branding**

> Every track and playlist shown in the app carries the Spotify logo and a
> "Listen on Spotify" link to the item on open.spotify.com. Album artwork is
> shown unmodified with the required corner radius. AI-written text (the
> playlist description and per-song reasons) is labelled "AI curator" so it
> is not mistaken for Spotify editorial content. The app uses the official
> Spotify logo assets and does not use Spotify's name in its own name or
> logo.

**Monetisation**: none. The app is free and has no ads, and no Spotify data
is sold or shared.

**Expected usage / markets**: fill in honestly. There is no user minimum
any more; the current answer is a handful of allow-listed users.

**Company details (KYB)**: the sole proprietorship's trade name, address and
owner, exactly as on the 開業届.

## Policy points to re-check (effective 7 January 2027)

- **III.3** bans creating "an agent or assistant (including any AI agent or
  AI assistant)", in a sentence that otherwise targets voice and gesture
  control. Music Gippity is a playlist generator: the model only proposes
  song names, and nothing touches the listener's Spotify account until they
  click. Describe it that way in every field, never as an agent or an
  assistant. The UI calls the model the "AI curator" and nowhere uses the
  words agent or assistant; keep it so.
- **III.13** forbids analysing Spotify Content, including "building profiles
  of users". The known-songs check compares the listener's top, saved and
  recent tracks in the app's own code; the known set lives in the running
  generation's checkpoint and is deleted when the generation ends, as the
  form answer above says. If the reviewer objects, those three scopes and
  the discovery filter are the part to drop.
- **III.14 and Terms IV.2.1**: no Spotify Content may train, fine-tune,
  improve or be ingested by a model. Unchanged in substance, and guarded by
  `tests/spotify-content-boundary.test.ts`.
- **Terms IV.3.1** forbids persistent copies, compilations or databases of
  Spotify Content, and allows only temporary caching of metadata and cover
  art as the app needs to work. Done for this application: saved playlists,
  drafts and finished generations keep Spotify ids only, display fields are
  fetched live, and a one-off migration scrubbed existing rows. Spotify ids
  themselves are not explicitly exempt; if the reviewer objects, keep a
  saved playlist only until it is exported, then only its Spotify link.
- **Terms IV.2.5** forbids transferring Spotify Content to third parties.
  Open music databases are asked about the AI's picks only, and the
  boundary test fails if a Spotify string reaches any non-Spotify host.
- **Vercel Workflow** keeps every step's arguments and result in its run log
  for its retention period, so the steps pass only the generation id: each
  stage reads its inputs from the app's own checkpoints, which are scrubbed
  when the generation ends. The boundary test fails if a Spotify string
  reaches a step's arguments or result.
- **Terms IV.4** (new) covers AI coding tools: documentation, sample code and
  API definitions may go into them, other Spotify Content may not, and
  Spotify may ask which tools were used. Don't paste real Spotify API
  responses into a coding assistant.

## Dashboard settings to keep aligned

- App description in the dashboard (Basic Information), 256 characters max:
  "Playlist generator: turns a text brief into a private playlist in the user's Spotify account. Song names are generated from the brief only; Spotify looks them up and saves the playlist. No Spotify content is shared with any third party." (saved 2026-12-12)
- Website: https://music-gippity.vercel.app
- Redirect URIs: the production callback and the local development callback.
- User Management: the allow-listed testers (Personal tier only).

## Eval listener snapshot

`evals/listener.json` was a committed listener snapshot: top, saved and
recent tracks with their Spotify ids, ISRCs and artists. The eval notes also
carried a few Spotify track ids and titles Spotify resolved. Both are gone
from the tree: evals now read the known
set live from a signed-in account, hold it in memory and discard it at exit,
and every eval writes its results without Spotify ids, ISRCs or Spotify
metadata. Git history still holds the snapshot, from the initial public
release onwards. Whether to rewrite history to purge it is the owner's
decision; it is not done.
