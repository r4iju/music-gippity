import { expect, test } from "bun:test";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { spotifyListener } from "~/server/api/listener";
import * as schema from "~/server/schema";
import { heldListener, listenerToken } from "../evals/listener";
import {
	installFakeFetch,
	recentlyPlayed,
	savedTracks,
	topTracks,
} from "./fake-providers";

const FRESH = Math.floor(Date.now() / 1000) + 3600;

async function twoListeners() {
	const client = createClient({ url: "file::memory:" });
	await client.execute(
		"CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT, email TEXT)",
	);
	await client.execute(
		"CREATE TABLE account (id INTEGER PRIMARY KEY, userId TEXT, provider TEXT, providerAccountId TEXT, access_token TEXT, refresh_token TEXT, expires_at INTEGER, refresh_lease_until INTEGER NOT NULL DEFAULT 0)",
	);
	await client.execute(
		"INSERT INTO user VALUES ('alice', 'Alice', 'alice@example.test'), ('bob', 'Bob', NULL)",
	);
	await client.execute({
		sql: "INSERT INTO account VALUES (1, 'alice', 'spotify', 'fake-account-a', 'fake-token-a', 'fake-refresh-a', ?, 0), (2, 'bob', 'spotify', 'fake-account-b', 'fake-token-b', 'fake-refresh-b', ?, 0)",
		args: [FRESH, FRESH],
	});
	return client;
}

test("with several accounts stored, the eval names them until one is chosen", async () => {
	const client = await twoListeners();
	try {
		const db = drizzle(client, { schema });
		await expect(listenerToken(db)).rejects.toThrow(
			"EVAL_LISTENER=<Spotify account id>: fake-account-a (Alice, alice@example.test), fake-account-b (Bob, no email)",
		);
		await expect(listenerToken(db, "fake-account-c")).rejects.toThrow(
			"No Spotify account fake-account-c",
		);
		expect(await listenerToken(db, "fake-account-b")).toBe("fake-token-b");
	} finally {
		client.close();
	}
});

test("the known set is read from the account once and held for the whole run", async () => {
	const fake = installFakeFetch({
		library: () => savedTracks([{ id: "fake-saved", artist: "Fake Artist" }]),
		topTracks: () => topTracks([{ id: "fake-top", artist: "Fake Artist" }]),
		recent: () => recentlyPlayed([]),
	});
	const listener = await heldListener(spotifyListener("fake-token-b"), "SE");
	for (let run = 0; run < 2; run++) {
		expect((await listener.savedTracks()).map((track) => track.id)).toEqual([
			"fake-saved",
		]);
		expect(await listener.topTracks()).toHaveLength(2);
		expect(await listener.recentTracks()).toEqual([]);
	}
	expect(listener.market).toBe("SE");
	expect(
		fake.requests.map((request) => new URL(request.url).pathname).sort(),
	).toEqual([
		"/v1/me/player/recently-played",
		"/v1/me/top/tracks",
		"/v1/me/top/tracks",
		"/v1/me/tracks",
	]);
});
