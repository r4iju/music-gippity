import type { Adapter, AdapterUser } from "@auth/core/adapters";
import type { JWT, JWTOptions } from "@auth/core/jwt";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { and, eq } from "drizzle-orm";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import type { DefaultSession, NextAuthConfig } from "next-auth";
import type { ProviderId } from "next-auth/providers";
import SpotifyProvider from "next-auth/providers/spotify";
import { getEnv } from "~/env.mjs";
import { SPOTIFY_SCOPES } from "~/lib/spotify-scopes";
import * as schema from "~/server/schema";
import { getSpotifyToken } from "~/server/spotify-token";
import { logger } from "~/utils";

declare module "next-auth" {
	interface Session extends DefaultSession {
		user: {
			id: string;
			provider: ProviderId;
			role: string;
		} & AdapterUser;
		error?: string | "RefreshAccessTokenError";
	}
}

type Database = LibSQLDatabase<typeof schema>;

/**
 * Whether the session's user still exists. When the database cannot say, the
 * session stands: an outage must not sign listeners out.
 */
async function hasUser(db: Database, id: string | undefined) {
	if (!id) return false;
	try {
		const rows = await db
			.select({ id: schema.users.id })
			.from(schema.users)
			.where(eq(schema.users.id, id));
		return rows.length > 0;
	} catch (error) {
		logger.error("Could not look up the session's user", error as Error);
		return true;
	}
}

/**
 * A listener is their Spotify id. The email is only shown on the account page,
 * so one that another user already has is left out of the new user.
 */
function listenerAdapter(db: Database): Adapter {
	const adapter = DrizzleAdapter(db);
	return {
		...adapter,
		getUserByEmail: async () => null,
		createUser: async (user) => {
			const taken = user.email && (await adapter.getUserByEmail?.(user.email));
			const created = await adapter.createUser?.(
				taken ? { ...user, email: null as unknown as string } : user,
			);
			if (!created) throw new Error("The user was not created");
			return created;
		},
	};
}

/** The sign-in rules, apart from Next.js so a test can run them on its own database. */
export const authConfig = (db: Database): NextAuthConfig => ({
	...(getEnv().NODE_ENV === "production" && {
		trustHost: true,
	}),
	callbacks: {
		// A listener is their Spotify id, so a sign-in has to bring one.
		signIn: ({ profile }) => Boolean(profile?.id),
		async jwt(payload) {
			const { account, token } = payload;
			// logger.info('JWT callback invoked', { account, token });

			if (account?.access_token && token.sub) {
				await db
					.update(schema.accounts)
					.set({
						access_token: account.access_token,
						...(account.refresh_token
							? { refresh_token: account.refresh_token }
							: {}),
						expires_at:
							account.expires_at ??
							Math.floor(Date.now() / 1000) +
								Number(account.expires_in ?? 3600),
						refreshLeaseUntil: 0,
					})
					.where(
						and(
							eq(schema.accounts.userId, token.sub),
							eq(schema.accounts.provider, "spotify"),
						),
					);
				// Initial sign-in or when a new token is provided.
				const updatedToken = {
					...token,
					accessToken: account.access_token,
					refreshToken: account.refresh_token,
					accessTokenExpiresAt:
						(account.expires_at ??
							Math.floor(Date.now() / 1000) +
								Number(account.expires_in ?? 3600)) * 1000,
				};
				// logger.info('Initial/New token set', { updatedToken });
				return updatedToken;
			}

			if (!(await hasUser(db, token.sub))) return null;

			if (Date.now() < (token.accessTokenExpiresAt as number)) {
				// Access token is still valid.
				// logger.info('Access token valid', { accessTokenExpiresAt: token.accessTokenExpiresAt });
				return token;
			}

			// Access token has expired; attempt to refresh it.
			// logger.info('Access token expired; attempting to refresh', { token });
			try {
				const refreshedToken = await refreshAccessToken(token);
				// logger.info('Token refreshed successfully', { refreshedToken });
				return refreshedToken;
			} catch (error) {
				logger.error("Error refreshing access token", error as Error);
				return {
					...token,
					error: "RefreshAccessTokenError",
				};
			}
		},
		session({ session, token }) {
			// logger.info('Session callback invoked', { session, token });
			session.user = {
				...session.user,
				id: token.sub as string,
				role: token.role as string,
			};
			session.error = token.error as string | undefined;
			return session;
		},
		redirect({ baseUrl }) {
			return `${baseUrl}/dashboard/create-playlist`;
		},
	},
	adapter: listenerAdapter(db),
	session: { strategy: "jwt" },
	jwt: {
		secret: getEnv().NEXTAUTH_SECRET,
	} as Partial<JWTOptions>,
	providers: [
		SpotifyProvider({
			clientId: getEnv().SPOTIFY_CLIENT_ID,
			clientSecret: getEnv().SPOTIFY_CLIENT_SECRET,
			authorization: `https://accounts.spotify.com/authorize?scope=${SPOTIFY_SCOPES.join(" ")}`,
			token: "https://accounts.spotify.com/api/token",
			userinfo: "https://api.spotify.com/v1/me",
		}),
	],
});

async function refreshAccessToken(token: JWT): Promise<JWT> {
	if (!token.sub) throw new Error("Missing account identity");
	const credentials = await getSpotifyToken(token.sub);
	return {
		...token,
		accessToken: credentials.accessToken,
		accessTokenExpiresAt: credentials.expiresAt,
		error: undefined,
	};
}
