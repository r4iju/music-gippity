import { z } from "zod";
import { EvidenceSchema } from "./evidence";
import { SONG_ORIGINS } from "./playlist-stream";
import { RESOLUTION_ATTEMPTS, RESOLUTION_TIERS } from "./resolution";

const nonEmpty = z.string().trim().min(1);
// An empty field is left out rather than stored as null, and a resolution
// keeps a null ISRC: the code before this shape rejects null fields and needs
// that key, and a release that fails may roll back to it.
const stored = <T extends z.ZodType>(schema: T) =>
	schema.nullish().transform((value) => value ?? undefined);

/**
 * A slot as the database keeps it. Spotify's Developer Terms allow no
 * persistent copy of Spotify Content, so a stored slot holds only the
 * curator's (or listener's) words, the recording's Spotify id, and what the
 * app worked out itself; Spotify's details are fetched when it is shown.
 * Parsing an in-memory song through this schema is the only way to write a
 * slot: every Spotify field (title, artists, album, cover, year, duration,
 * ISRC) and familiarity are dropped here.
 */
export const PersistedSongSchema = z.object({
	id: nonEmpty,
	order: z.number(),
	artist: nonEmpty,
	title: nonEmpty,
	songId: stored(z.string()),
	origin: stored(z.enum(SONG_ORIGINS)),
	resolution: stored(
		z
			.object({
				tier: z.enum(RESOLUTION_TIERS),
				drift: z.boolean(),
				attempt: z.enum(RESOLUTION_ATTEMPTS).optional(),
			})
			.transform(({ tier, drift, attempt }) => ({
				tier,
				drift,
				isrc: null,
				...(attempt && { attempt }),
			})),
	),
	reason: stored(z.string()),
	evidence: stored(EvidenceSchema),
});
export type PersistedSong = z.output<typeof PersistedSongSchema>;
/** A slot as read back, where a saved song's empty column is null. */
type StoredSong = z.input<typeof PersistedSongSchema>;

/** A stored slot as the playlist view holds it, before Spotify's details join it. */
export const fromPersistedSong = (song: StoredSong) => ({
	id: song.id,
	order: song.order,
	artist: song.artist,
	title: song.title,
	songId: song.songId ?? undefined,
	origin: song.origin ?? undefined,
	resolution: song.resolution ? { ...song.resolution, isrc: null } : undefined,
	reason: song.reason ?? undefined,
	evidence: song.evidence ?? undefined,
});

/** The ids of the first four resolved slots, whose current covers front a saved playlist. */
export const coverIds = (songs: Pick<StoredSong, "order" | "songId">[]) =>
	songs
		.toSorted((a, b) => a.order - b.order)
		.flatMap((song) => (song.songId ? [song.songId] : []))
		.slice(0, 4);
