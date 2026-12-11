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

> Music Gippity turns a short text brief ("rainy Sunday bossa nova",
> "90s UK garage for a house party") into a playlist in the user's own
> Spotify account. The user writes the brief, picks a mood, track count and
> creativity level, and the app streams a list of suggested songs with a
> one-line reason for each. The user can remove or replace songs, then save
> the result as a private playlist in their Spotify account with one click.

**How the app uses the Spotify platform**

> Spotify is used for three things only: signing the user in, resolving the
> suggested artist and song names to Spotify tracks (Search and Track
> endpoints) so the playlist can be created, and creating the playlist and
> adding the tracks to it (`POST /me/playlists`,
> `POST /playlists/{id}/items`). Optionally the user can start and pause
> playback of a suggested track from inside the app on their active device.
> The user's top, saved and recently played tracks are read once per
> generation to mark songs they already know in the interface and to keep a
> "discover" playlist from repeating them; this comparison happens in the
> app's own code and the data is discarded afterwards.

**Use of AI / machine learning (how it relates to Spotify Content)**

> The app uses a third-party large language model (OpenAI or Google Gemini,
> chosen by the user) to propose artist and song names from the user's text
> brief. The model receives only the user's brief, the chosen settings, its
> own earlier suggestions, and facts from open music databases (MusicBrainz,
> Last.fm, Deezer, lrclib, ListenBrainz) about those suggestions.
>
> No Spotify Content is ever sent to a model: not catalogue metadata, not
> search results, not track ids or ISRCs, not artwork, not playlists, and not
> the user's listening history or library. Spotify is called only after the
> model has answered, to look the names up and to create the playlist. We do
> not train, fine-tune or otherwise build any model, and we have an
> automated test that fails our build if a Spotify string appears in a model
> request. This was rebuilt specifically to meet section III.14 of the
> Developer Policy after an earlier version of the app was declined.

**Scopes requested and why**

| Scope | Feature |
| --- | --- |
| `user-read-email`, `user-read-private` | Sign in; show who is logged in |
| `playlist-modify-private`, `playlist-modify-public` | Create the generated playlist in the user's account |
| `user-modify-playback-state` | In-app play and pause of a suggested track |
| `user-top-read`, `user-library-read`, `user-read-recently-played` | Mark songs the user already knows; keep a discovery playlist off them (compared in-app, never sent to a model, never stored) |

**Data storage**

> We store the user's Spotify id, display name, email, avatar and OAuth
> tokens; the playlists and songs the user created in the app; progress
> data for in-flight generations; and aggregate AI token counts. We do not
> store the user's listening history or library. *Disconnect Spotify* on the
> account page deletes every record for the account immediately, and users
> can also revoke access from their Spotify account settings. Requests sent
> via GitHub issues are honoured within five days.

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
  recent tracks in memory and keeps nothing, as the form answer above says.
  If the reviewer objects, those three scopes and the discovery filter are
  the part to drop.
- **III.14 and Terms IV.2.1**: no Spotify Content may train, fine-tune,
  improve or be ingested by a model. Unchanged in substance, and guarded by
  `tests/spotify-content-boundary.test.ts`.
- **Terms IV.3.1** forbids persistent copies, compilations or databases of
  Spotify Content, and allows only temporary caching of metadata and cover
  art as the app needs to work. The `songs` table (`src/server/schema.ts`)
  keeps Spotify's album title, album image URL and year indefinitely. Before
  applying, store only the Spotify track id (plus the AI's own picks) and
  fetch the display fields from Spotify when a playlist is shown, or give the
  cached fields an expiry. The data storage answer above must match.
- **Terms IV.4** (new) covers AI coding tools: documentation, sample code and
  API definitions may go into them, other Spotify Content may not, and
  Spotify may ask which tools were used. Don't paste real Spotify API
  responses into a coding assistant.

## Dashboard settings to keep aligned

- App description in the dashboard (Basic Information), 256 characters max:
  "Turns a short text brief into a private playlist in the user's Spotify account. An AI model proposes song names from the brief only; Spotify then resolves them and creates the playlist. No Spotify content or user data reaches any AI model." (saved 2026-09-23)
- Website: https://music-gippity.vercel.app
- Redirect URIs: the production callback plus two Vercel preview callbacks; unchanged.
- User Management: the allow-listed testers (Personal tier only).

## Eval listener snapshot

`evals/listener.json` was a committed listener snapshot: top, saved and
recent tracks with their Spotify ids, ISRCs and artists. The eval notes also
carried a few Spotify track ids and titles Spotify resolved. Both are gone from the tree: evals now read the known
set live from a signed-in account, hold it in memory and discard it at exit,
and every eval writes its results without Spotify ids, ISRCs or Spotify
metadata. Git history still holds the snapshot, from the initial public
release onwards. Whether to rewrite history to purge it is the owner's
decision; it is not done.
