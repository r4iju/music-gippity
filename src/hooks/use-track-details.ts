"use client";

import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SpotifyDetails, TrackDetails } from "~/lib/spotify-details";
import { createBatcher, isLapsed } from "~/lib/track-lookup";
import { useTRPCClient } from "~/trpc/react";

// Get Several Tracks takes at most 50 ids; two requests at once fill a
// screen quickly without bursting into Spotify's rate limit.
export const TRACK_BATCH = { size: 50, bound: 2 };

const CACHED = {
	staleTime: 5 * 60_000,
	refetchOnWindowFocus: false,
	retry: (failures: number, error: unknown) => failures < 1 && !isLapsed(error),
};

/**
 * Spotify's current details for the recordings on screen, fetched with the
 * listener's token whenever a view needs them, the ids seen in one render
 * sharing a request. The answers live only in the query cache, never in a
 * draft, a saved playlist or browser storage.
 */
export function useTrackDetails(ids: string[], seen: ReadonlySet<string>) {
	const trpcClient = useTRPCClient();
	const queryClient = useQueryClient();
	const [load] = useState(() =>
		createBatcher<TrackDetails>(
			async (batch) =>
				(await trpcClient.playlist.tracks.query({ ids: batch })).tracks,
			TRACK_BATCH,
		),
	);
	const lookups = [...new Set(ids)].filter((id) => seen.has(id));
	const queries = useQueries({
		queries: lookups.map((id) => ({
			queryKey: ["spotify-track", id],
			queryFn: async () => ({ track: await load(id) }),
			...CACHED,
		})),
	});

	const detailsFor = (id: string): SpotifyDetails => {
		const query = queries[lookups.indexOf(id)];
		if (!query || query.isPending) return { state: "loading" };
		if (query.isError) return { state: "unavailable" };
		return query.data.track
			? { state: "live", track: query.data.track }
			: { state: "gone" };
	};
	const errored = queries.filter((query) => query.isError);
	return {
		detailsFor,
		/**
		 * Whether Spotify has said it no longer returns the recording, here or
		 * in any other view this session; an id never looked up is not gone.
		 */
		knownGone: (id: string) =>
			queryClient.getQueryData<{ track: TrackDetails | null }>([
				"spotify-track",
				id,
			])?.track === null,
		/** Some details could not be fetched; the rows still show the curator's words. */
		failed: errored.length > 0,
		/** Spotify refused the listener's token, so signing in again is the fix. */
		lapsed: errored.some((query) => isLapsed(query.error)),
		retry: () => {
			for (const query of errored) void query.refetch();
		},
		retrying: errored.some((query) => query.isFetching),
	};
}
