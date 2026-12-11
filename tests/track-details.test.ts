import { expect, test } from "bun:test";
import { installFakeFetch } from "./fake-providers";
import { TEST_SESSION } from "./setup";

const { playlistRouter } = await import("~/server/api/routers/playlist");
const { createCallerFactory } = await import("~/server/api/trpc");

const caller = createCallerFactory(playlistRouter)({
	session: TEST_SESSION as never,
	drizzle: {} as never,
	schema: {} as never,
	op: {} as never,
});

test("a 100-song playlist's Spotify details load in batches, not one request per song", async () => {
	const ids = Array.from({ length: 100 }, (_, index) => `track-${index}`);
	const fake = installFakeFetch({
		tracks: (batch) =>
			Response.json({
				tracks: batch.map((id) => ({
					id,
					name: id,
					artists: [],
					album: { id: "album", name: "Album", images: [] },
				})),
			}),
	});

	const { tracks } = await caller.trackDetails({ ids });

	expect(Object.keys(tracks)).toEqual(ids);
	expect(
		fake.requests.map(
			(request) =>
				new URL(request.url).searchParams.get("ids")?.split(",").length,
		),
	).toEqual([50, 50]);
});

test("a lapsed sign-in and an unavailable Spotify fail the lookup with different causes", async () => {
	for (const [status, code] of [
		[401, "UNAUTHORIZED"],
		[503, "SERVICE_UNAVAILABLE"],
	] as const) {
		installFakeFetch({ tracks: () => new Response("no", { status }) });
		await expect(caller.trackDetails({ ids: ["a"] })).rejects.toMatchObject({
			code,
		});
	}
});
