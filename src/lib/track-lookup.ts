import type { TrackDetails } from "~/lib/spotify-details";

/**
 * Get Track answers one recording per call, so a view looks up at most this
 * many at once: enough to fill a screen quickly without bursting into
 * Spotify's rate limit.
 */
export const TRACK_LOOKUPS_IN_FLIGHT = 4;

/** Runs at most `bound` tasks at once; the rest start in order as earlier ones settle. */
export function createLimiter(bound: number) {
	let running = 0;
	const waiting: (() => void)[] = [];
	return async function run<T>(task: () => Promise<T>): Promise<T> {
		if (running < bound) running++;
		else await new Promise<void>((resolve) => waiting.push(resolve));
		try {
			return await task();
		} finally {
			const next = waiting.shift();
			if (next) next();
			else running--;
		}
	};
}

/** A lookup Spotify refused for the listener's token, which signing in again fixes. */
export const isLapsed = (error: unknown) =>
	(error as { data?: { code?: string } } | null)?.data?.code === "UNAUTHORIZED";

/**
 * The recordings to look up one by one: those on screen that their exported
 * playlist's items did not answer, because the listener edited the playlist
 * in Spotify or it has no items to read.
 */
export function trackLookups({
	ids,
	seen,
	items,
}: {
	ids: string[];
	seen: ReadonlySet<string>;
	items?: Record<string, TrackDetails | null>;
}) {
	return [...new Set(ids)].filter(
		(id) => seen.has(id) && !(items && id in items),
	);
}
