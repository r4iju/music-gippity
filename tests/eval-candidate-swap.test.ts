import { expect, test } from "bun:test";
import { curatorPick, matchPicks } from "../evals/candidate-swap";
import { savedRunReplacer } from "../evals/report";

const offer = (name: string) => ({
	artists: [
		{
			name,
			mbid: null,
			source: "tag" as const,
			area: null,
			tags: [],
			label: null,
		},
	],
	tracks: [],
});

test("a pick scores the same in the saved column as in the live rerun", () => {
	const live = [
		{
			artist: "Lovefoxxx",
			title: "Nightcall (Live)",
			songId: "SPOTIFY-A",
			spotifyRecording: { artists: ["Lovefoxxx", "Kavinsky"] },
		},
	];
	const saved = JSON.parse(JSON.stringify(live, savedRunReplacer()));
	const real = offer("Kavinsky");
	const swapped = offer("The Midnight");
	expect(matchPicks(live.map(curatorPick), real, swapped)).toEqual(
		matchPicks(saved.map(curatorPick), real, swapped),
	);
});
