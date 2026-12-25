import { afterEach, expect, test } from "bun:test";
import { Auth } from "@auth/core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { authConfig } from "~/server/auth-config";
import * as schema from "~/server/schema";

const ORIGIN = "https://app.example";
const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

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

	/** One browser: it keeps its cookies between requests. */
	const browser = () => {
		const jar = new Map<string, string>();
		const send = async (path: string, form?: Record<string, string>) => {
			const response = (await Auth(
				new Request(`${ORIGIN}/api/auth/${path}`, {
					method: form ? "POST" : "GET",
					headers: {
						cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
						...(form
							? { "content-type": "application/x-www-form-urlencoded" }
							: {}),
					},
					body: form ? new URLSearchParams(form) : undefined,
				}),
				{
					...authConfig(db as never),
					basePath: "/api/auth",
					secret: "test-secret",
					trustHost: true,
				},
			)) as Response;
			for (const cookie of response.headers.getSetCookie()) {
				const [pair = ""] = cookie.split(";");
				const at = pair.indexOf("=");
				const value = pair.slice(at + 1);
				if (value) jar.set(pair.slice(0, at), value);
				else jar.delete(pair.slice(0, at));
			}
			return response;
		};
		return {
			/** Signs in with Spotify, whose profile endpoint answers `me`. */
			signIn: async (me: () => Response) => {
				globalThis.fetch = (async (input: RequestInfo | URL) => {
					const url = input instanceof Request ? input.url : String(input);
					if (url === "https://accounts.spotify.com/api/token")
						return Response.json({
							access_token: "access",
							refresh_token: "refresh",
							token_type: "Bearer",
							expires_in: 3600,
						});
					if (url === "https://api.spotify.com/v1/me") return me();
					throw new Error(`Unexpected request to ${url}`);
				}) as typeof fetch;
				const { csrfToken } = (await (await send("csrf")).json()) as {
					csrfToken: string;
				};
				const authorize = new URL(
					(await send("signin/spotify", { csrfToken })).headers.get(
						"location",
					) ?? "",
				);
				expect(authorize.host).toBe("accounts.spotify.com");
				const state = authorize.searchParams.get("state");
				return send(
					`callback/spotify?code=code${state ? `&state=${state}` : ""}`,
				);
			},
			session: async () =>
				(await (await send("session")).json()) as {
					user: { id: string; name: string; email: string | null };
				} | null,
		};
	};
	const rows = async () => ({
		users: (await db.select().from(schema.users)).length,
		accounts: (await db.select().from(schema.accounts)).length,
	});
	return { client, db, browser, rows };
}

const profile = (id: string, email?: string) => (): Response =>
	Response.json({ id, display_name: id, email, images: [] });

test("a listener signs in, and signs in again as the same user", async () => {
	const { client, browser, rows } = await setup();
	try {
		const first = browser();
		await first.signIn(profile("alice", "alice@example.test"));
		const session = await first.session();
		expect(session?.user).toMatchObject({
			name: "alice",
			email: "alice@example.test",
		});

		const second = browser();
		await second.signIn(profile("alice", "alice@example.test"));
		expect((await second.session())?.user.id).toBe(session?.user.id as string);
		expect(await rows()).toEqual({ users: 1, accounts: 1 });
	} finally {
		client.close();
	}
});

for (const [kind, refusal] of [
	[
		"JSON",
		() =>
			Response.json(
				{ error: { status: 403, message: "User not registered" } },
				{ status: 403 },
			),
	],
	["text", () => new Response("User not registered", { status: 403 })],
] as const)
	test(`a sign-in needs a Spotify profile: ${kind} answer`, async () => {
		const { client, browser, rows } = await setup();
		try {
			const visitor = browser();
			await visitor.signIn(refusal);
			expect(await visitor.session()).toBeNull();
			expect(await rows()).toEqual({ users: 0, accounts: 0 });
		} finally {
			client.close();
		}
	});

test("a listener whose email another account already shows can sign up", async () => {
	const { client, db, browser, rows } = await setup();
	try {
		await db
			.insert(schema.users)
			.values({ id: "bob", name: "bob", email: "alice@example.test" });
		const alice = browser();
		await alice.signIn(profile("alice", "alice@example.test"));
		const session = await alice.session();
		expect(session?.user.name).toBe("alice");
		expect(session?.user.id).not.toBe("bob");
		expect(await rows()).toEqual({ users: 2, accounts: 1 });
	} finally {
		client.close();
	}
});

test("a session ends with its account", async () => {
	const { client, db, browser } = await setup();
	try {
		const alice = browser();
		await alice.signIn(profile("alice"));
		expect(await alice.session()).not.toBeNull();
		await db.delete(schema.accounts);
		await db.delete(schema.users);
		expect(await alice.session()).toBeNull();
	} finally {
		client.close();
	}
});

test("a session outlasts a database outage", async () => {
	const { client, browser } = await setup();
	const alice = browser();
	await alice.signIn(profile("alice"));
	client.close();
	expect((await alice.session())?.user.name).toBe("alice");
});
