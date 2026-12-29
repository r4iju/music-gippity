// Fakes for the three upstream services, applied at the global fetch boundary.
// Each fake answers in the provider's real wire format so the routes' stream
// parsing is exercised end to end.

export interface RecordedRequest {
	url: string;
	headers: Record<string, string>;
	body: Record<string, unknown>;
}

export interface FakeProviders {
	/** Every provider call except brief reads and scene plans, which land in their own lists. */
	requests: RecordedRequest[];
	/** The intent reads the route made before generating, one per request. */
	intentReads: RecordedRequest[];
	/** The scene plans the route asked the curator for, on either engine. */
	scenePlans: RecordedRequest[];
	openai: (prompt: string) => Response;
	gemini: (prompt: string) => Response;
	/** Receives the brief; by default the read fails and the intent is null. */
	intent: (brief: string) => Response;
	/**
	 * Receives the brief and returns the scene plan text, streamed in the
	 * engine's wire format; by default the plan names no tags or labels. A
	 * widened plan request also receives the original plan and the reason.
	 */
	scene: (brief: string, widen?: WidenRequest) => string;
	/** Receives the decoded search query, e.g. `artist:X track:Y` or `X Y`. */
	spotify: (query: string) => Response | Promise<Response>;
	/** Saved tracks, GET /v1/me/tracks, by page offset. */
	library: (offset: number) => Response | Promise<Response>;
	/** Top tracks, GET /v1/me/top/tracks, by time range. */
	topTracks: (range: string) => Response;
	/** Recently played, GET /v1/me/player/recently-played. */
	recent: () => Response;
	/** Get Track, GET /v1/tracks/{id}; by default Spotify knows no such recording. */
	track: (id: string, market: string | null) => Response | Promise<Response>;
	/**
	 * Get Several Tracks, GET /v1/tracks?ids=; by default each id is answered
	 * as Get Track answers it, and one Spotify does not know is null.
	 */
	tracks: (
		ids: string[],
		market: string | null,
	) => Response | Promise<Response>;
	/**
	 * Evidence providers receive what they were asked about, the pick; by
	 * default they know no record. A MusicBrainz recording search, in its
	 * ws/2 JSON shape.
	 */
	musicbrainz: (pick: AskedPick) => Response | Promise<Response>;
	/** MusicBrainz artist and release searches; by default they find nothing. */
	musicbrainzSearch: (
		entity: "artist" | "release",
		query: string,
	) => Response | Promise<Response>;
	/** An LRCLIB search, answered with a list of records. */
	lrclib: (pick: AskedPick) => Response | Promise<Response>;
	/** A Deezer plain-text search, read like a plain-text Spotify query. */
	deezer: (pick: AskedPick) => Response | Promise<Response>;
	listenbrainz: (asked: ListenBrainzRequest) => Response | Promise<Response>;
}

/** A ListenBrainz call: the endpoint, and the tag or MBIDs it is about. */
export interface ListenBrainzRequest {
	path: string;
	tag: string | null;
	mbids: string[];
	inc: unknown;
}

/** The artist and title an open database was asked about. */
export interface AskedPick {
	artist: string;
	title: string;
}

/** What a widened scene-plan request adds to the plan request. */
export interface WidenRequest {
	plan: { tags: string[]; area: string | null; labels: string[] };
	reason: string;
}

const JSON_HEADERS = { "Content-Type": "application/json" };
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

export const notFound = () => json({ error: "not found" }, 404);

/** A MusicBrainz artist search result, in the ws/2 JSON shape. */
export function musicbrainzArtists(
	artists: { id: string; name: string; area?: string; tags?: string[] }[],
) {
	return json({
		artists: artists.map((artist) => ({
			id: artist.id,
			name: artist.name,
			area: artist.area ? { name: artist.area } : null,
			tags: (artist.tags ?? []).map((name, i) => ({ name, count: 10 - i })),
		})),
	});
}

/** A MusicBrainz release search result: each release credits the given artists. */
export function musicbrainzReleases(credits: { id: string; name: string }[][]) {
	return json({
		releases: credits.map((artists) => ({
			"artist-credit": artists.map((artist) => ({ artist })),
		})),
	});
}

export interface FakeMusicBrainzRecording {
	mbid?: string;
	title: string;
	credits: string[];
	isrcs?: string[];
	lengthMs?: number;
	firstReleaseDate?: string;
	/** Each credited artist's country, which only an artist lookup returns. */
	country?: string;
}

/** A MusicBrainz recording search result, in the ws/2 JSON shape. */
export function musicbrainzRecordings(recordings: FakeMusicBrainzRecording[]) {
	return json({
		count: recordings.length,
		recordings: recordings.map((recording, r) => ({
			id: recording.mbid ?? `mb-${r + 1}`,
			title: recording.title,
			...(recording.lengthMs ? { length: recording.lengthMs } : {}),
			"first-release-date": recording.firstReleaseDate ?? "2010-01-01",
			...(recording.isrcs ? { isrcs: recording.isrcs } : {}),
			"artist-credit": recording.credits.map((name, i) => ({
				name,
				artist: {
					id: `artist-${name.replace(/\W+/g, "-").toLowerCase()}-${i + 1}`,
					name,
					...(recording.country ? { country: recording.country } : {}),
				},
			})),
		})),
	});
}

/** One recording of the pick asked about, credited to its artist unless told otherwise. */
export function musicbrainzRecording(
	pick: AskedPick,
	{
		firstReleaseDate = "2010-01-01",
		country = "FR",
		...rest
	}: Partial<FakeMusicBrainzRecording> = {},
) {
	return musicbrainzRecordings([
		{
			title: pick.title,
			credits: [pick.artist],
			firstReleaseDate,
			country,
			...rest,
		},
	]);
}

/** An LRCLIB search answer with one record of the pick; lyrics text means it is sung. */
export function lrclibRecord(
	pick: AskedPick,
	{
		instrumental = false,
		plainLyrics = "",
		durationSeconds = 240,
	}: {
		instrumental?: boolean;
		plainLyrics?: string;
		durationSeconds?: number;
	} = {},
) {
	return json([
		{
			id: 1,
			trackName: pick.title,
			artistName: pick.artist,
			albumName: "Album",
			duration: durationSeconds,
			instrumental,
			plainLyrics: instrumental ? null : plainLyrics || null,
			syncedLyrics: null,
		},
	]);
}

export interface FakeDeezerTrack {
	id?: number;
	artist: string;
	title: string;
	isrc?: string;
	durationSeconds?: number;
	bpm?: number;
	gain?: number;
	titleVersion?: string;
	rank?: number;
}

/**
 * A Deezer search answer. Tempo and gain are only in a track's own record,
 * which the fake serves by id from the tracks its searches returned.
 */
export function deezerTracks(tracks: FakeDeezerTrack[]) {
	return json({
		data: tracks.map((track, i) => ({
			id: track.id ?? i + 1,
			title: track.title,
			title_version: track.titleVersion ?? "",
			isrc: track.isrc ?? `DZ${i + 1}`,
			duration: track.durationSeconds ?? 240,
			rank: track.rank ?? 1000,
			bpm: track.bpm ?? 120,
			gain: track.gain ?? -7.5,
			artist: { name: track.artist },
			album: { title: "Album" },
		})),
		total: tracks.length,
	});
}

/** A Deezer search answer with one track of the pick. */
export function deezerTrack(
	pick: AskedPick,
	options: Omit<FakeDeezerTrack, "artist" | "title"> = {},
) {
	return deezerTracks([{ ...pick, ...options }]);
}

/** The id the fake ListenBrainz gives a chart's track. */
export const chartMbid = (artist: string, title: string) =>
	`chart/${artist}/${title}`;

/**
 * A ListenBrainz API: tracks by the tag they carry, most voted for first,
 * tags by recording, and listeners by recording or artist. Anything it does
 * not know is left out of the answer.
 */
export function listenbrainzApi({
	charts = {},
	recordings = () => undefined,
	artists = () => undefined,
	tags = () => [],
	guests = {},
}: {
	charts?: Record<string, [artist: string, title: string][]>;
	recordings?: (mbid: string) => number | undefined;
	artists?: (mbid: string) => number | undefined;
	tags?: (mbid: string) => string[];
	/** Further credited artists by track title. */
	guests?: Record<string, string[]>;
}) {
	const votes = (names: string[]) =>
		names.map((tag, i) => ({ tag, count: names.length - i }));
	return ({ path, tag, mbids, inc }: ListenBrainzRequest): Response => {
		switch (path) {
			case "/lb-radio/tags": {
				const tracks = charts[tag ?? ""] ?? [];
				return json(
					tracks.map(([artist, title], i) => ({
						recording_mbid: chartMbid(artist, title),
						tag_count: tracks.length - i,
						percent: 1,
						source: "recording",
					})),
				);
			}
			case "/popularity/recording":
				return json(
					mbids.map((mbid) => ({
						recording_mbid: mbid,
						total_user_count: recordings(mbid) ?? null,
					})),
				);
			case "/popularity/artist":
				return json(
					mbids.map((mbid) => ({
						artist_mbid: mbid,
						total_user_count: artists(mbid) ?? null,
					})),
				);
			case "/metadata/recording/":
				return json(
					Object.fromEntries(
						mbids.map((mbid) => {
							const [, artist = "", title = ""] = mbid.split("/");
							return [
								mbid,
								{
									recording: { name: title },
									...(inc === "artist" && {
										artist: {
											artists: [artist, ...(guests[title] ?? [])].map(
												(name) => ({ artist_mbid: `artist/${name}`, name }),
											),
										},
									}),
									...(inc === "tag" && {
										tag: { artist: [], recording: votes(tags(mbid)) },
									}),
								},
							];
						}),
					),
				);
			default:
				return notFound();
		}
	};
}

const encoder = new TextEncoder();

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

export const OPENAI_USAGE = {
	prompt_tokens: 120,
	completion_tokens: 45,
	total_tokens: 165,
};

/**
 * OpenAI Chat Completions SSE stream, one token-ish delta per event, followed
 * by the usage-only chunk that stream_options.include_usage produces.
 */
export function openaiStream(
	text: string,
	{ chunkSize = 7, withUsage = true } = {},
): Response {
	const events: string[] = [];
	for (let i = 0; i < text.length; i += chunkSize) {
		const delta = text.slice(i, i + chunkSize);
		events.push(
			`data: ${JSON.stringify({
				id: "chatcmpl-1",
				object: "chat.completion.chunk",
				created: 0,
				model: "fake",
				system_fingerprint: null,
				choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
			})}\n\n`,
		);
	}
	if (withUsage) {
		events.push(
			`data: ${JSON.stringify({
				id: "chatcmpl-1",
				object: "chat.completion.chunk",
				created: 0,
				model: "fake",
				choices: [],
				usage: OPENAI_USAGE,
			})}\n\n`,
		);
	}
	events.push("data: [DONE]\n\n");
	return new Response(streamOf(events), {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

export const GEMINI_USAGE = {
	promptTokenCount: 12,
	candidatesTokenCount: 34,
	thoughtsTokenCount: 5,
	totalTokenCount: 51,
};

/**
 * Gemini streamGenerateContent: a JSON array of candidate chunks. Like the
 * real stream, an early chunk already carries the usage counted so far.
 */
export function geminiStream(text: string, chunkSize = 11): Response {
	const parts: string[] = [];
	for (let i = 0; i < text.length; i += chunkSize) {
		parts.push(
			JSON.stringify({
				candidates: [
					{ content: { parts: [{ text: text.slice(i, i + chunkSize) }] } },
				],
				...(i === 0
					? {
							usageMetadata: {
								promptTokenCount: GEMINI_USAGE.promptTokenCount,
								candidatesTokenCount: 1,
								totalTokenCount: GEMINI_USAGE.promptTokenCount + 1,
							},
						}
					: {}),
			}),
		);
	}
	parts.push(
		JSON.stringify({
			candidates: [
				{ content: { parts: [{ text: "" }] }, finishReason: "STOP" },
			],
			usageMetadata: GEMINI_USAGE,
		}),
	);
	const raw = ["[", parts.join(","), "]"].map((s) => s);
	return new Response(streamOf(raw), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

export function spotifyNoMatch(): Response {
	return Response.json({ tracks: { items: [] } });
}

/** The artist the app asked for, from either query form the app sends. */
export function artistOf(query: string): string {
	const fielded = /^artist:(.*) track:/.exec(query);
	return fielded?.[1] ?? query.split(" ").slice(0, -1).join(" ");
}

/** The title the app asked for; plain-text queries end with a one-word title. */
export function titleOf(query: string): string {
	const fielded = /^artist:.* track:(.*)$/.exec(query);
	return fielded?.[1] ?? query.split(" ").at(-1) ?? "";
}

export interface FakeTrack {
	id: string;
	name: string;
	artist: string;
	/** Further credited artists after `artist`. */
	featuring?: string[];
	releaseDate?: string;
	isrc?: string | null;
	albumId?: string;
	/** Spotify's `is_playable` for the searched market; absent when unset. */
	playable?: boolean;
}

/** Several candidates for one query, in the subset of Spotify's shape the app reads. */
export function spotifyTracks(items: FakeTrack[]): Response {
	return Response.json({
		tracks: {
			items: items.map((item) => ({
				id: item.id,
				name: item.name,
				...(item.playable === undefined ? {} : { is_playable: item.playable }),
				artists: [item.artist, ...(item.featuring ?? [])].map((name) => ({
					name,
				})),
				external_ids:
					item.isrc === null ? {} : { isrc: item.isrc ?? `ISRC-${item.id}` },
				album: {
					id: item.albumId ?? `album-${item.id}`,
					name: "Album",
					release_date: item.releaseDate ?? "1999-01-01",
					images: [{ url: "https://i.scdn.co/image/x" }],
				},
			})),
		},
	});
}

/** A single track by `artist`, in the subset of Spotify's shape the app reads. */
export function spotifyMatch(
	query: string,
	artist: string = artistOf(query),
): Response {
	const id = `sp-${query.replace(/\W+/g, "-").toLowerCase()}`;
	return spotifyTracks([{ id, name: titleOf(query), artist }]);
}

/** Resolves only plain-text queries, simulating a fielded-search miss. */
export function spotifyMatchPlainOnly(query: string): Response {
	return query.startsWith("artist:") ? spotifyNoMatch() : spotifyMatch(query);
}

/** A track the listener already has, in the fields the known set reads. */
export interface KnownTrack {
	id: string;
	artist: string;
	isrc?: string;
}
const knownTrack = ({ id, artist, isrc }: KnownTrack) => ({
	id,
	artists: [{ name: artist }],
	external_ids: isrc ? { isrc } : {},
});

/** One page of saved tracks; `total` is the whole library's size. */
export function savedTracks(tracks: KnownTrack[], total = tracks.length) {
	return Response.json({
		items: tracks.map((track) => ({ track: knownTrack(track) })),
		total,
	});
}

export function topTracks(tracks: KnownTrack[]): Response {
	return Response.json({ items: tracks.map(knownTrack) });
}

export function recentlyPlayed(tracks: KnownTrack[]): Response {
	return Response.json({
		items: tracks.map((track) => ({ track: knownTrack(track) })),
	});
}

/** A failed Spotify call; a rate limit lifts at once so retries cost no time. */
export function spotifyError(status = 429): Response {
	return new Response("rate limited", {
		status,
		headers: status === 429 ? { "Retry-After": "0" } : {},
	});
}

/** A call that never answers, so only the caller's deadline ends it. */
export const hangs = (): Promise<Response> => new Promise(() => {});

const PLAN_TASK = '{"task":"plan-scene"';
export const EMPTY_SCENE = '{"tags":[],"area":null,"labels":[]}';

export function installFakeFetch(
	overrides: Partial<
		Omit<FakeProviders, "requests" | "intentReads" | "scenePlans">
	> = {},
): FakeProviders {
	const fake: FakeProviders = {
		requests: [],
		intentReads: [],
		scenePlans: [],
		openai: overrides.openai ?? (() => openaiStream("")),
		gemini: overrides.gemini ?? (() => geminiStream("")),
		intent: overrides.intent ?? (() => geminiStream("")),
		scene: overrides.scene ?? (() => EMPTY_SCENE),
		spotify: overrides.spotify ?? spotifyMatch,
		library: overrides.library ?? (() => savedTracks([])),
		topTracks: overrides.topTracks ?? (() => topTracks([])),
		recent: overrides.recent ?? (() => recentlyPlayed([])),
		track: overrides.track ?? notFound,
		tracks:
			overrides.tracks ??
			(async (ids, market) =>
				json({
					tracks: await Promise.all(
						ids.map(async (id) => {
							const answer = await fake.track(id, market);
							return answer.ok ? answer.json() : null;
						}),
					),
				})),
		musicbrainz: overrides.musicbrainz ?? notFound,
		musicbrainzSearch:
			overrides.musicbrainzSearch ??
			((entity) =>
				json(entity === "artist" ? { artists: [] } : { releases: [] })),
		lrclib: overrides.lrclib ?? notFound,
		deezer: overrides.deezer ?? notFound,
		listenbrainz: overrides.listenbrainz ?? notFound,
	};

	const scenePlan = (prompt: string) => {
		const request = JSON.parse(prompt) as {
			brief: string;
			widen?: WidenRequest;
		};
		return fake.scene(request.brief, request.widen);
	};

	// What the fake open databases said in searches, for their lookups by
	// the identifiers they issued.
	const musicbrainzArtists = new Map<string, unknown>();
	const deezerCatalogue = new Map<string, unknown>();
	const searched = async (
		answer: Response | Promise<Response>,
		remember: (body: unknown) => unknown,
	) => {
		const response = await answer;
		if (!response.ok) return response;
		const body = remember(await response.json());
		return json(body, response.status);
	};

	const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input.toString();
		const headers = Object.fromEntries(new Headers(init?.headers).entries());
		const body = init?.body
			? (JSON.parse(String(init.body)) as Record<string, unknown>)
			: {};
		const host = new URL(url).hostname;
		if (host === "generativelanguage.googleapis.com") {
			const contents = body.contents as { parts: { text: string }[] }[];
			const prompt = contents[0]?.parts[0]?.text ?? "";
			if (prompt.startsWith('{"task":"read-brief"')) {
				fake.intentReads.push({ url, headers, body });
				return fake.intent(JSON.parse(prompt).brief as string);
			}
			if (prompt.startsWith(PLAN_TASK)) {
				fake.scenePlans.push({ url, headers, body });
				return geminiStream(scenePlan(prompt));
			}
			fake.requests.push({ url, headers, body });
			return fake.gemini(prompt);
		}
		if (host === "api.openai.com") {
			const messages = body.messages as { role: string; content: string }[];
			const prompt = messages.at(-1)?.content ?? "";
			if (prompt.startsWith(PLAN_TASK)) {
				fake.scenePlans.push({ url, headers, body });
				return openaiStream(scenePlan(prompt));
			}
			fake.requests.push({ url, headers, body });
			return fake.openai(prompt);
		}
		fake.requests.push({ url, headers, body });
		if (host === "api.spotify.com") {
			const { pathname, searchParams } = new URL(url);
			if (pathname === "/v1/me/tracks")
				return fake.library(Number(searchParams.get("offset") ?? 0));
			if (pathname === "/v1/me/top/tracks")
				return fake.topTracks(searchParams.get("time_range") ?? "");
			if (pathname === "/v1/me/player/recently-played") return fake.recent();
			const track = /^\/v1\/tracks\/([^/]+)$/.exec(pathname)?.[1];
			if (track) return fake.track(track, searchParams.get("market"));
			if (pathname === "/v1/tracks")
				return fake.tracks(
					(searchParams.get("ids") ?? "").split(","),
					searchParams.get("market"),
				);
			return fake.spotify(searchParams.get("q") ?? "");
		}
		const { pathname, searchParams } = new URL(url);
		if (host === "musicbrainz.org") {
			const entity = pathname.split("/ws/2/")[1] ?? "";
			const query = searchParams.get("query") ?? "";
			if (entity === "artist" || entity === "release")
				return fake.musicbrainzSearch(entity, query);
			if (entity === "recording") {
				const asked = /^recording:"(.*)" AND artist:"(.*)"$/.exec(query);
				if (!asked) throw new Error(`Unexpected MusicBrainz query: ${query}`);
				return searched(
					fake.musicbrainz({ title: asked[1] ?? "", artist: asked[2] ?? "" }),
					(body) => {
						const { recordings = [] } = body as {
							recordings?: {
								"artist-credit": { artist: { id: string; country?: string } }[];
							}[];
						};
						for (const recording of recordings)
							for (const credit of recording["artist-credit"]) {
								const { country, ...artist } = credit.artist;
								musicbrainzArtists.set(artist.id, { ...artist, country });
								credit.artist = artist;
							}
						return body;
					},
				);
			}
			const artist = musicbrainzArtists.get(entity.split("artist/")[1] ?? "");
			if (entity.startsWith("artist/"))
				return artist ? json(artist) : notFound();
		}
		if (host === "lrclib.net" && pathname === "/api/search")
			return fake.lrclib({
				artist: searchParams.get("artist_name") ?? "",
				title: searchParams.get("track_name") ?? "",
			});
		if (host === "api.deezer.com") {
			if (pathname === "/search") {
				const query = searchParams.get("q") ?? "";
				const asked = { artist: artistOf(query), title: titleOf(query) };
				return searched(fake.deezer(asked), (body) => {
					const { data = [] } = body as {
						data?: { id: number; bpm?: number; gain?: number }[];
					};
					for (const track of data) deezerCatalogue.set(`${track.id}`, track);
					return {
						...(body as object),
						data: data.map(({ bpm: _bpm, gain: _gain, ...track }) => track),
					};
				});
			}
			const track = deezerCatalogue.get(pathname.split("/track/")[1] ?? "");
			if (pathname.startsWith("/track/"))
				return track ? json(track) : notFound();
		}
		if (host === "api.listenbrainz.org")
			return fake.listenbrainz({
				path: pathname.slice("/1".length),
				tag: searchParams.get("tag"),
				mbids: (body.recording_mbids ?? body.artist_mbids ?? []) as string[],
				inc: body.inc,
			});
		throw new Error(`Unexpected fetch in test: ${url}`);
	};
	// Like real fetch, an aborted call rejects with the signal's reason.
	globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
		const signal = init?.signal;
		if (!signal) return respond(input, init);
		return Promise.race([
			respond(input, init),
			new Promise<never>((_, reject) => {
				if (signal.aborted) reject(signal.reason);
				signal.addEventListener("abort", () => reject(signal.reason), {
					once: true,
				});
			}),
		]);
	}) as typeof fetch;

	return fake;
}

export async function readNdjson(
	response: Response,
): Promise<Record<string, unknown>[]> {
	const text = await response.text();
	return text
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

export function post(path: string, body: unknown): Request {
	return new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}
