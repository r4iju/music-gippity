import NextAuth from "next-auth";
import { authConfig } from "~/server/auth-config";
import { getDrizzle } from "~/server/drizzle";

export const {
	handlers: { GET, POST },
	auth,
} = NextAuth(() => authConfig(getDrizzle()));
