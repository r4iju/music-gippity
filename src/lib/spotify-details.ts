/** What Spotify says about a recording now, as a playlist row shows it. */
export interface TrackDetails {
	title: string;
	artists: string[];
	album: { id: string; name: string; image: string | null };
}

/**
 * What a row shows from Spotify: its current details, a recording Spotify
 * no longer returns, or nothing yet because the lookup is pending or failed.
 */
export type SpotifyDetails =
	| { state: "loading" }
	| { state: "live"; track: TrackDetails }
	| { state: "gone" }
	| { state: "unavailable" };
