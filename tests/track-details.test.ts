import { expect, test } from "bun:test";
import { installFakeFetch } from "./fake-providers";
import { TEST_SESSION } from "./setup";

const { playlistRouter } = await import("~/server/api/routers/playlist");
const { createCallerFactory } = await import("~/server/api/trpc");
const { createBatcher } = await import("~/lib/track-lookup");
const { TRACK_BATCH } = await import("~/hooks/use-track-details");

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

// The client's batcher in front of the router, as the views use it.
const lookups = () =>
	createBatcher(
		async (ids) => (await caller.tracks({ ids })).tracks,
		TRACK_BATCH,
	);

test("the rows on screen load in one Get Several Tracks request per 50, in the listener's market", async () => {
	// One saved song no longer plays in the listener's country, one Spotify
	// no longer returns, and one is answered under a relinked id.
	const [unplayable = "", removed = "", relinked = ""] = savedIds;
	const onScreen = savedIds.slice(0, 60);
	const fake = installFakeFetch({
		tracks: (ids) =>
			Response.json({
				tracks: ids.map((id) =>
					id === removed
						? null
						: {
								...spotifyTrack(id === relinked ? "relinked-copy" : id),
								is_playable: id !== unplayable,
							},
				),
			}),
	});

	const load = lookups();
	const answers = await Promise.all(onScreen.map((id) => load(id)));

	const requests = fake.requests.map((request) => new URL(request.url));
	expect(requests.map((url) => url.pathname)).toEqual([
		"/v1/tracks",
		"/v1/tracks",
	]);
	expect(
		requests.map((url) => url.searchParams.get("ids")?.split(",").length),
	).toEqual([50, 10]);
	for (const url of requests)
		expect(url.searchParams.get("market")).toBe("from_token");
	expect(answers[0]).toBeNull();
	expect(answers[1]).toBeNull();
	expect(answers[2]?.title).toBe("Title relinked-copy");
	expect(answers.at(-1)?.title).toBe("Title track-59");
});

test("where Get Several Tracks is not offered, each recording is looked up on its own, a few at once", async () => {
	let inFlight = 0;
	let most = 0;
	const fake = installFakeFetch({
		tracks: () => new Response("forbidden", { status: 403 }),
		track: async (id) => {
			inFlight++;
			most = Math.max(most, inFlight);
			await Bun.sleep(5);
			inFlight--;
			return Response.json(spotifyTrack(id));
		},
	});
	const onScreen = savedIds.slice(0, 10);

	const { tracks } = await caller.tracks({ ids: onScreen });

	expect(onScreen.map((id) => tracks[id]?.title)).toEqual(
		onScreen.map((id) => `Title ${id}`),
	);
	expect(most).toBe(4);
	const singles = fake.requests
		.map((request) => new URL(request.url))
		.filter((url) => url.pathname !== "/v1/tracks");
	expect(singles.map((url) => url.pathname)).toEqual(
		onScreen.map((id) => `/v1/tracks/${id}`),
	);
});

test("a recording Spotify no longer returns is gone, while a lapsed sign-in and an unavailable Spotify fail with different causes", async () => {
	installFakeFetch();
	expect(await caller.tracks({ ids: ["removed"] })).toEqual({
		tracks: { removed: null },
	});
	for (const [status, code] of [
		[401, "UNAUTHORIZED"],
		[503, "SERVICE_UNAVAILABLE"],
	] as const) {
		const refuse = () => new Response("no", { status });
		installFakeFetch({ tracks: refuse, track: refuse });
		await expect(caller.tracks({ ids: ["a"] })).rejects.toMatchObject({
			code,
		});
	}
});

test("a lookup asks for at most 50 recordings", async () => {
	installFakeFetch();
	await expect(caller.tracks({ ids: savedIds.slice(0, 51) })).rejects.toThrow();
});
