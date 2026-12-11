import { expect, test } from "bun:test";
import { installFakeFetch } from "./fake-providers";
import { TEST_SESSION } from "./setup";

const { playlistRouter } = await import("~/server/api/routers/playlist");
const { createCallerFactory } = await import("~/server/api/trpc");
const { createLimiter, trackLookups, TRACK_LOOKUPS_IN_FLIGHT } = await import(
	"~/lib/track-lookup"
);

const caller = createCallerFactory(playlistRouter)({
	session: TEST_SESSION as never,
	drizzle: {} as never,
	schema: {} as never,
	op: {} as never,
});

const spotifyTrack = (id: string) => ({
	type: "track",
	id,
	name: `Title ${id}`,
	artists: [{ name: `Artist ${id}` }],
	album: { id: `album-${id}`, name: `Album ${id}`, images: [] },
});

const savedIds = Array.from({ length: 100 }, (_, index) => `track-${index}`);

test("an exported playlist of up to 100 songs loads in at most two playlist-items requests", async () => {
	// In Spotify the listener removed one of the saved songs, added two of
	// their own, and one saved song no longer plays in their country.
	const [removed = "", unplayable = "", ...kept] = savedIds;
	const inSpotify = [unplayable, ...kept, "added-1", "added-2"];
	const fake = installFakeFetch({
		playlistItems: (_, params) => {
			const offset = Number(params.get("offset") ?? 0);
			const limit = Number(params.get("limit") ?? 20);
			return Response.json({
				items: inSpotify.slice(offset, offset + limit).map((id) => ({
					item: { ...spotifyTrack(id), is_playable: id !== unplayable },
				})),
				next:
					offset + limit < inSpotify.length
						? `https://api.spotify.com/v1/playlists/exported/items?offset=${offset + limit}&limit=${limit}`
						: null,
				offset,
				limit,
				total: inSpotify.length,
			});
		},
	});

	const { tracks } = await caller.playlistTracks({ playlistId: "exported" });

	const requests = fake.requests.map((request) => new URL(request.url));
	expect(requests.length).toBeLessThanOrEqual(2);
	for (const url of requests) {
		expect(url.pathname).toBe("/v1/playlists/exported/items");
		expect(url.searchParams.get("market")).toBe("from_token");
	}
	expect(tracks[unplayable]).toBeNull();
	expect(tracks[kept.at(-1) ?? ""]?.title).toBe("Title track-99");
	expect(
		trackLookups({ ids: savedIds, seen: new Set(savedIds), items: tracks }),
	).toEqual([removed]);
});

test("an unexported playlist looks up only the rows on screen, never more than the bound at once", async () => {
	const onScreen = savedIds.slice(0, 10);
	let inFlight = 0;
	let most = 0;
	const fake = installFakeFetch({
		track: async (id) => {
			inFlight++;
			most = Math.max(most, inFlight);
			await Bun.sleep(5);
			inFlight--;
			return Response.json(spotifyTrack(id));
		},
	});
	const lookUp = createLimiter(TRACK_LOOKUPS_IN_FLIGHT);

	const answers = await Promise.all(
		trackLookups({ ids: savedIds, seen: new Set(onScreen) }).map((id) =>
			lookUp(() => caller.track({ id })),
		),
	);

	expect(answers.map((answer) => answer.track?.title)).toEqual(
		onScreen.map((id) => `Title ${id}`),
	);
	expect(most).toBe(TRACK_LOOKUPS_IN_FLIGHT);
	const requests = fake.requests.map((request) => new URL(request.url));
	expect(requests.map((url) => url.pathname)).toEqual(
		onScreen.map((id) => `/v1/tracks/${id}`),
	);
	expect(
		requests.every((url) => url.searchParams.get("market") === "from_token"),
	).toBe(true);
});

test("a recording Spotify no longer returns is gone, while a lapsed sign-in and an unavailable Spotify fail with different causes", async () => {
	installFakeFetch();
	expect(await caller.track({ id: "removed" })).toEqual({ track: null });
	expect(await caller.playlistTracks({ playlistId: "deleted" })).toEqual({
		tracks: {},
	});
	for (const [status, code] of [
		[401, "UNAUTHORIZED"],
		[503, "SERVICE_UNAVAILABLE"],
	] as const) {
		const refuse = () => new Response("no", { status });
		installFakeFetch({ track: refuse, playlistItems: refuse });
		await expect(caller.track({ id: "a" })).rejects.toMatchObject({ code });
		await expect(
			caller.playlistTracks({ playlistId: "a" }),
		).rejects.toMatchObject({ code });
	}
});
