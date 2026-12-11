import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SpotifyAvailability } from "~/app/dashboard/create-playlist/spotify-availability";
import type { SpotifyDetails } from "~/lib/spotify-details";

describe("SpotifyAvailability", () => {
	test("marks a row whose Spotify details are missing, and why", () => {
		expect(
			renderToStaticMarkup(<SpotifyAvailability details={{ state: "gone" }} />),
		).toContain("Unavailable on Spotify");
		expect(
			renderToStaticMarkup(
				<SpotifyAvailability details={{ state: "unavailable" }} />,
			),
		).toContain("Spotify details unavailable");
	});

	test("says nothing while details load, once they arrive, or for a generation's own songs", () => {
		for (const details of [
			{ state: "loading" },
			{
				state: "live",
				track: {
					title: "Nightcall",
					artists: ["Kavinsky"],
					album: { id: "a", name: "OutRun", image: null },
				},
			},
			undefined,
		] satisfies (SpotifyDetails | undefined)[])
			expect(
				renderToStaticMarkup(<SpotifyAvailability details={details} />),
			).toBe("");
	});
});
