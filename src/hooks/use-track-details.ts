"use client";

import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { SpotifyDetails, TrackDetails } from "~/lib/spotify-details";
import {
	createLimiter,
	isLapsed,
	TRACK_LOOKUPS_IN_FLIGHT,
	trackLookups,
} from "~/lib/track-lookup";
import { api } from "~/trpc/react";

// Shared by every view, so the bound holds however many are mounted.
const lookUp = createLimiter(TRACK_LOOKUPS_IN_FLIGHT);

const CACHED = {
	staleTime: 5 * 60_000,
	refetchOnWindowFocus: false,
	retry: (failures: number, error: unknown) => failures < 1 && !isLapsed(error),
};

/** Recordings a view shows, and the exported playlist they sit in, if any. */
export interface DetailsSource {
	playlistId?: string | null;
	ids: string[];
}

/**
 * Spotify's current details for the recordings on screen, fetched with the
 * listener's token whenever a view needs them. An exported playlist's items
 * answer first; any recording they leave out is looked up on its own. The
 * answers live only in the query cache, never in a draft, a saved playlist or
 * browser storage.
 */
export function useTrackDetails(
	sources: DetailsSource[],
	seen: ReadonlySet<string>,
) {
	const utils = api.useUtils();
	const queryClient = useQueryClient();
	const exported = [
		...new Set(
			sources.flatMap((source) =>
				source.playlistId && source.ids.some((id) => seen.has(id))
					? [source.playlistId]
					: [],
			),
		),
	];
	const itemQueries = api.useQueries((t) =>
		exported.map((playlistId) =>
			t.playlist.playlistTracks({ playlistId }, CACHED),
		),
	);
	const lookups = [
		...new Set(
			sources.flatMap((source) => {
				const items = source.playlistId
					? itemQueries[exported.indexOf(source.playlistId)]
					: undefined;
				// Wait for the items, which may answer every recording at once.
				if (items?.isPending) return [];
				return trackLookups({
					ids: source.ids,
					seen,
					items: items?.data?.tracks,
				});
			}),
		),
	];
	const trackQueries = useQueries({
		queries: lookups.map((id) => ({
			queryKey: ["spotify-track", id],
			queryFn: () => lookUp(() => utils.client.playlist.track.query({ id })),
			...CACHED,
		})),
	});

	const fromItems = (id: string) =>
		itemQueries.find((query) => query.data && id in query.data.tracks)?.data
			?.tracks[id];
	const detailsFor = (id: string): SpotifyDetails => {
		const listed = fromItems(id);
		if (listed !== undefined)
			return listed ? { state: "live", track: listed } : { state: "gone" };
		const query = trackQueries[lookups.indexOf(id)];
		if (!query || query.isPending) return { state: "loading" };
		if (query.isError) return { state: "unavailable" };
		return query.data.track
			? { state: "live", track: query.data.track }
			: { state: "gone" };
	};
	const errored = [...itemQueries, ...trackQueries].filter(
		(query) => query.isError,
	);
	return {
		detailsFor,
		/**
		 * Whether Spotify has said it no longer returns the recording, here or
		 * in any other view this session; an id never looked up is not gone.
		 */
		knownGone: (id: string) =>
			detailsFor(id).state === "gone" ||
			queryClient.getQueryData<{ track: TrackDetails | null }>([
				"spotify-track",
				id,
			])?.track === null,
		/** Some details could not be fetched; the rows still show the curator's words. */
		failed: trackQueries.some((query) => query.isError),
		/** Spotify refused the listener's token, so signing in again is the fix. */
		lapsed: errored.some((query) => isLapsed(query.error)),
		retry: () => {
			for (const query of errored) void query.refetch();
		},
		retrying: errored.some((query) => query.isFetching),
	};
}
