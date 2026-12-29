import type { Creativity } from "./creativity";
import type { Evidence, ListenerSource } from "./evidence";
import type { Intent } from "./intent";
import type { PopularityBudget } from "./playlist-stream";
import type { Purpose } from "./purpose";

/**
 * The listener count at which a recording counts as mainstream. Each source
 * counts its own user base, so each has its own threshold. Deezer's is a
 * track rank, not a count; it sits near the 90th percentile of 533 saved
 * eval picks, where it agreed with Last.fm's split on 91% of them and erred
 * about as often either way (#10). ListenBrainz's, for songs Deezer does not
 * have, sits near the 75th percentile of the eval picks it counted (#51) and
 * tells hits from scene staples less well. Last.fm is no longer asked; its
 * threshold, between songs known beyond their scene (Padam Padam 383k) and
 * scene staples (Brokendate 244k), reads saved playlists.
 */
export const MAINSTREAM_LISTENERS: Record<ListenerSource, number> = {
	lastfm: 250000,
	listenbrainz: 5000,
	deezer: 500000,
};

/**
 * The same for a candidate artist, whose ListenBrainz count is everyone who
 * played anything of theirs, not one song. Set so that an artist is
 * mainstream when their most played song is: of 16 artists from the genre
 * lookups with 3k to 24k listeners, whose whole catalogues were counted
 * song by song, it agrees on 15, and 10000 or 20000 on fewer. The sample
 * holds only catalogues of up to 300 recordings.
 */
export const MAINSTREAM_ARTIST_LISTENERS = 15000;

/**
 * Which side of its source's threshold a recording falls on. A recording
 * no source counts is unknown, not low: it counts toward neither side of a
 * popularity budget.
 */
export type MainstreamStatus = "mainstream" | "not-mainstream" | "unknown";

export const mainstreamStatus = (
	listeners: Evidence["listeners"],
): MainstreamStatus => {
	if (listeners === null) return "unknown";
	return listeners.value >= MAINSTREAM_LISTENERS[listeners.source]
		? "mainstream"
		: "not-mainstream";
};

/**
 * How many mainstream recordings the playlist may hold. Creativity sets a
 * ceiling: none for Safe, room for a third of the picks below the
 * threshold for Balanced, three for Adventurous. A room of other people
 * needs to recognise the set, so purpose Room sets a floor of half the
 * picks instead. A classics request asks for well-known recordings, so it
 * lifts the ceiling at every creativity; Room's floor still holds.
 */
export function popularityBudget(
	creativity: Creativity,
	purpose: Purpose,
	trackCount: number,
	intent: Pick<Intent, "classics"> | null,
): PopularityBudget | null {
	if (purpose === "room")
		return { maxMainstream: null, minMainstream: Math.ceil(trackCount / 2) };
	if (creativity === "safe" || intent?.classics) return null;
	return {
		maxMainstream:
			creativity === "balanced" ? trackCount - Math.ceil(trackCount / 3) : 3,
		minMainstream: null,
	};
}

/** How many recordings the playlist is away from its budget; 0 when it holds. */
export const budgetGap = (
	budget: PopularityBudget,
	mainstream: number,
): number =>
	Math.max(0, mainstream - (budget.maxMainstream ?? mainstream)) +
	Math.max(0, (budget.minMainstream ?? mainstream) - mainstream);

export interface PopularitySummary {
	recordings: number;
	/** Median listener count per source, over the recordings it counted. */
	median: Record<ListenerSource, number | null>;
	/** How many recordings each source counted. */
	counted: Record<ListenerSource, number>;
	mainstream: number;
	unknown: number;
}

export const median = (values: number[]): number | null => {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2
		? (sorted[mid] as number)
		: ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

export function summarizePopularity(
	evidence: (Evidence | undefined)[],
): PopularitySummary {
	const counts = evidence.map((e) => e?.listeners ?? null);
	const from = (source: ListenerSource) =>
		counts.flatMap((c) => (c?.source === source ? [c.value] : []));
	return {
		recordings: counts.length,
		median: {
			lastfm: median(from("lastfm")),
			listenbrainz: median(from("listenbrainz")),
			deezer: median(from("deezer")),
		},
		counted: {
			lastfm: from("lastfm").length,
			listenbrainz: from("listenbrainz").length,
			deezer: from("deezer").length,
		},
		mainstream: counts.filter((c) => mainstreamStatus(c) === "mainstream")
			.length,
		unknown: counts.filter((c) => c === null).length,
	};
}
