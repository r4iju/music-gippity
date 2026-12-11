"use client";

import type { SpotifyDetails } from "~/lib/spotify-details";
import { api } from "~/trpc/react";

// The lookup procedure's input limit; the server batches further.
const IDS_PER_QUERY = 100;

/**
 * Spotify's current details for the given recordings, fetched with the
 * listener's token whenever a view needs them. They live only in the query
 * cache, never in a draft, a saved playlist or browser storage.
 */
export function useTrackDetails(ids: string[]) {
	const unique = [...new Set(ids)];
	const chunks = Array.from(
		{ length: Math.ceil(unique.length / IDS_PER_QUERY) },
		(_, index) =>
			unique.slice(index * IDS_PER_QUERY, (index + 1) * IDS_PER_QUERY),
	);
	const queries = api.useQueries((t) =>
		chunks.map((chunk) =>
			t.playlist.trackDetails(
				{ ids: chunk },
				{ staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry: 1 },
			),
		),
	);
	const failed = queries.filter((query) => query.isError);
	const detailsFor = (id: string): SpotifyDetails => {
		const query = queries[Math.floor(unique.indexOf(id) / IDS_PER_QUERY)];
		if (!query) return { state: "unavailable" };
		if (query.isError) return { state: "unavailable" };
		if (!query.data) return { state: "loading" };
		const track = query.data.tracks[id];
		return track ? { state: "live", track } : { state: "gone" };
	};
	return {
		detailsFor,
		/** Some details could not be fetched; the rows still show the curator's words. */
		failed: failed.length > 0,
		/** Spotify refused the listener's token, so signing in again is the fix. */
		lapsed: failed.some((query) => query.error?.data?.code === "UNAUTHORIZED"),
		retry: () => {
			for (const query of failed) void query.refetch();
		},
		retrying: queries.some((query) => query.isFetching),
	};
}
