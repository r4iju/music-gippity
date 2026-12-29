import { USER_AGENT } from "./musicbrainz";

const API = "https://api.listenbrainz.org/1";

/**
 * A tag's recordings are ranked by popularity from 0, the most played, to
 * 100; past the first fifth nearly all have a handful of listeners. A tag
 * with fewer recordings than asked for is filled up from further down, and
 * one with more is sampled at random, so asking again can differ.
 */
const POPULAR_PERCENT = 20;
const SAMPLE_SIZE = 1000;
/**
 * The most voted-for recordings of the sample, which are counted and named.
 * Anyone can tag anything once, so the most played ones are often a stray
 * vote ("Karma Police" as deep house).
 */
const SHORTLIST_SIZE = 300;

/** Spellings ListenBrainz keeps apart, by the one with far more votes. */
const TAG_SPELLINGS: Record<string, string> = {
	"hip-hop": "hip hop",
	"drum & bass": "drum and bass",
	lofi: "lo-fi",
	rnb: "r&b",
};

/** A genre as ListenBrainz tags it; its tags are lowercase and matched exactly. */
export const tagOf = (genre: string): string => {
	const tag = genre.trim().toLowerCase();
	return TAG_SPELLINGS[tag] ?? tag;
};

async function call<T>(
	path: string,
	signal: AbortSignal,
	body?: Record<string, unknown>,
): Promise<T> {
	const res = await fetch(`${API}${path}`, {
		signal,
		headers: {
			Accept: "application/json",
			"User-Agent": USER_AGENT,
			...(body && { "Content-Type": "application/json" }),
		},
		...(body && { method: "POST", body: JSON.stringify(body) }),
		// A client that asks too often gets a browser check, an HTML page with
		// status 200, which a cache would go on answering with.
		cache: "no-store",
	});
	if (!res.ok) throw new Error(`ListenBrainz HTTP ${res.status}`);
	if (!res.headers.get("content-type")?.includes("json"))
		throw new Error("ListenBrainz did not answer with JSON");
	return (await res.json()) as T;
}

/** Listeners by MBID; one ListenBrainz has not counted is left out. */
async function listenersOf(
	entity: "recording" | "artist",
	mbids: string[],
	signal: AbortSignal,
): Promise<Map<string, number>> {
	const counts = await call<
		{
			recording_mbid?: string;
			artist_mbid?: string;
			total_user_count: number | null;
		}[]
	>(`/popularity/${entity}`, signal, { [`${entity}_mbids`]: mbids });
	return new Map(
		counts.flatMap((count) => {
			const mbid = count[`${entity}_mbid`];
			return mbid && count.total_user_count
				? [[mbid, count.total_user_count] as const]
				: [];
		}),
	);
}

export const recordingListeners = (mbids: string[], signal: AbortSignal) =>
	listenersOf("recording", mbids, signal);

/** Everyone who played anything by the artist, so more than any one song has. */
export const artistListeners = (mbids: string[], signal: AbortSignal) =>
	listenersOf("artist", mbids, signal);

interface Tag {
	tag: string;
	count: number;
}

/** Keyed by recording MBID; one ListenBrainz does not know is left out. */
type RecordingMetadata = Record<
	string,
	{
		recording?: { name?: string };
		artist?: { artists?: { artist_mbid: string; name: string }[] };
		tag?: { recording?: Tag[]; release_group?: Tag[] };
	}
>;

const metadataOf = (
	mbids: string[],
	inc: "artist" | "tag",
	signal: AbortSignal,
) =>
	call<RecordingMetadata>("/metadata/recording/", signal, {
		recording_mbids: mbids,
		inc,
	});

export interface TaggedTrack {
	artist: string;
	title: string;
	listeners: number | null;
}

/**
 * Popular tracks tagged with a genre, one per artist, first those with the
 * most votes for the tag weighed by how many people play them. Without
 * listener counts the votes alone order them.
 */
export async function popularTagged(
	tag: string,
	limit: number,
	signal: AbortSignal,
): Promise<TaggedTrack[]> {
	const params = new URLSearchParams({
		tag,
		pop_begin: "0",
		pop_end: `${POPULAR_PERCENT}`,
		count: `${SAMPLE_SIZE}`,
	});
	const sample = await call<{ recording_mbid: string; tag_count: number }[]>(
		`/lb-radio/tags?${params}`,
		signal,
	);
	// A recording comes once for each of itself, its release and its artist
	// that carries the tag.
	const votes = new Map<string, number>();
	for (const { recording_mbid: mbid, tag_count: count } of sample)
		votes.set(mbid, Math.max(count, votes.get(mbid) ?? 0));
	const shortlist = [...votes]
		.sort(([, a], [, b]) => b - a)
		.slice(0, SHORTLIST_SIZE);
	if (!shortlist.length) return [];
	const mbids = shortlist.map(([mbid]) => mbid);
	const [listeners, metadata] = await Promise.all([
		recordingListeners(mbids, signal).catch(() => new Map<string, number>()),
		metadataOf(mbids, "artist", signal),
	]);
	const weight = ([mbid, count]: [string, number]) =>
		count * Math.log1p(listeners.get(mbid) ?? 0);
	const seen = new Set<string>();
	return shortlist
		.sort((a, b) => weight(b) - weight(a))
		.flatMap(([mbid]) => {
			const found = metadata[mbid];
			const title = found?.recording?.name;
			const artist = found?.artist?.artists?.[0];
			if (!title || !artist || seen.has(artist.artist_mbid)) return [];
			seen.add(artist.artist_mbid);
			return [
				{ artist: artist.name, title, listeners: listeners.get(mbid) ?? null },
			];
		})
		.slice(0, limit);
}

/**
 * The tags with the most votes on the recordings or the releases they are
 * on. The artist's own tags are left out: they describe a career, not a song.
 */
export async function recordingTags(
	mbids: string[],
	limit: number,
	signal: AbortSignal,
): Promise<string[]> {
	const metadata = await metadataOf(mbids, "tag", signal);
	const votes = new Map<string, number>();
	for (const { tag } of Object.values(metadata))
		for (const { tag: name, count } of [
			...(tag?.recording ?? []),
			...(tag?.release_group ?? []),
		])
			votes.set(name, Math.max(count, votes.get(name) ?? 0));
	return [...votes]
		.filter(([, count]) => count > 0)
		.sort(([, a], [, b]) => b - a)
		.slice(0, limit)
		.map(([name]) => name);
}
