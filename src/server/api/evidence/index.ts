import type { Song } from "~/contexts/playlist-provider";
import { env } from "~/env.mjs";
import type {
	Evidence,
	EvidenceMatch,
	EvidenceSource,
	SourceStatus,
} from "~/lib/evidence";
import { baseTitle, releaseYear } from "~/lib/resolution";
import { hasLastfmKey, type LastfmTrack, trackInfo } from "../lastfm";
import { musicbrainz, USER_AGENT, unquoted } from "../musicbrainz";
import { matchRecords, type ResolvedRecording } from "./match";

export type { ResolvedRecording } from "./match";

/**
 * What the sources are asked about: the pick, in the curator's words.
 * Spotify's Developer Terms forbid passing Spotify Content to third
 * parties, so what Spotify said about the recording stays in the app and
 * only decides which of their answers describe it.
 */
export interface AskedPick {
	artist: string;
	title: string;
}

// Each source answers within this deadline or counts as unknown, so a slow
// source can only delay the repair stage, never block the playlist.
const DEADLINE_MS = Number(env.EVIDENCE_DEADLINE_MS);
// Facts about a recording do not change; cache them across playlists.
const REVALIDATE_SECONDS = 60 * 60 * 24 * 30;
// One search returns every version of a popular song, so the recording's
// own is often far down the list.
const MUSICBRAINZ_SEARCH_LIMIT = 50;
const DEEZER_SEARCH_LIMIT = 25;
// Deezer names artists in the language it reads from the request, and
// matching compares those names with Spotify's.
const DEEZER_HEADERS = { "Accept-Language": "en" };

type Answer<T> =
	| { status: "ok"; value: T; match: EvidenceMatch }
	| { status: Exclude<SourceStatus, "ok"> };

const unknown = { status: "unknown" } as const;
const failed = { status: "error" } as const;

const request = (url: string, signal: AbortSignal, init: RequestInit = {}) =>
	fetch(url, {
		...init,
		signal,
		headers: {
			Accept: "application/json",
			"User-Agent": USER_AGENT,
			...init.headers,
		},
		next: { revalidate: REVALIDATE_SECONDS },
	} as RequestInit);

async function withDeadline<T>(
	lookup: (signal: AbortSignal) => Promise<Answer<T>>,
): Promise<Answer<T>> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), DEADLINE_MS);
	try {
		return await Promise.race([
			lookup(controller.signal),
			new Promise<Answer<T>>((resolve) =>
				controller.signal.addEventListener("abort", () =>
					resolve({ status: "timeout" }),
				),
			),
		]);
	} catch {
		return { status: controller.signal.aborted ? "timeout" : "error" };
	} finally {
		clearTimeout(timer);
	}
}

interface MusicBrainzRecording {
	id: string;
	title?: string;
	length?: number;
	isrcs?: string[];
	"first-release-date"?: string;
	"artist-credit"?: {
		name?: string;
		artist?: { id?: string; name?: string };
	}[];
	releases?: { title?: string }[];
}

const creditsOf = (recording: MusicBrainzRecording) =>
	(recording["artist-credit"] ?? []).flatMap(
		(credit) => credit.artist?.name ?? credit.name ?? [],
	);

const musicbrainzLookup = (pick: AskedPick, recording: ResolvedRecording) =>
	musicbrainz.run(() =>
		withDeadline<{
			mbid: string;
			artistMbid: string | null;
			firstReleaseYear: number | null;
			credits: string[];
		}>(async (signal) => {
			// The base title also finds the versions, live takes and edits
			// among them, that the recording may be.
			const title = baseTitle(pick.title) || pick.title;
			const query = `recording:"${unquoted(title)}" AND artist:"${unquoted(pick.artist)}"`;
			const res = await request(
				`https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(query)}&limit=${MUSICBRAINZ_SEARCH_LIMIT}&fmt=json`,
				signal,
			);
			if (res.status === 404) return unknown;
			if (!res.ok) return failed;
			const body = (await res.json()) as {
				recordings?: MusicBrainzRecording[];
			};
			const matched = matchRecords(
				recording,
				body.recordings ?? [],
				(found) => ({
					isrcs: found.isrcs ?? [],
					title: found.title ?? "",
					artists: creditsOf(found),
					durationMs: found.length ?? null,
					albums: (found.releases ?? []).flatMap((r) => r.title ?? []),
				}),
			);
			const best = matched?.records[0];
			if (!matched || !best) return unknown;
			// Recordings matched alike are one recording reissued; the
			// earliest release is the original.
			const years = matched.records.flatMap((found) => {
				const year = releaseYear(found["first-release-date"] ?? "");
				return year === null ? [] : [year];
			});
			return {
				status: "ok",
				match: matched.level,
				value: {
					mbid: best.id,
					artistMbid: best["artist-credit"]?.[0]?.artist?.id ?? null,
					firstReleaseYear: years.length ? Math.min(...years) : null,
					credits: creditsOf(best),
				},
			};
		}),
	);

/** The country of a MusicBrainz artist, which its recording search omits. */
const musicbrainzCountry = (artistMbid: string, match: EvidenceMatch) =>
	musicbrainz.run(() =>
		withDeadline<string>(async (signal) => {
			const res = await request(
				`https://musicbrainz.org/ws/2/artist/${encodeURIComponent(artistMbid)}?fmt=json`,
				signal,
			);
			if (res.status === 404) return unknown;
			if (!res.ok) return failed;
			const body = (await res.json()) as { country?: string | null };
			return body.country
				? { status: "ok", value: body.country, match }
				: unknown;
		}),
	);

interface LrclibRecord {
	trackName?: string;
	artistName?: string;
	albumName?: string | null;
	duration?: number;
	instrumental?: boolean;
	plainLyrics?: string | null;
}

const lrclibLookup = (pick: AskedPick, recording: ResolvedRecording) =>
	withDeadline<boolean>(async (signal) => {
		const params = new URLSearchParams({
			track_name: pick.title,
			artist_name: pick.artist,
		});
		const res = await request(
			`https://lrclib.net/api/search?${params}`,
			signal,
		);
		if (res.status === 404) return unknown;
		if (!res.ok) return failed;
		const body = (await res.json()) as LrclibRecord[];
		const matched = matchRecords(
			recording,
			Array.isArray(body) ? body : [],
			(found) => ({
				isrcs: [],
				title: found.trackName ?? "",
				artists: [found.artistName ?? ""],
				durationMs: found.duration ? Math.round(found.duration * 1000) : null,
				albums: found.albumName ? [found.albumName] : [],
			}),
		);
		if (!matched) return unknown;
		const { level: match, records } = matched;
		// Several records can be one recording; the best that says whether
		// it is sung answers.
		for (const found of records) {
			if (found.instrumental) return { status: "ok", value: true, match };
			if (found.plainLyrics?.trim())
				return { status: "ok", value: false, match };
		}
		return unknown;
	});

interface DeezerTrack {
	id: number;
	title?: string;
	title_version?: string;
	isrc?: string;
	duration?: number;
	rank?: number;
	artist?: { name?: string };
	album?: { title?: string };
}

const deezerLookup = (pick: AskedPick, recording: ResolvedRecording) =>
	withDeadline<{
		bpm: number | null;
		gain: number | null;
		version: string | null;
		rank: number | null;
	}>(async (signal) => {
		// Deezer's fielded search misses artists it has localised names
		// for, so the query is plain text.
		const params = new URLSearchParams({
			q: `${pick.artist} ${pick.title}`,
			limit: `${DEEZER_SEARCH_LIMIT}`,
		});
		const res = await request(
			`https://api.deezer.com/search?${params}`,
			signal,
			{ headers: DEEZER_HEADERS },
		);
		if (res.status === 404) return unknown;
		if (!res.ok) return failed;
		const body = (await res.json()) as {
			error?: unknown;
			data?: DeezerTrack[];
		};
		if (body.error) return failed;
		const matched = matchRecords(recording, body.data ?? [], (found) => {
			const title = found.title ?? "";
			const version = found.title_version?.trim();
			return {
				isrcs: found.isrc ? [found.isrc] : [],
				title:
					version && !title.includes(version) ? `${title} ${version}` : title,
				artists: [found.artist?.name ?? ""],
				durationMs: found.duration ? found.duration * 1000 : null,
				albums: found.album?.title ? [found.album.title] : [],
			};
		});
		const best = matched?.records[0];
		if (!matched || !best) return unknown;
		// Only the track's own record, by Deezer's id, has tempo and gain.
		const details = await request(
			`https://api.deezer.com/track/${best.id}`,
			signal,
			{ headers: DEEZER_HEADERS },
		);
		const track = (details.ok ? await details.json() : {}) as {
			error?: unknown;
			bpm?: number;
			gain?: number;
		};
		const measured = track.error ? {} : track;
		return {
			status: "ok",
			match: matched.level,
			value: {
				bpm: measured.bpm || null,
				gain: typeof measured.gain === "number" ? measured.gain : null,
				version: best.title_version?.trim() || null,
				// A rank of 0, like a Last.fm count of 0, says nothing of the song.
				rank: best.rank || null,
			},
		};
	});

const lastfmLookup = (pick: AskedPick, recording: ResolvedRecording) =>
	withDeadline<LastfmTrack>(async (signal) => {
		if (!hasLastfmKey()) return { status: "off" };
		// Last.fm keeps one page per title, so it can only be matched by name.
		const track = await trackInfo(pick.artist, pick.title, {
			signal,
			accept: (answer) =>
				matchRecords(recording, [answer], () => ({
					isrcs: [],
					title: answer.title,
					artists: [answer.artist],
					durationMs: null,
					albums: [],
				})) !== null,
		});
		return track ? { status: "ok", value: track, match: "metadata" } : unknown;
	});

const listenbrainzLookup = (mbid: string, match: EvidenceMatch) =>
	withDeadline<number>(async (signal) => {
		const res = await request(
			"https://api.listenbrainz.org/1/popularity/recording",
			signal,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ recording_mbids: [mbid] }),
			},
		);
		if (!res.ok) return res.status === 404 ? unknown : failed;
		const body = (await res.json()) as { total_user_count?: number | null }[];
		const listeners = body[0]?.total_user_count;
		return typeof listeners === "number"
			? { status: "ok", value: listeners, match }
			: unknown;
	});

const factFrom = <T, V, S extends EvidenceSource>(
	answer: Answer<T>,
	source: S,
	pick: (value: T) => V | null,
): { value: V; source: S } | null => {
	if (answer.status !== "ok") return null;
	const value = pick(answer.value);
	return value === null ? null : { value, source };
};

/** What a resolved song's evidence is gathered from: its pick, and its recording to compare. */
export const evidenceSubject = (
	song: Pick<Song, "artist" | "title" | "albumTitle" | "resolution"> & {
		spotifyRecording?: Song["spotifyRecording"];
	},
): [AskedPick, ResolvedRecording] => [
	{ artist: song.artist, title: song.title },
	{
		isrc: song.resolution?.isrc ?? null,
		title: song.spotifyRecording?.title ?? song.title,
		artists: song.spotifyRecording?.artists ?? [song.artist],
		album: song.albumTitle ?? null,
		durationMs: song.spotifyRecording?.durationMs ?? null,
	},
];

/**
 * Every source asked about the pick concurrently, and only answers that
 * match the recording kept; unknown is a valid answer from each.
 */
export async function gatherEvidence(
	pick: AskedPick,
	recording: ResolvedRecording,
): Promise<Evidence> {
	const [mb, lyrics, deezer, lastfm] = await Promise.all([
		musicbrainzLookup(pick, recording),
		lrclibLookup(pick, recording),
		deezerLookup(pick, recording),
		lastfmLookup(pick, recording),
	]);
	const [country, listeners] =
		mb.status === "ok"
			? await Promise.all([
					mb.value.artistMbid
						? musicbrainzCountry(mb.value.artistMbid, mb.match)
						: unknown,
					listenbrainzLookup(mb.value.mbid, mb.match),
				])
			: [unknown, unknown];
	const answers = {
		musicbrainz: mb,
		lrclib: lyrics,
		deezer,
		lastfm,
		listenbrainz: listeners,
	} satisfies Record<EvidenceSource, Answer<unknown>>;
	return {
		firstReleaseYear: factFrom(mb, "musicbrainz", (v) => v.firstReleaseYear),
		artistCountry: factFrom(country, "musicbrainz", (v) => v),
		credits: factFrom(mb, "musicbrainz", (v) =>
			v.credits.length ? v.credits : null,
		),
		instrumental: factFrom(lyrics, "lrclib", (v) => v),
		tempo: factFrom(deezer, "deezer", (v) => v.bpm),
		gain: factFrom(deezer, "deezer", (v) => v.gain),
		version: factFrom(deezer, "deezer", (v) => v.version),
		tags: factFrom(lastfm, "lastfm", (v) => (v.tags.length ? v.tags : null)),
		// Last.fm counts a large general audience across a song's versions, and
		// counted all but one of 209 eval picks where ListenBrainz, per
		// MusicBrainz recording and leaning indie, missed 63% (#51). Deezer's
		// rank, asked last, catches widely played songs both miss.
		listeners:
			factFrom(lastfm, "lastfm", (v) => v.listeners) ??
			factFrom(listeners, "listenbrainz", (v) => v) ??
			factFrom(deezer, "deezer", (v) => v.rank),
		sources: {
			musicbrainz: mb.status,
			lrclib: lyrics.status,
			deezer: deezer.status,
			lastfm: lastfm.status,
			listenbrainz: listeners.status,
		},
		matchedBy: Object.fromEntries(
			Object.entries(answers).flatMap(([source, answer]) =>
				answer.status === "ok" ? [[source, answer.match]] : [],
			),
		),
	};
}
