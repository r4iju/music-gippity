import { and, eq, isNotNull } from "drizzle-orm";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { z } from "zod";
import { activeRun } from "~/lib/generation-run";
import type { GenerationSnapshot } from "~/lib/generation-snapshot";
import { SongSchema } from "~/lib/playlist-stream";
import { familiarityOf } from "~/server/api/known";
import * as schema from "~/server/schema";
import { ResearchSchema, restoreKnown } from "./research";

const checkpoints = schema.generationCheckpoints;
// Resolution and every later phase checkpoint the recordings they hold.
const RecordingsSchema = z
	.object({ songs: z.array(SongSchema), pool: z.array(SongSchema) })
	.partial();

/**
 * A running generation's snapshot with how well the listener knows each
 * song. Familiarity is never stored with a draft: it is worked out on each
 * read from the run's own checkpoints, which may hold the known set and
 * Spotify's recordings while it runs. A generation that has ended reads
 * without it, and the session that watched it keeps what it was shown.
 */
export async function withFamiliarity(
	db: LibSQLDatabase<typeof schema>,
	snapshot: GenerationSnapshot,
): Promise<GenerationSnapshot> {
	const run = snapshot.generation;
	if (!run || !activeRun(run.state) || !snapshot.playlist.songs.length)
		return snapshot;
	const saved = await db
		.select({ phase: checkpoints.phase, output: checkpoints.output })
		.from(checkpoints)
		.where(
			and(eq(checkpoints.runId, run.id), isNotNull(checkpoints.completedAt)),
		);
	const research = ResearchSchema.safeParse(
		saved.find((checkpoint) => checkpoint.phase === "retrieval")?.output,
	);
	const known = research.success ? restoreKnown(research.data.known).set : null;
	if (!known) return snapshot;
	const recordings = new Map(
		saved.flatMap(({ output }) => {
			const parsed = RecordingsSchema.safeParse(output);
			return [
				...(parsed.data?.songs ?? []),
				...(parsed.data?.pool ?? []),
			].flatMap((song) => (song.songId ? [[song.songId, song] as const] : []));
		}),
	);
	return {
		...snapshot,
		playlist: {
			...snapshot.playlist,
			songs: snapshot.playlist.songs.map((song) => {
				// A recording streamed before its phase's checkpoint completes has
				// no ISRC or credits to compare yet, so it waits for its marker.
				if (song.songId && !recordings.has(song.songId)) return song;
				return {
					...song,
					familiarity: familiarityOf(
						known,
						(song.songId && recordings.get(song.songId)) || song,
					),
				};
			}),
		},
	};
}
