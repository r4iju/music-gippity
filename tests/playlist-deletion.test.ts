import { expect, test } from "bun:test";
import { createClient } from "@libsql/client";
import * as op from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { playlistRouter } from "~/server/api/routers/playlist";
import { createCallerFactory } from "~/server/api/trpc";
import * as schema from "~/server/schema";

async function setup() {
	const client = createClient({ url: "file::memory:" });
	for (const name of [
		"0000_clean_ink",
		"0001_even_mandarin",
		"0002_charming_master_mold",
		"0003_durable_generations",
		"0004_checkpointed_playlists",
		"0005_generation_checkpoints",
		"0006_wise_blazing_skull",
		"0007_drop_song_preview_url",
		"0008_song_persisted_fields",
	])
		await client.executeMultiple(
			await Bun.file(`migrations/${name}.sql`).text(),
		);
	const db = drizzle(client, { schema });
	for (const userId of ["alice", "bob"])
		await db.insert(schema.users).values({ id: userId, name: userId });
	await db.insert(schema.playlists).values({
		id: "playlist-alice",
		userId: "alice",
		prompt: "Pop for a heavy workout",
		length: 1,
		name: "Workout",
		description: "Loud",
	});
	await db.insert(schema.songs).values({
		id: "song-alice",
		playlistId: "playlist-alice",
		order: 1,
		title: "Title",
		artist: "Artist",
	});
	const as = (id: string) =>
		createCallerFactory(playlistRouter)({
			session: { user: { id } },
			drizzle: db,
			schema,
			op,
		} as never);
	const counts = async () => [
		(await db.select().from(schema.playlists)).length,
		(await db.select().from(schema.songs)).length,
	];
	return { client, as, counts };
}

test("deleting a playlist removes it and its songs from the listener's library", async () => {
	const { client, as, counts } = await setup();
	try {
		await as("bob").deletePlaylist({ id: "playlist-alice" });
		expect(await counts()).toEqual([1, 1]);
		await as("alice").deletePlaylist({ id: "playlist-alice" });
		expect(await counts()).toEqual([0, 0]);
	} finally {
		client.close();
	}
});
