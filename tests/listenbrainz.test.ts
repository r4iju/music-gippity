import { afterEach, expect, test } from "bun:test";
import { popularTagged, recordingTags, tagOf } from "~/server/api/listenbrainz";
import { installFakeFetch, type ListenBrainzRequest } from "./fake-providers";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

const signal = AbortSignal.timeout(5000);

/** Recordings as [id, artist, votes for the tag, listeners]. */
type Tagged = [string, string, number, number | null];

const tagged =
	(rows: Tagged[], override: Partial<Record<string, () => Response>> = {}) =>
	({ path, mbids }: ListenBrainzRequest) =>
		override[path]?.() ??
		Response.json(
			path === "/lb-radio/tags"
				? rows.map(([recording_mbid, , tag_count]) => ({
						recording_mbid,
						tag_count,
					}))
				: path === "/popularity/recording"
					? rows.map(([recording_mbid, , , total_user_count]) => ({
							recording_mbid,
							total_user_count,
						}))
					: Object.fromEntries(
							rows
								.filter(([id]) => mbids.includes(id))
								.map(([id, artist]) => [
									id,
									{
										recording: { name: `Song ${id}` },
										artist: {
											name: `${artist} feat. Guest`,
											artists: [
												{ artist_mbid: `id-${artist}`, name: artist },
												{ artist_mbid: "id-guest", name: "Guest" },
											],
										},
									},
								]),
						),
		);

test("popular tagged tracks come one per credited act, votes for the tag weighed by listeners", async () => {
	installFakeFetch({
		listenbrainz: tagged([
			// A recording repeats for each of its own, its release's and its
			// artist's tag.
			["scene-hit", "Kavinsky", 2, 20000],
			["scene-hit", "Kavinsky", 12, 20000],
			["second-song", "Kavinsky", 9, 15000],
			["staple", "Com Truise", 10, 4000],
			["stray-vote", "Coldplay", 1, 90000],
			["uncounted", "Nobody", 5, null],
		]),
	});
	const found = await popularTagged("synthwave", 10, signal);
	expect(found[0]?.credits).toEqual(["Kavinsky", "Guest"]);
	expect(found.map((t) => [t.artist, t.title, t.listeners])).toEqual([
		["Kavinsky", "Song scene-hit", 20000],
		["Com Truise", "Song staple", 4000],
		["Coldplay", "Song stray-vote", 90000],
		["Nobody", "Song uncounted", null],
	]);
});

test("without listener counts the votes order the tracks, and without names there are none", async () => {
	const rows: Tagged[] = [
		["b", "B", 1, 9000],
		["a", "A", 2, 10],
	];
	const down = () => new Response("down", { status: 500 });
	installFakeFetch({
		listenbrainz: tagged(rows, { "/popularity/recording": down }),
	});
	expect(
		(await popularTagged("synthwave", 10, signal)).map((t) => t.artist),
	).toEqual(["A", "B"]);
	installFakeFetch({
		listenbrainz: tagged(rows, { "/metadata/recording/": down }),
	});
	await expect(popularTagged("synthwave", 10, signal)).rejects.toThrow("500");
});

test("the browser check ListenBrainz answers with status 200 is a failure", async () => {
	installFakeFetch({
		listenbrainz: () =>
			new Response("<!DOCTYPE html>", {
				headers: { "Content-Type": "text/html" },
			}),
	});
	await expect(popularTagged("synthwave", 10, signal)).rejects.toThrow("JSON");
});

test("a recording's tags are its own and its release's, never its artist's", async () => {
	installFakeFetch({
		listenbrainz: () =>
			Response.json({
				a: {
					tag: {
						artist: [{ tag: "trap", count: 99 }],
						recording: [
							{ tag: "synthwave", count: 3 },
							{ tag: "disputed", count: 0 },
						],
						release_group: [
							{ tag: "electronic", count: 7 },
							{ tag: "synthwave", count: 1 },
						],
					},
				},
			}),
	});
	expect(await recordingTags(["a"], 5, signal)).toEqual([
		"electronic",
		"synthwave",
	]);
});

test("a genre is asked for in the spelling ListenBrainz tags it with", () => {
	expect(
		["Hip-Hop", "R&B", " Lo-fi ", "Drum & Bass", "City Pop"].map(tagOf),
	).toEqual(["hip hop", "r&b", "lo-fi", "drum and bass", "city pop"]);
});
