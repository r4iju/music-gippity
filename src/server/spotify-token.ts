import { getEnv } from "~/env.mjs";
import { getDrizzle } from "~/server/drizzle";
import {
	SpotifySignInError,
	SpotifyTokenSchema,
	spotifyTokenFor,
} from "~/server/spotify-credentials";

export async function refreshSpotifyToken(refreshToken: string) {
	const response = await fetch("https://accounts.spotify.com/api/token", {
		method: "POST",
		signal: AbortSignal.timeout(10_000),
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: getEnv().SPOTIFY_CLIENT_ID,
			client_secret: getEnv().SPOTIFY_CLIENT_SECRET,
			grant_type: "refresh_token",
			refresh_token: refreshToken,
		}),
	});
	if (response.status >= 500 || response.status === 429)
		throw new Error("Spotify is not answering right now.");
	if (!response.ok)
		throw new SpotifySignInError(
			"Spotify authorization expired. Sign in again.",
		);
	return SpotifyTokenSchema.parse(await response.json());
}

export const getSpotifyToken = (userId: string, minimumValidityMs = 60_000) =>
	spotifyTokenFor(getDrizzle(), userId, refreshSpotifyToken, minimumValidityMs);
