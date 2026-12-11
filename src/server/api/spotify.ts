import type { NotFoundSong, Song } from "~/contexts/playlist-provider";
import type { Intent } from "~/lib/intent";
import {
	baseTitle,
	chooseSearchHit,
	type Resolution,
	releaseYear,
	type SearchHit,
	UNRESOLVED,
} from "~/lib/resolution";
import type { TrackDetails } from "~/lib/spotify-details";
import {
	RateLimitGate,
	SpotifyApiError,
	SpotifyTimeout,
} from "~/server/api/spotify-gate";
import { logger } from "~/utils";

export { SpotifyApiError, SpotifyTimeout } from "~/server/api/spotify-gate";

interface GenericSpotifyResponse<T> {
	body: T;
	headers: globalThis.Headers;
	statusCode: number;
}

// Long enough for a rate-limit hold of a few seconds to lift and the call to
// retry; a listener saving a playlist waits at most this long per call.
const CALL_BUDGET_MS = 10000;
const gate = new RateLimitGate();

async function spotifyApi<T = unknown>(
	path: string,
	token: string,
	method = "GET",
	body?: unknown,
	budgetMs = CALL_BUDGET_MS,
): Promise<GenericSpotifyResponse<T>> {
	const url = `https://api.spotify.com/v1${path}`;
	logger.debug(`Making Spotify API request: [${method}] ${url}`);
	let response: Response;
	try {
		response = await gate.run(async (signal) => {
			const answer = await fetch(url, {
				method,
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: body ? JSON.stringify(body) : undefined,
				signal,
			});
			// The body is read within the budget too: a stalled stream is a
			// timeout, not a call that never ends.
			const text = await answer.text();
			return new Response(text || null, {
				status: answer.status,
				statusText: answer.statusText,
				headers: answer.headers,
			});
		}, budgetMs);
	} catch (err) {
		if (err instanceof SpotifyTimeout)
			logger.warning(`Spotify API call ${err.message}: [${method}] ${url}`);
		else if (err instanceof Error)
			logger.error(`Failed fetching Spotify API [${method}] ${url}`, err);
		throw err;
	}

	logger.debug(
		`Received response: [${method}] ${url} - Status ${response.status}`,
	);

	if (!response.ok) {
		const errorMessage = await response.text();
		logger.error(
			`Spotify API Error: [${method}] ${url} returned status ${response.status}. Message: ${errorMessage}`,
		);
		throw new SpotifyApiError(
			response.status,
			`Spotify API Error. status: ${response.status}, message: ${errorMessage}`,
		);
	}

	let responseBody: T;

	if (response.status === 204) {
		// return empty object for 204 No Content
		responseBody = {} as T;
	} else {
		responseBody = (await response.json()) as T;
	}

	return {
		body: responseBody,
		headers: response.headers,
		statusCode: response.status,
	};
}

type ExternalUrls = {
	spotify: string;
};

type Artist = {
	external_urls: ExternalUrls;
	href: string;
	id: string;
	name: string;
	type: string;
	uri: string;
};

type Album = {
	album_type: string;
	artists: Artist[];
	external_urls: ExternalUrls;
	href: string;
	id: string;
	images: {
		height: number;
		url: string;
		width: number;
	}[];
	name: string;
	release_date: string;
	release_date_precision: string;
	total_tracks: number;
	type: string;
	uri: string;
};

type Track = {
	album: Album;
	artists: Artist[];
	disc_number: number;
	duration_ms: number;
	explicit: boolean;
	external_ids?: {
		isrc?: string;
	};
	external_urls: ExternalUrls;
	href: string;
	id: string;
	is_local: boolean;
	// Sent only when the search names a market: whether the recording plays
	// there.
	is_playable?: boolean;
	name: string;
	track_number: number;
	type: string;
	uri: string;
};

/**
 * The market a listener's token searches in: Spotify reads it from the
 * account. A client-credentials token has no account, so its caller names a
 * country instead.
 */
export const TOKEN_MARKET = "from_token";

type FindTrackProps = {
	song: NotFoundSong;
	token: string;
	intent?: Intent | null;
	/** Where the recording must play; the token's own market by default. */
	market?: string;
};

interface TracksResponseBody {
	tracks: {
		href: string;
		items: Track[];
		limit: number;
		next: string | null;
		offset: number;
		previous: string | null;
		total: number;
	};
}

async function searchTracks(
	query: string,
	token: string,
	market: string,
	budgetMs?: number,
): Promise<Track[]> {
	const response = await spotifyApi<TracksResponseBody>(
		`/search?q=${encodeURIComponent(query)}&type=track&limit=10&market=${encodeURIComponent(market)}`,
		token,
		"GET",
		undefined,
		budgetMs,
	);
	return response.body.tracks.items;
}

/** A recording the listener already has, as the known set keys it. */
export interface KnownRecording {
	// Null for local files in recent plays and songs saved before they resolved.
	id: string | null;
	isrc: string | null;
	artists: string[];
}

type KnownTrack = Pick<Track, "artists" | "external_ids"> & {
	id: string | null;
};
const known = (track: KnownTrack): KnownRecording => ({
	id: track.id,
	isrc: track.external_ids?.isrc ?? null,
	artists: track.artists.map((artist) => artist.name),
});

const LIBRARY_PAGE = 50;
// Enough to recognise a listener's staples. Pages after the first go out a
// few at a time: each generation also needs Spotify's rate budget for
// resolving picks moments later.
const LIBRARY_CAP = 1000;
const LIBRARY_CONCURRENCY = 5;

/** The listener's saved tracks, newest first, up to the cap. */
export async function savedTracks(token: string): Promise<KnownRecording[]> {
	const page = (offset: number) =>
		spotifyApi<{ items: { track: KnownTrack }[]; total: number }>(
			`/me/tracks?limit=${LIBRARY_PAGE}&offset=${offset}`,
			token,
		);
	const first = await page(0);
	const total = Math.min(first.body.total, LIBRARY_CAP);
	const offsets = Array.from(
		{ length: Math.max(0, Math.ceil(total / LIBRARY_PAGE) - 1) },
		(_, index) => (index + 1) * LIBRARY_PAGE,
	);
	const pages = [first];
	for (let i = 0; i < offsets.length; i += LIBRARY_CONCURRENCY)
		pages.push(
			...(await Promise.all(
				offsets.slice(i, i + LIBRARY_CONCURRENCY).map(page),
			)),
		);
	return pages.flatMap((response) =>
		response.body.items.map((item) => known(item.track)),
	);
}

/** The listener's top tracks over the last month and the last six months. */
export async function topTracks(token: string): Promise<KnownRecording[]> {
	const ranges = await Promise.all(
		["short_term", "medium_term"].map((range) =>
			spotifyApi<{ items: KnownTrack[] }>(
				`/me/top/tracks?limit=50&time_range=${range}`,
				token,
			),
		),
	);
	return ranges.flatMap((response) => response.body.items.map(known));
}

/** The listener's last fifty plays. */
export async function recentTracks(token: string): Promise<KnownRecording[]> {
	const response = await spotifyApi<{ items: { track: KnownTrack }[] }>(
		"/me/player/recently-played?limit=50",
		token,
	);
	return response.body.items.map((item) => known(item.track));
}

const toHit = (track: Track): SearchHit => ({
	id: track.id,
	title: track.name,
	artists: track.artists.map((artist) => artist.name),
	releaseDate: track.album.release_date,
	isrc: track.external_ids?.isrc ?? null,
});

export const findSpotifyTrack = async ({
	song,
	token,
	intent = null,
	market = TOKEN_MARKET,
}: FindTrackProps): Promise<Song> => {
	logger.info(`Searching for Spotify track: ${song.artist} - ${song.title}`);
	// The fielded query is precise but strict about spelling; fall back to a
	// plain-text search so deep cuts with slightly different metadata resolve.
	// A clean title match ends the search; anything weaker is kept only until
	// a later query does better.
	const attempts = [
		`artist:${song.artist} track:${song.title}`,
		`${song.artist} ${song.title}`,
		...(baseTitle(song.title) !== song.title
			? [`artist:${song.artist} track:${baseTitle(song.title)}`]
			: []),
	];
	let track: Track | undefined;
	let resolution: Resolution = UNRESOLVED;
	let bestScore = Number.NEGATIVE_INFINITY;
	for (const [index, query] of attempts.entries()) {
		// A recording greyed out in the market is not one the listener can
		// play; one Spotify does not mark is taken as playable.
		const tracks = (await searchTracks(query, token, market)).filter(
			(t) => t.is_playable !== false,
		);
		const best = chooseSearchHit(song, tracks.map(toHit), intent);
		if (!best || best.score <= bestScore) continue;
		track = tracks.find((t) => t.id === best.hit.id);
		resolution = { ...best.resolution, attempt: index ? "retry" : "first" };
		bestScore = best.score;
		if (
			resolution.tier === "exact" ||
			(resolution.tier === "normalized" && !resolution.drift)
		)
			break;
	}

	const trackData: {
		songId: string | null;
		albumTitle: string | null;
		albumYear: number | null;
		albumImage: string | null;
	} = {
		songId: null,
		albumTitle: null,
		albumYear: null,
		albumImage: null,
	};

	if (track) {
		trackData.songId = track.id ?? null;
		trackData.albumImage = track.album.images[0]?.url ?? null;
		trackData.albumTitle = track.album.name;
		trackData.albumYear = releaseYear(track.album.release_date);
		logger.info(
			`Found Spotify track ID ${track.id} for ${song.artist} - ${song.title} (${resolution.tier}${resolution.drift ? ", version drift" : ""})`,
		);
	} else {
		logger.warning(`No Spotify track found for ${song.artist} - ${song.title}`);
	}

	return {
		...song,
		...trackData,
		resolution,
		...(track
			? {
					spotifyRecording: {
						title: track.name,
						artists: track.artists.map((artist) => artist.name),
						albumId: track.album.id,
						durationMs: track.duration_ms,
					},
				}
			: {}),
	};
};

function trackDetails(track: Track): TrackDetails | null {
	if (track.is_playable === false) return null;
	return {
		title: track.name,
		artists: track.artists.map((artist) => artist.name),
		album: {
			id: track.album.id,
			name: track.album.name,
			image: track.album.images[0]?.url ?? null,
		},
	};
}

/**
 * Spotify's current details for one recording in the listener's market; null
 * when Spotify no longer returns it or it does not play there. Spotify's
 * Developer Terms allow no stored copy, so callers keep the answer only in
 * memory or the client's query cache.
 */
export async function getTrack(
	id: string,
	token: string,
): Promise<TrackDetails | null> {
	try {
		const { body } = await spotifyApi<Track>(
			`/tracks/${encodeURIComponent(id)}?market=${TOKEN_MARKET}`,
			token,
		);
		return trackDetails(body);
	} catch (error) {
		if (
			error instanceof SpotifyApiError &&
			(error.status === 404 || error.status === 400)
		)
			return null;
		throw error;
	}
}

// Spotify's documented maximum page size.
const PLAYLIST_ITEMS_PER_PAGE = 100;
// A saved playlist holds at most 100 songs; the second page covers tracks the
// listener added in Spotify, and any slot past it falls back to Get Track.
const PLAYLIST_ITEM_PAGES = 2;

type PlaylistTrack = Track & { linked_from?: { id: string } };

interface PlaylistItemsPage {
	items: { item?: PlaylistTrack | null; track?: PlaylistTrack | null }[];
	next: string | null;
}

/**
 * Spotify's current details for the recordings in one of the listener's
 * playlists, by recording id, read from the playlist's items. A recording
 * that no longer plays maps to null; one the listener took out of the
 * playlist in Spotify is absent, as is every recording of a playlist that is
 * no longer there.
 */
export async function getPlaylistTrackDetails(
	playlistId: string,
	token: string,
): Promise<Record<string, TrackDetails | null>> {
	const details: Record<string, TrackDetails | null> = {};
	for (let page = 0; page < PLAYLIST_ITEM_PAGES; page++) {
		let answer: PlaylistItemsPage;
		try {
			({ body: answer } = await spotifyApi<PlaylistItemsPage>(
				`/playlists/${encodeURIComponent(playlistId)}/items?limit=${PLAYLIST_ITEMS_PER_PAGE}&offset=${page * PLAYLIST_ITEMS_PER_PAGE}&market=${TOKEN_MARKET}`,
				token,
			));
		} catch (error) {
			if (error instanceof SpotifyApiError && error.status === 404)
				return details;
			throw error;
		}
		for (const entry of answer.items) {
			// `track` is the field's deprecated former name.
			const track = entry.item ?? entry.track;
			if (track?.type !== "track" || track.is_local || !track.id) continue;
			const found = trackDetails(track);
			details[track.id] = found;
			// A relinked recording answers under another id than the one saved.
			if (track.linked_from?.id) details[track.linked_from.id] = found;
		}
		if (!answer.next) break;
	}
	return details;
}

interface CreatePlaylistProps {
	name: string;
	description: string;
	token: string;
}

export interface PlaylistResponse {
	id: string;
	publicHref: string;
	uri: string;
}

interface PlaylistResponseBody {
	id: string;
	external_urls: ExternalUrls;
	uri: string;
}

export const createSpotifyPlaylist = async ({
	name,
	description,
	token,
}: CreatePlaylistProps): Promise<PlaylistResponse> => {
	logger.info(`Creating Spotify playlist: ${name}`);
	const response = await spotifyApi<PlaylistResponseBody>(
		"/me/playlists",
		token,
		"POST",
		{
			name,
			description,
			public: false,
		},
	);

	logger.info(`Created Spotify playlist with ID: ${response.body.id}`);
	return {
		id: response.body.id,
		publicHref: response.body.external_urls.spotify,
		uri: response.body.uri,
	};
};

interface AddPlaylistProps {
	trackIds: string[];
	playlistId: string;
	token: string;
}

interface SnapshotResponseBody {
	snapshot_id: string;
}

export const addTracksToPlaylist = async ({
	playlistId,
	trackIds,
	token,
}: AddPlaylistProps): Promise<string> => {
	logger.info(
		`Adding ${trackIds.length} track(s) to Spotify playlist ${playlistId}`,
	);
	const response = await spotifyApi<SnapshotResponseBody>(
		`/playlists/${playlistId}/items`,
		token,
		"POST",
		{
			uris: trackIds.map((id) => `spotify:track:${id}`),
		},
	);

	logger.info(
		`Tracks added to playlist ${playlistId}. Snapshot ID: ${response.body.snapshot_id}`,
	);
	return response.body.snapshot_id;
};

interface PlayTrackProps {
	trackIds: string[];
	token: string;
}

export const playTrack = async ({
	trackIds,
	token,
}: PlayTrackProps): Promise<void> => {
	logger.info(`Playing ${trackIds.length} track(s) on Spotify`);
	await spotifyApi("/me/player/play", token, "PUT", {
		uris: trackIds.map((id) => `spotify:track:${id}`),
	});
};

interface PauseTrackProps {
	token: string;
}

export const pauseTrack = async ({ token }: PauseTrackProps): Promise<void> => {
	logger.info("Pausing playback on Spotify");
	await spotifyApi("/me/player/pause", token, "PUT");
};
