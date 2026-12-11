import { createClient } from "@libsql/client";
import { and, eq } from "drizzle-orm";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { getEnv } from "~/env.mjs";
import { type Listener, spotifyListener } from "~/server/api/listener";
import type { KnownRecording } from "~/server/api/spotify";
import * as schema from "~/server/schema";
import { spotifyTokenFor } from "~/server/spotify-credentials";
import { refreshSpotifyToken } from "~/server/spotify-token";

export interface KnownSet {
	savedTracks: KnownRecording[];
	topTracks: KnownRecording[];
	recentTracks: KnownRecording[];
}

/**
 * A listener whose known set is already in hand. The eval's
 * client-credentials token has no market of its own, so searches use the
 * one given.
 */
export const memoryListener = (known: KnownSet, market: string): Listener => ({
	market,
	savedTracks: async () => known.savedTracks,
	topTracks: async () => known.topTracks,
	recentTracks: async () => known.recentTracks,
});

/**
 * Reads an account's known set once and holds it, so every case of a run
 * sees the same account.
 */
export async function heldListener(
	account: Listener,
	market: string,
): Promise<Listener> {
	const [savedTracks, topTracks, recentTracks] = await Promise.all([
		account.savedTracks(),
		account.topTracks(),
		account.recentTracks(),
	]);
	return memoryListener({ savedTracks, topTracks, recentTracks }, market);
}

/**
 * An access token for the Spotify account the eval reads as its listener.
 * With several accounts stored, `wanted` names one by its Spotify account id.
 */
export async function listenerToken(
	db: LibSQLDatabase<typeof schema>,
	wanted?: string,
): Promise<string> {
	const spotify = eq(schema.accounts.provider, "spotify");
	const accounts = await db
		.select({
			id: schema.accounts.providerAccountId,
			userId: schema.accounts.userId,
			name: schema.users.name,
			email: schema.users.email,
		})
		.from(schema.accounts)
		.innerJoin(schema.users, eq(schema.accounts.userId, schema.users.id))
		.where(
			wanted
				? and(spotify, eq(schema.accounts.providerAccountId, wanted))
				: spotify,
		);
	const [account] = accounts;
	if (!account || accounts.length > 1)
		throw new Error(
			accounts.length
				? `Choose a listener with EVAL_LISTENER=<Spotify account id>: ${accounts
						.map(
							(candidate) =>
								`${candidate.id} (${candidate.name ?? "?"}, ${candidate.email ?? "no email"})`,
						)
						.join(", ")}`
				: `No Spotify account${wanted ? ` ${wanted}` : ""} is linked; sign in to the app on this env file first`,
		);
	return (await spotifyTokenFor(db, account.userId, refreshSpotifyToken))
		.accessToken;
}

/**
 * The listener read live from a signed-in account in the eval's database.
 * The known set stays in memory and is gone when the run exits: it is
 * listening history, which Spotify's terms forbid keeping a copy of.
 */
export async function liveListener(
	market = getEnv().EVAL_SPOTIFY_MARKET,
	wanted = process.env.EVAL_LISTENER,
): Promise<Listener> {
	// The test preload stubs the app's database module, so the eval opens
	// its own connection.
	const client = createClient({
		url: getEnv().TURSO_DATABASE_URL,
		authToken: getEnv().TURSO_AUTH_TOKEN,
	});
	let token: string;
	try {
		token = await listenerToken(drizzle(client, { schema }), wanted);
	} finally {
		client.close();
	}
	return heldListener(spotifyListener(token), market);
}
