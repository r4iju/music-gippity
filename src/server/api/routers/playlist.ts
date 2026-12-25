import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { ENGINE_IDS } from "~/lib/engines";
import { IntentSchema } from "~/lib/intent";
import { PersistedSongSchema } from "~/lib/persisted-song";
import { PURPOSES } from "~/lib/purpose";
import {
	addTracksToPlaylist,
	createSpotifyPlaylist,
	findSpotifyTrack,
	getTracks,
	pauseTrack,
	playTrack,
	SpotifyApiError,
	TRACKS_PER_REQUEST,
} from "~/server/api/spotify";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { SpotifySignInError } from "~/server/spotify-credentials";
import { getSpotifyToken } from "~/server/spotify-token";
import { logger } from "~/utils";

// A lapsed sign-in is fixed by signing in again; anything else by retrying.
function lookupFailure(error: unknown) {
	const lapsed =
		error instanceof SpotifySignInError ||
		(error instanceof SpotifyApiError && error.status === 401);
	return new TRPCError({
		code: lapsed ? "UNAUTHORIZED" : "SERVICE_UNAVAILABLE",
		message: lapsed
			? "Your Spotify sign-in has lapsed."
			: "Spotify is not answering right now.",
		cause: error,
	});
}

/** A signed-in listener's procedure that calls Spotify on their behalf. */
const spotifyProcedure = protectedProcedure.use(async ({ ctx, next }) => {
	const { accessToken } = await getSpotifyToken(ctx.session.user.id).catch(
		(error: unknown) => {
			throw lookupFailure(error);
		},
	);
	return next({ ctx: { spotifyToken: accessToken } });
});

export const playlistRouter = createTRPCRouter({
	findSpotifySong: spotifyProcedure
		.input(
			z.object({
				id: z.string(),
				order: z.number(),
				title: z.string(),
				artist: z.string(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const spotifyTrack = await findSpotifyTrack({
				song: input,
				token: ctx.spotifyToken,
			});
			logger.info(
				"found spotify track for: ",
				input.artist,
				input.title,
				"song ID: ",
				spotifyTrack.songId,
			);
			return spotifyTrack;
		}),

	exportPlaylist: spotifyProcedure
		.input(
			z.object({
				id: z.string().optional(),
				name: z.string(),
				description: z.string(),
				// Spotify would be left holding an empty playlist.
				songIds: z.array(z.string()).min(1),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const playlist = await createSpotifyPlaylist({
				name: input.name,
				description: input.description,
				token: ctx.spotifyToken,
			});
			await addTracksToPlaylist({
				playlistId: playlist.id,
				trackIds: input.songIds,
				token: ctx.spotifyToken,
			});
			if (input.id) {
				await ctx.drizzle
					.update(ctx.schema.playlists)
					.set({
						isExported: true,
						spotifyPlaylistId: playlist.id,
					})
					.where(
						ctx.op.and(
							ctx.op.eq(ctx.schema.playlists.id, input.id),
							ctx.op.eq(ctx.schema.playlists.userId, ctx.session.user.id),
						),
					);
			}
			logger.info("created playlist and added tracks");
			return playlist;
		}),

	getPlaylists: protectedProcedure
		.input(
			z
				.object({
					title: z.string().optional(),
				})
				.optional(),
		)
		.query(async ({ ctx }) => {
			const rows = await ctx.drizzle
				.select({
					playlist: ctx.schema.playlists,
					song: ctx.schema.songs, // this will be `null` if no song is joined
				})
				.from(ctx.schema.playlists)
				.leftJoin(
					ctx.schema.songs,
					ctx.op.eq(ctx.schema.playlists.id, ctx.schema.songs.playlistId),
				)
				.where(ctx.op.eq(ctx.schema.playlists.userId, ctx.session.user.id))
				.all();

			const playlistsById = rows.reduce<
				Record<
					string,
					typeof ctx.schema.playlists.$inferSelect & {
						songs: (typeof ctx.schema.songs.$inferSelect)[];
					}
				>
			>((acc, row) => {
				const playlistId = row.playlist.id;

				// If this playlist hasn't been added yet, add it with an empty songs array.
				if (!acc[playlistId]) {
					acc[playlistId] = {
						...row.playlist,
						songs: [],
					};
				}

				// If a song exists (the join can produce a null song), push it to the songs array.
				if (row.song) {
					acc[playlistId].songs.push(row.song);
				}

				return acc;
			}, {});

			const playlists = Object.values(playlistsById);
			return playlists;
		}),

	/** Spotify's current details for the recordings on screen, with the listener's token. */
	tracks: spotifyProcedure
		.input(
			z.object({
				ids: z.array(z.string().min(1)).min(1).max(TRACKS_PER_REQUEST),
			}),
		)
		.query(async ({ input, ctx }) => {
			try {
				return {
					tracks: await getTracks(input.ids, ctx.spotifyToken),
				};
			} catch (error) {
				throw lookupFailure(error);
			}
		}),

	deletePlaylist: protectedProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ input, ctx }) => {
			const { playlists, songs } = ctx.schema;
			const owned = ctx.op.and(
				ctx.op.eq(playlists.id, input.id),
				ctx.op.eq(playlists.userId, ctx.session.user.id),
			);
			await ctx.drizzle
				.delete(songs)
				.where(
					ctx.op.inArray(
						songs.playlistId,
						ctx.drizzle
							.select({ id: playlists.id })
							.from(playlists)
							.where(owned),
					),
				);
			await ctx.drizzle.delete(playlists).where(owned);
			return { success: true };
		}),

	saveForLater: protectedProcedure
		.input(
			z.object({
				id: z.string(),
				name: z.string(),
				description: z.string(),
				prompt: z.string(),
				isExported: z.boolean().default(false),
				spotifyPlaylistId: z.string().nullable().default(null),
				selectedMood: z.string(),
				selectedGenres: z.array(z.string()),
				selectedArtists: z.array(z.string()),
				recommendations: z.array(
					z.object({
						value: z.string(),
						label: z.string(),
					}),
				),
				ignoredArtists: z.array(z.string()),
				selectedTrackCount: z.number(),
				selectedEngine: z.enum(ENGINE_IDS),
				intent: IntentSchema.nullable().default(null),
				purpose: z.enum(PURPOSES).nullable().default(null),
				songs: z.array(PersistedSongSchema).max(100),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			// batch insert songs into the database
			const playlist = await ctx.drizzle
				.insert(ctx.schema.playlists)
				.values({
					id: input.id,
					userId: ctx.session.user.id,
					prompt: input.prompt,
					length: input.songs.length,
					name: input.name,
					description: input.description,
					error: "",
					isExported: input.isExported,
					spotifyPlaylistId: input.spotifyPlaylistId,
					selectedEngine: input.selectedEngine,
					selectedMood: input.selectedMood,
					selectedTrackCount: input.selectedTrackCount,
					selectedArtists: input.selectedArtists,
					ignoredArtists: input.ignoredArtists,
					recommendations: input.recommendations,
					selectedGenres: input.selectedGenres,
					intent: input.intent,
					purpose: input.purpose,
				})
				.returning();
			const playlistId = playlist[0]?.id;
			if (!playlistId) {
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message: "Playlist ID not generated?",
				});
			}
			await ctx.drizzle
				.insert(ctx.schema.songs)
				.values(input.songs.map((song) => ({ ...song, playlistId })));
			logger.info("Playlist marked as saved for later:", input.name);
			return { success: true };
		}),

	playTrack: spotifyProcedure
		.input(z.object({ trackIds: z.array(z.string()) }))
		.mutation(async ({ input, ctx }) => {
			await playTrack({
				trackIds: input.trackIds,
				token: ctx.spotifyToken,
			});
			return { success: true };
		}),

	pauseTrack: spotifyProcedure.mutation(async ({ ctx }) => {
		await pauseTrack({
			token: ctx.spotifyToken,
		});
		return { success: true };
	}),
});
