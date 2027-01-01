// Spotify's Developer Policy forbids ingesting Spotify content into an AI
// model. This file holds the line end to end: a full generation runs with a
// fake Spotify that answers with sentinel strings wherever its content can
// appear, and no engine request may carry any of them.
import { afterEach, expect, mock, setSystemTime, test } from "bun:test";
import { z } from "zod";
import { EvidenceSchema } from "~/lib/evidence";
import { SONG_ORIGINS } from "~/lib/playlist-stream";
import { RESOLUTION_ATTEMPTS, RESOLUTION_TIERS } from "~/lib/resolution";
import { SPOTIFY_SCOPES } from "~/lib/spotify-scopes";
import type { GenerationRepository } from "~/server/generation/repository";
import type { RunRepository } from "~/server/generation/run-repository";
import { judgePlaylist } from "../evals/judge";
import {
	type EvalRun,
	renderReport,
	withoutSpotifyContent,
} from "../evals/report";
import { runCase } from "../evals/runner";
import {
	type AskedPick,
	artistOf,
	deezerTracks,
	type FakeProviders,
	geminiStream,
	installFakeFetch,
	listenbrainzApi,
	lrclibRecord,
	musicbrainzArtists,
	musicbrainzRecording,
	openaiStream,
	post,
	type RecordedRequest,
	readNdjson,
} from "./fake-providers";
import { appSongRows } from "./setup";

const { createPlaylist } = await import("~/server/api/create-playlist");

// The durable generation workflows run in-process against a test database,
// as one worker with a fresh Spotify token.
const WORKER = "boundary-worker";
const stores: { runs?: RunRepository; legacy?: GenerationRepository } = {};
const delegate = <T extends object>(target: () => T | undefined) =>
	new Proxy({} as T, {
		get: (_, key) => {
			const store = target();
			if (!store) throw new Error("No generation store for this test");
			const value = Reflect.get(store, key);
			return typeof value === "function" ? value.bind(store) : value;
		},
	});
mock.module("~/server/generation/store", () => ({
	getRunRepository: () => delegate(() => stores.runs),
	getGenerationRepository: () => delegate(() => stores.legacy),
}));
const workflow = await import("workflow");
mock.module("workflow", () => ({
	...workflow,
	getWorkflowMetadata: () => ({ workflowRunId: WORKER }),
}));
const token = await import("~/server/spotify-token");
mock.module("~/server/spotify-token", () => ({
	...token,
	getSpotifyToken: async () => ({ accessToken: "spotify-token" }),
}));

/**
 * Every string the fake Spotify answers with. Each names where Spotify
 * content enters the app; none may leave it for an engine.
 */
export const SPOTIFY_SENTINELS = [
	// The listener's saved tracks, GET /v1/me/tracks.
	"ZZ-LIBRARY-ARTIST-7Q",
	"ZZ-LIBRARY-TITLE-7Q",
	"ZZLIBRARYID7Q",
	"ZZLIBRARYISRC7Q",
	// The listener's top tracks, GET /v1/me/top/tracks.
	"ZZ-TOP-ARTIST-5M",
	"ZZ-TOP-TITLE-5M",
	"ZZTOPID5M",
	"ZZTOPISRC5M",
	// The listener's recent plays, GET /v1/me/player/recently-played.
	"ZZ-RECENT-ARTIST-2W",
	"ZZ-RECENT-TITLE-2W",
	"ZZRECENTID2W",
	"ZZRECENTISRC2W",
	// Songs from the listener's earlier playlists in the app, resolved on
	// Spotify when they were made.
	"ZZ-APP-ARTIST-9R",
	"ZZAPPSONGID9R",
	// What a curator pick resolved to in the catalogue, GET /v1/search.
	"ZZ-SPOTIFY-TITLE-3K",
	"ZZ-SPOTIFY-ARTIST-3K",
	"ZZ-SPOTIFY-ALBUM-3K",
	"ZZSPOTIFYID3K",
	"ZZSPOTIFYALBUMID3K",
	"ZZISRC3K",
	"ZZPREVIEW3K",
	"ZZIMAGE3K",
] as const;

const ENGINE_HOSTS = ["api.openai.com", "generativelanguage.googleapis.com"];

const BRIEF = "Synthwave for a long night drive, no vocals";

/** A track the listener already has, in Spotify's shape with every field the app could read. */
const accountTrack = (tag: string, code: string) => ({
	id: `ZZ${tag}ID${code}`,
	name: `ZZ-${tag}-TITLE-${code}`,
	artists: [{ name: `ZZ-${tag}-ARTIST-${code}` }],
	external_ids: { isrc: `ZZ${tag}ISRC${code}` },
	album: { id: `ZZ${tag}ALBUM${code}`, name: `ZZ-${tag}-ALBUM-${code}` },
});

/**
 * Every search resolves to a recording whose title, second credit, album,
 * ids and ISRC are Spotify's own words, not the curator's. The pick's
 * artist is credited so the hit is accepted, at the fuzzy tier.
 */
const catalogueHit = (query: string): Response => {
	const artist = artistOf(query);
	const slug = artist.replace(/\W+/g, "-").toLowerCase();
	return Response.json({
		tracks: {
			items: [
				{
					id: `ZZSPOTIFYID3K-${slug}`,
					name: "ZZ-SPOTIFY-TITLE-3K",
					preview_url: "https://p.scdn.co/mp3-preview/ZZPREVIEW3K",
					duration_ms: 200000,
					artists: [{ name: artist }, { name: `ZZ-SPOTIFY-ARTIST-3K-${slug}` }],
					external_ids: { isrc: `ZZISRC3K${slug}` },
					album: {
						id: `ZZSPOTIFYALBUMID3K-${slug}`,
						name: "ZZ-SPOTIFY-ALBUM-3K",
						release_date: "2011-01-01",
						images: [{ url: "https://i.scdn.co/image/ZZIMAGE3K" }],
					},
				},
			],
		},
	});
};

const PICKS = [
	'{"kind":"name","name":"Night Drive"}',
	'{"kind":"description","description":"Instrumental synths."}',
	'{"kind":"song","order":1,"artist":"Artist A","title":"Song A","source":"candidates"}',
	'{"kind":"song","order":2,"artist":"Artist B","title":"Song B","source":"candidates"}',
	'{"kind":"song","order":3,"artist":"Artist C","title":"Song C","source":"recall"}',
].join("\n");

type Reviewed = { id: string; artist: string; title: string };

/**
 * Answers every engine call from its own input: the playlist, a
 * replacement for the pick that never resolves, a vocal review that swaps
 * one recording, its verification, and the rerank.
 */
const engine = (prompt: string): string => {
	if (prompt.startsWith("Build")) return PICKS;
	if (prompt.includes("Suggest ONE new song"))
		return '{"kind":"song","order":-1,"artist":"Artist D","title":"Song D"}';
	if (prompt.startsWith('{"task":"review-vocals"')) {
		const input = JSON.parse(prompt) as {
			allowReplacements: boolean;
			tracks: Reviewed[];
		};
		return JSON.stringify({
			restriction: "no vocals",
			tracks: input.tracks.map((track) =>
				input.allowReplacements && track.artist === "Artist A"
					? {
							id: track.id,
							verdict: "vocals",
							reason: "Sung throughout.",
							replacement: { artist: "Artist E", title: "Song E" },
						}
					: {
							id: track.id,
							verdict: "instrumental",
							briefFit: "fit",
							reason: "No voices.",
						},
			),
		});
	}
	if (prompt.startsWith('{"task":"rerank"')) {
		const input = JSON.parse(prompt) as { tracks: Reviewed[] };
		return JSON.stringify({
			order: input.tracks.map((track) => track.id),
			prune: [],
			reasons: Object.fromEntries(
				input.tracks.map((track) => [track.id, `${track.artist} fits`]),
			),
		});
	}
	return "";
};

/** The catalogue hit's ISRC for an artist, as the fake Spotify issues it. */
const catalogueIsrc = (artist: string) =>
	`ZZISRC3K${artist.replace(/\W+/g, "-").toLowerCase()}`;

/**
 * Open databases that know every pick's recording, by its ISRC, so each
 * source's follow-up lookups run too. Their answers may echo Spotify's
 * values; only what the app sends them is checked.
 */
const openDatabases: Partial<FakeProviders> = {
	musicbrainz: (pick: AskedPick) =>
		musicbrainzRecording(pick, {
			mbid: `mb-${pick.artist}`,
			isrcs: [catalogueIsrc(pick.artist)],
		}),
	listenbrainz: listenbrainzApi({
		charts: { synthwave: [["Artist B", "Song B"]] },
		recordings: () => 4200,
		artists: () => 4200,
	}),
	// A two-word title reads as part of the artist; the ISRC still matches.
	deezer: (pick) => {
		const artist = /^Artist [A-Z]/.exec(pick.artist)?.[0] ?? "";
		return deezerTracks([{ ...pick, isrc: catalogueIsrc(artist) }]);
	},
	lrclib: (pick) => lrclibRecord(pick, { instrumental: true }),
};

/**
 * Providers for a generation that reads the account, resolves, reviews,
 * replaces and reranks.
 */
function installSentinelProviders(overrides: Partial<FakeProviders> = {}) {
	appSongRows.push({ songId: "ZZAPPSONGID9R", artist: "ZZ-APP-ARTIST-9R" });
	return installFakeFetch({
		intent: () =>
			geminiStream(
				JSON.stringify({
					genres: ["synthwave"],
					vocalRule: { rule: "no-vocals", quote: "no vocals" },
				}),
			),
		// Two candidates for three tracks is a thin pool, so the scene is
		// widened too.
		scene: (_brief, widen) =>
			JSON.stringify(
				widen
					? {
							tags: ["synthwave", "electronic"],
							area: null,
							intent: {
								genres: ["synthwave", "electronic"],
								vocalRule: { rule: "no-vocals", quote: "no vocals" },
							},
						}
					: { tags: ["synthwave"], area: null, labels: [] },
			),
		musicbrainzSearch: () =>
			musicbrainzArtists([{ id: "mb-artist-a", name: "Artist A" }]),
		listenbrainz: listenbrainzApi({
			charts: { synthwave: [["Artist B", "Song B"]] },
		}),
		gemini: (prompt) => geminiStream(engine(prompt)),
		openai: (prompt) => openaiStream(engine(prompt)),
		spotify: (query) =>
			query.includes("Artist C")
				? Response.json({ tracks: { items: [] } })
				: catalogueHit(query),
		library: () =>
			Response.json({
				items: [
					{ track: accountTrack("LIBRARY", "7Q") },
					// A pick's artist, so the known set marks a song.
					{
						track: {
							id: "known-b",
							name: "Song B",
							artists: [{ name: "Artist B" }],
							external_ids: {},
						},
					},
				],
				total: 2,
			}),
		topTracks: () => Response.json({ items: [accountTrack("TOP", "5M")] }),
		recent: () =>
			Response.json({ items: [{ track: accountTrack("RECENT", "2W") }] }),
		...overrides,
	});
}

async function generate(overrides: Partial<FakeProviders> = {}) {
	const fake = installSentinelProviders(overrides);
	const lines = await readNdjson(
		await createPlaylist(
			post("/api/edge/create-playlist", {
				prompt: BRIEF,
				trackCount: 3,
				creativity: "balanced",
				engine: "gemini",
				purpose: "discover",
			}),
		),
	);
	return { fake, lines };
}

const isEngineCall = (request: RecordedRequest) =>
	ENGINE_HOSTS.includes(new URL(request.url).hostname);

const promptOf = (request: RecordedRequest): string => {
	const contents = request.body.contents as
		| { parts: { text: string }[] }[]
		| undefined;
	const messages = request.body.messages as { content: string }[] | undefined;
	return contents?.[0]?.parts[0]?.text ?? messages?.at(-1)?.content ?? "";
};

const leaksIn = (calls: RecordedRequest[]) =>
	calls.flatMap((call) => {
		const text = JSON.stringify(call.body);
		return SPOTIFY_SENTINELS.filter((sentinel) => text.includes(sentinel)).map(
			(sentinel) => `${sentinel} in ${promptOf(call).slice(0, 40)}`,
		);
	});

afterEach(() => {
	appSongRows.length = 0;
});

test("nothing read from Spotify reaches an engine, while every stage that reads it runs", async () => {
	const { fake, lines } = await generate();

	// Spotify content did enter the app: picks resolved to the catalogue's
	// recordings and the known set flagged a song.
	const songs = [
		...new Map(
			lines.filter((l) => l.kind === "song").map((l) => [l.id, l]),
		).values(),
	].sort((a, b) => (a.order as number) - (b.order as number));
	expect(songs.map((s) => [s.artist, s.origin])).toEqual([
		["Artist E", "repair"],
		["Artist B", "pick"],
		["Artist D", "replacement"],
	]);
	expect(songs.every((s) => String(s.songId).startsWith("ZZSPOTIFYID3K"))).toBe(
		true,
	);
	expect(songs.map((s) => s.familiarity)).toEqual([
		"new",
		"known-artist",
		"new",
	]);
	expect(lines.find((l) => l.kind === "novelty")).toMatchObject({
		status: "ok",
	});
	expect(lines.find((l) => l.kind === "rerank")).toMatchObject({
		status: "ok",
	});
	expect(
		lines.filter((l) => l.kind === "vocal-review").map((l) => l.status),
	).toEqual(["ok", "ok"]);
	expect(lines.find((l) => l.kind === "vocal-repair")).toMatchObject({
		outcome: "accepted",
	});

	// Every kind of engine call went out.
	const engineCalls = [
		...fake.intentReads,
		...fake.scenePlans,
		...fake.requests.filter(isEngineCall),
	];
	const prompts = engineCalls.map(promptOf);
	for (const stage of [
		'{"task":"read-brief"',
		'{"task":"plan-scene"',
		'"widen":{"plan":{"tags":["synthwave"]',
		"Build a 3-track playlist",
		"Suggest ONE new song",
		`{"task":"review-vocals","brief":"${BRIEF}","allowReplacements":true`,
		`{"task":"review-vocals","brief":"${BRIEF}","allowReplacements":false`,
		'{"task":"rerank"',
	])
		expect(prompts.some((prompt) => prompt.includes(stage))).toBe(true);

	// And none of them carried anything Spotify said.
	expect(leaksIn(engineCalls)).toEqual([]);
});

test("the eval judge and what an eval saves carry nothing read from Spotify", async () => {
	const fake = installSentinelProviders();
	const result = await runCase(
		{
			id: "boundary",
			brief: BRIEF,
			creativity: "balanced",
			purpose: "discover",
			trackCount: 3,
			trackCriteria: [],
			playlistCriteria: [],
		},
		"gemini",
	);
	expect(
		result.songs.every((s) => String(s.songId).startsWith("ZZSPOTIFYID3K")),
	).toBe(true);
	expect(result.vocalRepairs.map((repair) => repair.outcome)).toContain(
		"accepted",
	);

	const before = fake.requests.length;
	const judgment = await judgePlaylist(result, "gemini");
	const judgeCalls = fake.requests.slice(before).filter(isEngineCall);
	expect(judgeCalls).toHaveLength(1);
	expect(leaksIn(judgeCalls)).toEqual([]);

	const run: EvalRun = {
		schemaVersion: 2,
		startedAt: "2026-12-11T00:00:00.000Z",
		source: { revision: "test", dirty: false },
		selectedCases: ["boundary"],
		selectedEngines: ["gemini"],
		judgeEngine: "gemini",
		complete: true,
		records: [
			{
				caseId: "boundary",
				engine: "gemini",
				result,
				judgment,
				failures: [],
				overlap: "n/a",
			},
		],
	};
	const saved = `${JSON.stringify(run, withoutSpotifyContent, 2)}\n${renderReport(run)}`;
	expect(
		SPOTIFY_SENTINELS.filter((sentinel) => saved.includes(sentinel)),
	).toEqual([]);
});

const SPOTIFY_HOSTS = ["api.spotify.com", "accounts.spotify.com"];

const thirdPartyCalls = (fake: FakeProviders) =>
	[...fake.intentReads, ...fake.scenePlans, ...fake.requests].filter(
		(request) => !SPOTIFY_HOSTS.includes(new URL(request.url).hostname),
	);

const thirdPartyLeaks = (fake: FakeProviders) =>
	thirdPartyCalls(fake).flatMap((call) => {
		const sent = [
			call.url,
			JSON.stringify(call.headers),
			JSON.stringify(call.body),
		].join("\n");
		return SPOTIFY_SENTINELS.filter((sentinel) => sent.includes(sentinel)).map(
			(sentinel) => `${sentinel} to ${call.url.slice(0, 80)}`,
		);
	});

test("nothing read from Spotify reaches a third-party host, while evidence is matched to every recording", async () => {
	const { fake, lines } = await generate(openDatabases);

	expect(thirdPartyLeaks(fake)).toEqual([]);
	// Lyrics and Deezer searches carry only the pick, so no Spotify number
	// (a duration, a year) can ride along.
	for (const call of thirdPartyCalls(fake)) {
		const url = new URL(call.url);
		const asked = [...url.searchParams.keys()].sort();
		if (url.hostname === "lrclib.net")
			expect(asked).toEqual(["artist_name", "track_name"]);
		if (url.hostname === "api.deezer.com" && url.pathname === "/search")
			expect(asked).toEqual(["limit", "q"]);
		// ListenBrainz is asked by the brief's genre or by ids the open
		// databases gave, never by a name.
		if (url.hostname === "api.listenbrainz.org") {
			const { recording_mbids, artist_mbids, ...rest } = call.body ?? {};
			expect(["synthwave", "electronic", null]).toContain(
				url.searchParams.get("tag"),
			);
			for (const mbid of [recording_mbids ?? [], artist_mbids ?? []].flat())
				expect(mbid).toMatch(/^(mb-|chart\/)/);
			expect(["artist", "tag", undefined]).toContain(
				rest.inc as string | undefined,
			);
			expect(Object.keys(rest).filter((key) => key !== "inc")).toEqual([]);
		}
	}

	// Every source was asked, follow-ups included, and the answers were still
	// matched to the recordings by ISRC inside the app.
	const hosts = new Set(
		thirdPartyCalls(fake).map((call) => new URL(call.url).hostname),
	);
	for (const host of [
		"musicbrainz.org",
		"api.listenbrainz.org",
		"api.deezer.com",
		"lrclib.net",
	])
		expect(hosts).toContain(host);
	const evidence = lines.filter((l) => l.kind === "evidence");
	expect(evidence.length).toBeGreaterThan(0);
	for (const line of evidence)
		expect(line.evidence).toMatchObject({
			matchedBy: {
				musicbrainz: "isrc",
				deezer: "isrc",
				listenbrainz: "isrc",
			},
		});
});

test("login asks for the known set only, and the app reads no top artists", async () => {
	const scope = SPOTIFY_SCOPES.join(" ");
	expect(scope).not.toMatch(/\bstreaming\b/);
	expect(scope.split(" ")).toEqual(
		expect.arrayContaining([
			"user-top-read",
			"user-library-read",
			"user-read-recently-played",
		]),
	);

	const { fake } = await generate();
	const paths = fake.requests
		.filter((r) => new URL(r.url).hostname === "api.spotify.com")
		.map((r) => new URL(r.url).pathname);
	expect(paths).toContain("/v1/me/top/tracks");
	expect(paths).toContain("/v1/me/tracks");
	expect(paths).toContain("/v1/me/player/recently-played");
	expect(paths).not.toContain("/v1/me/top/artists");
});

// Saved playlists: only ids from Spotify are stored, and opening one fetches
// Spotify's current details instead of reading a stored copy.

/** What Spotify says about each recording now, long after the playlist was made. */
const CURRENT_DETAILS_SENTINELS = [
	"ZZ-CURRENT-TITLE-8T",
	"ZZ-CURRENT-ARTIST-8T",
	"ZZ-CURRENT-ALBUM-8T",
	"ZZCURRENTALBUMID8T",
	"ZZCURRENTIMAGE8T",
] as const;

/** The id Spotify gave the playlist when the listener exported it. */
const EXPORTED_PLAYLIST_ID = "ZZEXPORTEDID6P";

/** The only Spotify content a stored row may hold: an id, in its own column. */
const STORED_IDS: Record<string, string> = {
	"song.song_id": "ZZSPOTIFYID3K",
	"playlist.spotify_playlist_id": EXPORTED_PLAYLIST_ID,
};

/**
 * A database built from every migration, or those up to the one named, with
 * the test listener signed up.
 */
async function migratedDatabase(through?: string) {
	const { createClient } = await import("@libsql/client");
	const { drizzle } = await import("drizzle-orm/libsql");
	const schema = await import("~/server/schema");
	const { TEST_SESSION } = await import("./setup");
	const client = createClient({ url: "file::memory:" });
	const journal = (await Bun.file("migrations/meta/_journal.json").json()) as {
		entries: { tag: string }[];
	};
	for (const { tag } of journal.entries) {
		await client.executeMultiple(
			await Bun.file(`migrations/${tag}.sql`).text(),
		);
		if (tag === through) break;
	}
	await client.execute({
		sql: "INSERT INTO user (id) VALUES (?)",
		args: [TEST_SESSION.user.id],
	});
	const db = drizzle(client, { schema });
	return { client, db, schema };
}

/** A database built from every migration, behind the playlist router. */
async function savedPlaylistDatabase() {
	const op = await import("drizzle-orm");
	const { playlistRouter } = await import("~/server/api/routers/playlist");
	const { createCallerFactory } = await import("~/server/api/trpc");
	const { TEST_SESSION } = await import("./setup");
	const { client, db, schema } = await migratedDatabase();
	const caller = createCallerFactory(playlistRouter)({
		session: TEST_SESSION as never,
		drizzle: db,
		schema,
		op,
	});
	return { client, caller };
}

/**
 * Every sentinel any stored row holds, outside the id columns that may hold
 * one, in every table or only the ones named.
 */
async function storedSentinels(
	client: import("@libsql/client").Client,
	only?: string[],
) {
	const tables = await client.execute(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
	);
	const found: string[] = [];
	for (const { name } of tables.rows) {
		if (only && !only.includes(String(name))) continue;
		const { rows, columns } = await client.execute(`SELECT * FROM "${name}"`);
		for (const row of rows)
			for (const column of columns) {
				const value = String(row[column] ?? "");
				for (const sentinel of [
					...SPOTIFY_SENTINELS,
					...CURRENT_DETAILS_SENTINELS,
					EXPORTED_PLAYLIST_ID,
				])
					if (
						value.includes(sentinel) &&
						STORED_IDS[`${name}.${column}`] !== sentinel
					)
						found.push(`${sentinel} in ${name}.${column}`);
			}
	}
	return found;
}

/**
 * Spotify's numbers about a recording a saved row holds: any album column still in
 * the table, or a duration or release year in any stored JSON.
 */
async function storedSpotifyNumbers(client: import("@libsql/client").Client) {
	const songColumns = await client.execute("PRAGMA table_info(song)");
	const albumColumns = songColumns.rows
		.map((row) => String(row.name))
		.filter((name) => name.startsWith("album_"));
	const albums = albumColumns.length
		? await client.execute(
				`SELECT COUNT(*) AS n FROM song WHERE ${albumColumns.map((name) => `${name} IS NOT NULL`).join(" OR ")}`,
			)
		: undefined;
	const found = Number(albums?.rows[0]?.n) ? ["album fields in song"] : [];
	const tables = await client.execute(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
	);
	for (const { name } of tables.rows) {
		const { rows, columns } = await client.execute(`SELECT * FROM "${name}"`);
		for (const row of rows)
			for (const column of columns)
				for (const key of ['"durationMs"', '"albumYear"', '"duration_ms"'])
					if (String(row[column] ?? "").includes(key))
						found.push(`${key} in ${name}.${column}`);
	}
	return found;
}

/** Spotify's answer today for a recording the playlist holds. */
const currentTrack = (id: string) => ({
	type: "track",
	id,
	name: "ZZ-CURRENT-TITLE-8T",
	artists: [{ name: "ZZ-CURRENT-ARTIST-8T" }],
	album: {
		id: "ZZCURRENTALBUMID8T",
		name: "ZZ-CURRENT-ALBUM-8T",
		images: [{ url: "https://i.scdn.co/image/ZZCURRENTIMAGE8T" }],
	},
});

test("a saved playlist stores only Spotify ids and opens with Spotify's current details", async () => {
	const { startGeneration, emptyDraft, applyGenerationLine } = await import(
		"~/lib/playlist-generation"
	);
	const { PlaylistLineSchema } = await import("~/lib/playlist-stream");
	const { lines } = await generate();
	// The wizard's draft, as the stream built it, is what the listener saves.
	let draft = startGeneration(
		emptyDraft(),
		{ prompt: BRIEF, trackCount: 3, engine: "gemini", purpose: "discover" },
		"run",
	);
	for (const line of lines)
		draft = applyGenerationLine(draft, "run", PlaylistLineSchema.parse(line));
	expect(draft.songs.map((song) => song.albumTitle)).toContain(
		"ZZ-SPOTIFY-ALBUM-3K",
	);

	const { client, caller } = await savedPlaylistDatabase();
	try {
		await caller.saveForLater({
			id: draft.id,
			name: draft.name,
			description: draft.description,
			prompt: BRIEF,
			isExported: true,
			spotifyPlaylistId: EXPORTED_PLAYLIST_ID,
			selectedMood: "",
			selectedGenres: [],
			selectedArtists: [],
			recommendations: [],
			ignoredArtists: [],
			selectedTrackCount: 3,
			selectedEngine: "gemini",
			intent: draft.intent ?? null,
			purpose: draft.purpose ?? null,
			songs: draft.songs,
		});
		expect(await storedSentinels(client)).toEqual([]);
		expect(await storedSpotifyNumbers(client)).toEqual([]);

		// In Spotify the first recording no longer plays; the rest is as Spotify
		// has it now.
		const [gone = "", ...rest] = draft.songs.map((song) => String(song.songId));
		const fake = installFakeFetch({
			track: (id) =>
				Response.json({ ...currentTrack(id), is_playable: id !== gone }),
		});
		const [saved] = await caller.getPlaylists();
		expect(saved?.spotifyPlaylistId).toBe(EXPORTED_PLAYLIST_ID);
		const slots = saved?.songs.sort((a, b) => a.order - b.order) ?? [];
		// The curator's words and the app's own findings, never Spotify's.
		expect(
			slots.map((song) => [
				song.artist,
				song.title,
				song.origin,
				song.resolution?.tier,
				song.reason,
			]),
		).toEqual([
			["Artist E", "Song E", "repair", "fuzzy", "Artist E fits"],
			["Artist B", "Song B", "pick", "fuzzy", "Artist B fits"],
			["Artist D", "Song D", "replacement", "fuzzy", "Artist D fits"],
		]);
		const ids = slots.flatMap((song) => song.songId ?? []);
		const { tracks } = await caller.tracks({ ids });
		expect(tracks[gone]).toBeNull();
		for (const id of rest)
			expect(tracks[id]).toEqual({
				title: "ZZ-CURRENT-TITLE-8T",
				artists: ["ZZ-CURRENT-ARTIST-8T"],
				album: {
					id: "ZZCURRENTALBUMID8T",
					name: "ZZ-CURRENT-ALBUM-8T",
					image: "https://i.scdn.co/image/ZZCURRENTIMAGE8T",
				},
			});
		const requests = fake.requests.map((request) => new URL(request.url));
		expect(requests.map((url) => url.pathname)).toEqual(["/v1/tracks"]);
		expect(requests[0]?.searchParams.get("ids")).toBe(ids.join(","));
		for (const url of requests)
			expect(url.searchParams.get("market")).toBe("from_token");
		expect(await storedSentinels(client)).toEqual([]);
	} finally {
		client.close();
	}
});

// Generation checkpoints: a running generation keeps what it resolved so it
// can resume; once it ends, none of it stays.

type Ending = "completed" | "failed" | "cancelled" | "abandoned";

/**
 * The sentinel brief through the durable generation entry point, its stages
 * run as the checkpointed workflow runs them. Unless it completes, the
 * worker stops after resolution, by failing or by vanishing.
 */
async function checkpointedGeneration(ending: Ending) {
	const { GenerationModule } = await import("~/server/generation/module");
	const { RunRepository } = await import("~/server/generation/run-repository");
	const { executeStage } = await import("~/server/generation/stage");
	const { readRequestIntent } = await import("~/server/api/intent");
	const { IntentSchema } = await import("~/lib/intent");
	const { ResearchSchema, retrieveCandidates } = await import(
		"~/server/generation/research"
	);
	const { CuratedSchema, curatePicks } = await import(
		"~/server/generation/curation"
	);
	const { ResolvedSchema, resolveRecordings } = await import(
		"~/server/generation/resolution"
	);
	const { CheckedSchema, checkEvidence, repairChecked, rerankChecked } =
		await import("~/server/generation/checking");
	const { annotateRecording } = await import("~/server/generation/provenance");
	const { TEST_SESSION } = await import("./setup");
	const userId = TEST_SESSION.user.id;
	const token = TEST_SESSION.user.accessToken;
	const owner = "workflow-run";

	installSentinelProviders(openDatabases);
	const { client, db } = await migratedDatabase();
	const worker = new RunRepository(db);
	let whileRunning: string[] = [];
	const generation = new GenerationModule(db, async (id) => {
		const row = await worker.claim(id, owner);
		const request = row?.playlist.contents.request;
		if (!request) throw new Error("Missing request");
		const append =
			(phase: string, attempt: string) =>
			(line: import("~/lib/playlist-stream").PlaylistLine) =>
				worker.append(id, owner, line, { phase, attempt });
		try {
			const intent = await executeStage(worker, id, owner, {
				phase: "intent",
				paid: true,
				schema: IntentSchema.nullable(),
				progress: (intent) => [
					{ kind: "intent", intent, purpose: request.purpose },
				],
				operation: (signal) => readRequestIntent(request, signal, userId, true),
			});
			const research = await executeStage(worker, id, owner, {
				phase: "retrieval",
				paid: true,
				schema: ResearchSchema,
				progress: (research) => [research.known.event, research.search.event],
				operation: (signal) =>
					retrieveCandidates(request, intent, userId, token, signal),
			});
			const curated = await executeStage(worker, id, owner, {
				phase: "curation",
				paid: true,
				schema: CuratedSchema,
				progress: (output) => [
					{ kind: "name", name: output.name },
					{ kind: "description", description: output.description },
					...output.picks.slice(0, request.trackCount).map((song) => ({
						...song,
						kind: "song" as const,
						origin: "pick" as const,
					})),
				],
				operation: (signal) => curatePicks(request, research, userId, signal),
			});
			const resolved = await executeStage(worker, id, owner, {
				phase: "resolution",
				paid: false,
				schema: ResolvedSchema,
				operation: (signal, attempt) =>
					resolveRecordings(
						curated,
						research.intent,
						request.trackCount,
						token,
						signal,
						(line) =>
							append(
								"resolution",
								attempt,
							)(
								line.kind === "song" ? annotateRecording(line, research) : line,
							),
					),
			});
			whileRunning = await storedSentinels(client, ["generation_checkpoint"]);
			if (ending === "failed") throw new Error("Evidence sources are down");
			if (ending !== "completed") return;
			const checked = await executeStage(worker, id, owner, {
				phase: "checking",
				paid: false,
				schema: CheckedSchema,
				operation: (signal, attempt) =>
					checkEvidence(
						resolved,
						research,
						request,
						userId,
						signal,
						append("checking", attempt),
					),
			});
			const repaired = await executeStage(worker, id, owner, {
				phase: "repair",
				paid: true,
				schema: CheckedSchema,
				operation: (signal, attempt) =>
					repairChecked(
						checked,
						research,
						request,
						userId,
						token,
						signal,
						append("repair", attempt),
					),
			});
			await executeStage(worker, id, owner, {
				phase: "rerank",
				paid: true,
				schema: CheckedSchema,
				operation: (signal, attempt) =>
					rerankChecked(
						repaired,
						research,
						request,
						userId,
						signal,
						append("rerank", attempt),
					),
			});
			await worker.finalize(id, owner);
		} catch {
			await worker.fail(id, owner, {
				code: "unavailable",
				message: "Generation could not finish.",
			});
		}
	});
	const created = await generation.create(userId, crypto.randomUUID(), {
		prompt: BRIEF,
		trackCount: 3,
		creativity: "balanced",
		engine: "gemini",
		purpose: "discover",
	});
	return {
		client,
		generation,
		created,
		userId,
		whileRunning: () => whileRunning,
	};
}

test.each(["completed", "failed", "cancelled", "abandoned"] as const)(
	"a %s generation's checkpoints keep no Spotify content once it ends",
	async (ending) => {
		const { client, generation, created, userId, whileRunning } =
			await checkpointedGeneration(ending);
		try {
			// While it ran, its checkpoints held the recordings it resolved, so a
			// redelivered stage could resume from them.
			expect(whileRunning()).toEqual(
				expect.arrayContaining([
					"ZZSPOTIFYID3K in generation_checkpoint.output",
					"ZZISRC3K in generation_checkpoint.output",
				]),
			);
			if (ending === "cancelled")
				await generation.cancel(userId, created.playlist.id);
			if (ending === "abandoned") {
				setSystemTime(Date.now() + 11 * 60_000);
				expect(await generation.recover()).toMatchObject({ interrupted: 1 });
			}
			const ended = await generation.observe(userId, created.playlist.id);
			expect(ended?.generation?.state.status).toBe(
				ending === "abandoned" ? "failed" : ending,
			);
			expect(await storedSentinels(client, ["generation_checkpoint"])).toEqual(
				[],
			);
			expect(await generationStateLeaks(client)).toEqual([]);
		} finally {
			setSystemTime();
			client.close();
		}
	},
);

// Drafts and generation state: a generation, running or finished, keeps only
// the Spotify id of each slot's recording, and familiarity stays with the
// session that watched it.

const GENERATION_TABLES = [
	"playlist_draft",
	"playlist_generation",
	"generation_run",
] as const;

const REQUEST = {
	prompt: BRIEF,
	trackCount: 3,
	creativity: "balanced",
	engine: "gemini",
	purpose: "discover",
} as const;

const parsed = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
};

/** The value with each slot's Spotify id left out, the one place a sentinel may be stored. */
const withoutSlotIds = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(withoutSlotIds)
		: value && typeof value === "object"
			? Object.fromEntries(
					Object.entries(value).map(([key, inner]) => [
						key,
						key === "songs" && Array.isArray(inner)
							? inner.map(({ songId: _, ...song }) => withoutSlotIds(song))
							: withoutSlotIds(inner),
					]),
				)
			: value;

/** Every sentinel, and any familiarity, a draft or generation state row holds. */
async function generationStateLeaks(client: import("@libsql/client").Client) {
	const found: string[] = [];
	for (const table of GENERATION_TABLES) {
		const { rows, columns } = await client.execute(`SELECT * FROM "${table}"`);
		for (const row of rows)
			for (const column of columns) {
				const stored = JSON.stringify(
					withoutSlotIds(parsed(String(row[column] ?? ""))),
				);
				for (const sentinel of [...SPOTIFY_SENTINELS, '"familiarity"'])
					if (stored.includes(sentinel))
						found.push(`${sentinel} in ${table}.${column}`);
			}
	}
	return found;
}

/**
 * What the code before story 8 (14f0d5b) requires of a stored draft's song,
 * copied here: a release that fails can roll back to it, and it must still
 * open every draft and generation state the app stores now.
 */
const PreviousStoredSong = z.object({
	id: z.string().trim().min(1),
	order: z.number(),
	artist: z.string().trim().min(1),
	title: z.string().trim().min(1),
	songId: z.string().nullish(),
	resolution: z
		.object({
			tier: z.enum(RESOLUTION_TIERS),
			drift: z.boolean(),
			isrc: z.string().nullable(),
			attempt: z.enum(RESOLUTION_ATTEMPTS).optional(),
		})
		.optional(),
	origin: z.enum(SONG_ORIGINS).optional(),
	evidence: EvidenceSchema.optional(),
	reason: z.string().optional(),
});

/** Every stored draft or generation state the code before story 8 could not open. */
async function unreadableAfterRollback(
	client: import("@libsql/client").Client,
) {
	const { PlaylistContentsSchema } = await import("~/lib/generation-run");
	const Previous = PlaylistContentsSchema.extend({
		songs: z.array(PreviousStoredSong).max(100),
	});
	const found: string[] = [];
	for (const [table, column] of [
		["playlist_draft", "contents"],
		["playlist_generation", "state"],
	] as const) {
		const { rows } = await client.execute(`SELECT ${column} FROM ${table}`);
		for (const row of rows) {
			const result = Previous.safeParse(JSON.parse(String(row[column])));
			if (!result.success)
				for (const issue of result.error.issues)
					found.push(`${table}.${column} ${issue.path.join(".")}`);
		}
	}
	return [...new Set(found)];
}

/** A migrated database behind the generation workflows and their stores. */
async function durableGenerations() {
	const { RunRepository } = await import("~/server/generation/run-repository");
	const { GenerationRepository } = await import(
		"~/server/generation/repository"
	);
	const { GenerationModule } = await import("~/server/generation/module");
	const { client, db } = await migratedDatabase();
	stores.runs = new RunRepository(db);
	stores.legacy = new GenerationRepository(db);
	return {
		client,
		module: (start: (id: string) => Promise<unknown>) =>
			new GenerationModule(db, start),
	};
}

test("a finished generation keeps only Spotify ids in its draft and state, and reopens without familiarity", async () => {
	// The Workflow event log keeps every step's arguments and result after the
	// run ends, so record them as the runtime would.
	const steps = {
		...(await import("~/workflows/checkpointed-generation/steps")),
	};
	const eventLog: string[] = [];
	mock.module("~/workflows/checkpointed-generation/steps", () =>
		Object.fromEntries(
			Object.entries(steps).map(([name, step]) => [
				name,
				async (...args: unknown[]) => {
					const result = await (step as (...a: unknown[]) => unknown)(...args);
					eventLog.push(JSON.stringify({ name, args, result }) ?? "");
					return result;
				},
			]),
		),
	);
	const { checkpointedGenerationWorkflow } = await import(
		"~/workflows/checkpointed-generation/workflow"
	);
	const { playlistGenerationWorkflow } = await import(
		"~/workflows/playlist-generation/workflow"
	);
	const { TEST_SESSION } = await import("./setup");
	const user = TEST_SESSION.user.id;
	const { client, module } = await durableGenerations();
	const fake = installSentinelProviders(openDatabases);
	try {
		const generation = module(checkpointedGenerationWorkflow);
		const created = await generation.create(user, crypto.randomUUID(), REQUEST);
		// A generation queued by an earlier build finishes on the legacy path.
		const legacyId = crypto.randomUUID();
		await stores.legacy?.create(user, legacyId, REQUEST);
		await playlistGenerationWorkflow(legacyId);

		const finished = await generation.observe(user, created.playlist.id);
		const legacy = await generation.observe(user, legacyId);
		expect(finished?.generation?.state.status).toBe("completed");
		expect(legacy?.playlist.generation.status).toBe("complete");
		for (const snapshot of [finished, legacy]) {
			const songs = snapshot?.playlist.songs ?? [];
			expect(songs).toHaveLength(3);
			expect(
				songs.every((song) => String(song.songId).startsWith("ZZSPOTIFYID3K")),
			).toBe(true);
			expect(songs.map((song) => song.familiarity)).toEqual([
				undefined,
				undefined,
				undefined,
			]);
		}
		expect(await generationStateLeaks(client)).toEqual([]);
		expect(await unreadableAfterRollback(client)).toEqual([]);
		expect(thirdPartyLeaks(fake)).toEqual([]);
		expect(eventLog.map((entry) => JSON.parse(entry).name)).toContain(
			"checkEvidenceStep",
		);
		expect(
			eventLog.flatMap((entry) =>
				SPOTIFY_SENTINELS.filter((sentinel) => entry.includes(sentinel)),
			),
		).toEqual([]);
	} finally {
		mock.module("~/workflows/checkpointed-generation/steps", () => steps);
		client.close();
	}
});

test("a generation stopped after resolution keeps only Spotify ids, while its listener still sees what they know", async () => {
	const steps = await import("~/workflows/checkpointed-generation/steps");
	const { TEST_SESSION } = await import("./setup");
	const user = TEST_SESSION.user.id;
	const { client, module } = await durableGenerations();
	installSentinelProviders();
	try {
		const generation = module(async () => {});
		const created = await generation.create(user, crypto.randomUUID(), REQUEST);
		const id = created.generation?.id ?? "";
		await steps.interpretIntentStep(id);
		await steps.retrieveCandidatesStep(id);
		await steps.curatePicksStep(id);
		await steps.resolveRecordingsStep(id);

		// Each recording streams before resolution's checkpoint completes; until
		// then its marker is left out rather than guessed from the pick alone.
		const resolution = `${id}:resolution`;
		const completed = await client.execute({
			sql: "SELECT completed_at FROM generation_checkpoint WHERE id = ?",
			args: [resolution],
		});
		await client.execute({
			sql: "UPDATE generation_checkpoint SET completed_at = NULL WHERE id = ?",
			args: [resolution],
		});
		const streaming = await generation.observe(user, created.playlist.id);
		const streamed = (streaming?.playlist.songs ?? []).filter(
			(song) => song.songId,
		);
		expect(streamed.length).toBeGreaterThan(0);
		expect(streamed.map((song) => song.familiarity)).toEqual(
			streamed.map(() => undefined),
		);
		await client.execute({
			sql: "UPDATE generation_checkpoint SET completed_at = ? WHERE id = ?",
			args: [completed.rows[0]?.completed_at ?? null, resolution],
		});

		const running = await generation.observe(user, created.playlist.id);
		expect(running?.generation?.state).toEqual({
			status: "running",
			phase: "resolution",
		});
		expect(
			running?.playlist.songs
				.toSorted((a, b) => a.order - b.order)
				.map((song) => [song.artist, song.familiarity]),
		).toEqual([
			["Artist A", "new"],
			["Artist B", "known-artist"],
			["Artist C", "new"],
		]);
		expect(await generationStateLeaks(client)).toEqual([]);
		expect(await unreadableAfterRollback(client)).toEqual([]);
	} finally {
		client.close();
	}
});

// Story 8: what drafts, generation state and finished generations stored
// before they kept only Spotify ids is scrubbed by a migration.

const SCRUB = "migrations/0009_scrub_spotify_content.sql";
const BEFORE_SCRUB = "0008_song_persisted_fields";

const legacyEvidence = {
	firstReleaseYear: { value: 1984, source: "musicbrainz" },
	artistCountry: null,
	credits: { value: ["Artist 1"], source: "musicbrainz" },
	instrumental: { value: true, source: "lrclib" },
	tempo: { value: 118.5, source: "deezer" },
	gain: null,
	version: null,
	tags: { value: ["synthwave"], source: "lastfm" },
	listeners: { value: 1200, source: "lastfm" },
	sources: {
		musicbrainz: "ok",
		lrclib: "ok",
		deezer: "ok",
		lastfm: "ok",
		listenbrainz: "unknown",
	},
	matchedBy: { musicbrainz: "isrc" },
};

/** A resolved slot as a draft stored it, with all Spotify said and what the listener knows. */
const legacyResolved = (order: number) => ({
	id: `slot-${order}`,
	order,
	artist: `Artist ${order}`,
	title: `Title ${order}`,
	songId: "ZZSPOTIFYID3K",
	albumImage: "https://i.scdn.co/image/ZZIMAGE3K",
	albumTitle: "ZZ-SPOTIFY-ALBUM-3K",
	albumYear: 1984,
	spotifyRecording: {
		title: "ZZ-SPOTIFY-TITLE-3K",
		artists: ["ZZ-SPOTIFY-ARTIST-3K"],
		albumId: "ZZSPOTIFYALBUMID3K",
		durationMs: 245000,
	},
	resolution: {
		tier: "exact",
		drift: false,
		isrc: "ZZISRC3K",
		attempt: "retry",
	},
	origin: "pick",
	source: "recall",
	candidate: "tag",
	familiarity: "known",
	evidence: legacyEvidence,
	reason: "A night-drive pulse",
});

/** A slot Spotify never resolved, as a draft stored it: no Spotify Content. */
const legacyUnresolved = (order: number) => ({
	id: `slot-${order}`,
	order,
	artist: `Artist ${order}`,
	title: `Title ${order}`,
	songId: null,
	albumImage: null,
	albumTitle: null,
	albumYear: null,
	resolution: { tier: "unresolved", drift: false, isrc: null },
	source: "candidates",
});

const legacyContents = (songs: object[]) => ({
	name: "Night drive",
	id: "playlist-id",
	description: "Synthwave after dark",
	length: songs.length,
	isExported: false,
	isSavedForLater: false,
	songs,
	avoidedSongs: ["Artist 9 - Title 9"],
	brief: { prompt: BRIEF, engine: "gemini", creativity: "balanced" },
	purpose: "discover",
});

const WITH_SPOTIFY = legacyContents([
	legacyResolved(1),
	{
		...legacyResolved(2),
		resolution: { tier: "fuzzy", drift: true, isrc: "ZZISRC3K" },
		origin: undefined,
		familiarity: "new",
		reason: undefined,
	},
	legacyUnresolved(3),
]);
const WITHOUT_SPOTIFY = legacyContents([legacyUnresolved(1)]);

test("a browser draft saved by an earlier build is written back with only Spotify ids", async () => {
	const { restoreDraft, serializeDraft } = await import(
		"~/lib/playlist-generation"
	);
	const restored = restoreDraft(JSON.stringify(WITH_SPOTIFY));
	expect(restored.songs.map((song) => song.songId)).toContain("ZZSPOTIFYID3K");

	const rewritten = JSON.stringify(
		withoutSlotIds(parsed(serializeDraft(restored))),
	);
	expect(
		[...SPOTIFY_SENTINELS, '"familiarity"', "ZZISRC3K"].filter((sentinel) =>
			rewritten.includes(sentinel),
		),
	).toEqual([]);
});

/** Each finished or running generation, its draft, and what its checkpoints hold. */
const RUNS = {
	completed: { status: "completed", phase: "finalization" },
	failed: {
		status: "failed",
		phase: "resolution",
		failure: { code: "unavailable", message: "Spotify is unavailable." },
	},
	cancelled: { status: "cancelled", phase: "checking" },
	running: { status: "running", phase: "resolution" },
} as const;

const SPOTIFY_FREE_OUTPUTS: Record<string, unknown> = {
	intent: { genres: ["synthwave"], vocals: "none" },
	curation: { picks: [{ artist: "Artist 1", title: "Title 1" }] },
	finalization: { songIds: ["slot-1"] },
};
const knownSet = [
	{
		id: "ZZLIBRARYID7Q",
		isrc: "ZZLIBRARYISRC7Q",
		title: "ZZ-LIBRARY-TITLE-7Q",
		artists: ["ZZ-LIBRARY-ARTIST-7Q"],
	},
];
const checkpointOutput = (phase: string) =>
	SPOTIFY_FREE_OUTPUTS[phase] ??
	(phase === "retrieval"
		? { known: knownSet }
		: { recordings: [legacyResolved(1)] });

/**
 * Rows as code before story 8 writes them, in a database migrated up to the
 * scrub or, for a release that rolled back or had not deployed yet, past it.
 */
async function legacyDatabase(through = BEFORE_SCRUB) {
	const { ActivePhaseSchema, PlaylistContentsSchema } = await import(
		"~/lib/generation-run"
	);
	const { TEST_SESSION } = await import("./setup");
	const user = TEST_SESSION.user.id;
	const { client } = await migratedDatabase(through);
	const insert = (table: string, row: Record<string, unknown>) =>
		client.execute({
			sql: `INSERT INTO "${table}" (${Object.keys(row).map((column) => `"${column}"`)}) VALUES (${Object.keys(row).map(() => "?")})`,
			args: Object.values(row).map((value) =>
				value !== null && typeof value === "object"
					? JSON.stringify(value)
					: (value as string | number | null),
			),
		});
	const drafts: Record<string, unknown> = {
		"draft-completed": WITH_SPOTIFY,
		"draft-failed": WITHOUT_SPOTIFY,
		"draft-cancelled": PlaylistContentsSchema.parse(WITH_SPOTIFY),
		"draft-running": WITH_SPOTIFY,
	};
	for (const [id, contents] of Object.entries(drafts))
		await insert("playlist_draft", {
			id,
			user_id: user,
			contents,
			created_at: 1,
			updated_at: 1,
		});
	for (const [status, state] of Object.entries(RUNS)) {
		await insert("generation_run", {
			id: `run-${status}`,
			playlist_id: `draft-${status}`,
			user_id: user,
			request_key: status,
			state,
			created_at: 1,
			updated_at: 1,
		});
		for (const phase of ActivePhaseSchema.options)
			await insert("generation_checkpoint", {
				id: `run-${status}:${phase}`,
				run_id: `run-${status}`,
				phase,
				attempt: "attempt",
				paid: 0,
				deadline: 1,
				completed_at: 1,
				output:
					status === "cancelled" && phase === "checking"
						? null
						: checkpointOutput(phase),
			});
	}
	await insert("playlist_generation", {
		id: "generation-with-spotify",
		user_id: user,
		state: { ...WITH_SPOTIFY, generation: { status: "complete" } },
		created_at: 1,
		updated_at: 1,
	});
	await insert("playlist_generation", {
		id: "generation-without-spotify",
		user_id: user,
		state: { ...WITHOUT_SPOTIFY, generation: { status: "kept" } },
		created_at: 1,
		updated_at: 1,
	});
	await insert("playlist", {
		id: "saved-playlist",
		user_id: user,
		prompt: BRIEF,
		length: 2,
		name: "Night drive",
		description: "Synthwave after dark",
	});
	await insert("song", {
		id: "saved-before",
		playlist_id: "saved-playlist",
		order: 1,
		title: "Title 1",
		artist: "Artist 1",
		song_id: "ZZSPOTIFYID3K",
		album_title: "ZZ-SPOTIFY-ALBUM-3K",
		album_image: "https://i.scdn.co/image/ZZIMAGE3K",
		album_year: 1984,
	});
	await insert("song", {
		id: "saved-now",
		playlist_id: "saved-playlist",
		order: 2,
		title: "Title 2",
		artist: "Artist 2",
		song_id: "ZZSPOTIFYID3K",
		origin: "pick",
		reason: "A night-drive pulse",
	});
	const rows = async (table: string) => {
		const { rows, columns } = await client.execute(
			`SELECT * FROM ${table} ORDER BY id`,
		);
		return Object.fromEntries(
			rows.map((row) => [
				String(row.id),
				Object.fromEntries(columns.map((column) => [column, row[column]])),
			]),
		);
	};
	const scrub = async () =>
		client.executeMultiple(await Bun.file(SCRUB).text());
	return { client, rows, scrub };
}

test("the migration leaves drafts and generation state as they are now stored, and the rest untouched", async () => {
	const { PlaylistContentsSchema } = await import("~/lib/generation-run");
	const { PersistedDraftSchema } = await import("~/lib/playlist-generation");
	const { client, rows, scrub } = await legacyDatabase();
	try {
		const stored = async () => ({
			drafts: await rows("playlist_draft"),
			generations: await rows("playlist_generation"),
			runs: await rows("generation_run"),
		});
		const before = await stored();
		await scrub();
		const once = await stored();
		await scrub();
		expect(await stored()).toEqual(once);

		expect(await generationStateLeaks(client)).toEqual([]);
		// Each is stored as the app stores it now, which the code before story 8
		// also opens if a release rolls back.
		const asStored = (value: unknown) => JSON.parse(JSON.stringify(value));
		for (const id of ["draft-completed", "draft-running"])
			expect(JSON.parse(String(once.drafts[id]?.contents))).toStrictEqual(
				asStored(PlaylistContentsSchema.parse(WITH_SPOTIFY)),
			);
		expect(
			JSON.parse(String(once.generations["generation-with-spotify"]?.state)),
		).toStrictEqual(
			asStored(
				PersistedDraftSchema.parse({
					...WITH_SPOTIFY,
					generation: { status: "complete" },
				}),
			),
		);
		expect(await unreadableAfterRollback(client)).toEqual([]);
		for (const id of ["draft-failed", "draft-cancelled"])
			expect(once.drafts[id]).toEqual(before.drafts[id]);
		expect(once.generations["generation-without-spotify"]).toEqual(
			before.generations["generation-without-spotify"],
		);
		expect(once.runs).toEqual(before.runs);

		for (const draft of Object.values(once.drafts))
			PlaylistContentsSchema.parse(JSON.parse(String(draft.contents)));
		for (const generation of Object.values(once.generations))
			PersistedDraftSchema.parse(JSON.parse(String(generation.state)));
	} finally {
		client.close();
	}
});

test("the migration empties finished generations' Spotify-bearing checkpoints and leaves running ones to resume", async () => {
	const { client, rows, scrub } = await legacyDatabase();
	try {
		const before = await rows("generation_checkpoint");
		await scrub();
		const once = await rows("generation_checkpoint");
		await scrub();
		expect(await rows("generation_checkpoint")).toEqual(once);

		for (const [id, row] of Object.entries(before)) {
			const finished = !id.startsWith("run-running:");
			const holdsSpotify = SPOTIFY_SENTINELS.some((sentinel) =>
				String(row.output ?? "").includes(sentinel),
			);
			expect(once[id]).toEqual(
				finished && holdsSpotify ? { ...row, output: null } : row,
			);
		}
	} finally {
		client.close();
	}
});

test("the migration empties saved songs' Spotify album columns and leaves songs saved without them untouched", async () => {
	const { client, rows, scrub } = await legacyDatabase();
	try {
		const before = await rows("song");
		await scrub();
		const once = await rows("song");
		await scrub();
		expect(await rows("song")).toEqual(once);

		expect(await storedSentinels(client, ["song"])).toEqual([]);
		expect(once["saved-before"]).toEqual({
			...before["saved-before"],
			album_title: null,
			album_image: null,
			album_year: null,
		});
		expect(once["saved-now"]).toEqual(before["saved-now"]);
	} finally {
		client.close();
	}
});

const CONTRACT = "migrations/0010_drop_song_album_columns.sql";

test("the contract migration drops the album columns and scrubs what earlier code stored during the release", async () => {
	const { PlaylistContentsSchema } = await import("~/lib/generation-run");
	const { PersistedDraftSchema } = await import("~/lib/playlist-generation");
	const { client, rows } = await legacyDatabase("0009_scrub_spotify_content");
	try {
		const before = {
			songs: await rows("song"),
			checkpoints: await rows("generation_checkpoint"),
		};
		await client.executeMultiple(await Bun.file(CONTRACT).text());

		const { rows: columns } = await client.execute(
			"SELECT name FROM pragma_table_info('song')",
		);
		expect(columns.map((column) => String(column.name))).toEqual([
			"id",
			"playlist_id",
			"order",
			"title",
			"artist",
			"song_id",
			"origin",
			"resolution",
			"reason",
			"evidence",
		]);
		const songs = await rows("song");
		for (const [id, song] of Object.entries(before.songs)) {
			const { album_title, album_image, album_year, ...kept } = song;
			expect(songs[id]).toEqual(kept);
		}

		expect(await generationStateLeaks(client)).toEqual([]);
		const drafts = await rows("playlist_draft");
		for (const draft of Object.values(drafts))
			PlaylistContentsSchema.parse(JSON.parse(String(draft.contents)));
		for (const generation of Object.values(await rows("playlist_generation")))
			PersistedDraftSchema.parse(JSON.parse(String(generation.state)));

		const checkpoints = await rows("generation_checkpoint");
		for (const [id, row] of Object.entries(before.checkpoints)) {
			const finished = !id.startsWith("run-running:");
			const holdsSpotify = SPOTIFY_SENTINELS.some((sentinel) =>
				String(row.output ?? "").includes(sentinel),
			);
			expect(checkpoints[id]).toEqual(
				finished && holdsSpotify ? { ...row, output: null } : row,
			);
		}
	} finally {
		client.close();
	}
});
