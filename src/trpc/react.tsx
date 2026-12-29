"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createTRPCClient,
	httpBatchLink,
	loggerLink,
	routerType,
} from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type React from "react";
import { useMemo } from "react";

import type { AppRouter } from "~/server/api/root";
import { getBaseUrl, transformer } from "./shared";

const router = routerType<AppRouter>();

export const { TRPCProvider, useTRPC, useTRPCClient } = createTRPCContext({
	router,
});

type Props = {
	children: React.ReactNode;
};

export function TRPCReactProvider({ children }: Props) {
	const queryClient = new QueryClient();

	// Create two separate clients for api and apiEdge
	const trpcClient = useMemo(
		() =>
			createTRPCClient({
				router,
				links: [
					loggerLink({
						enabled: (op) =>
							process.env.NODE_ENV === "development" ||
							(op.direction === "down" && op.result instanceof Error),
					}),
					httpBatchLink({
						transformer,
						url: `${getBaseUrl()}/api/trpc`,
						headers: { "x-trpc-source": "react" },
					}),
				],
			}),
		[],
	);

	return (
		<QueryClientProvider client={queryClient}>
			<TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
				{children}
			</TRPCProvider>
		</QueryClientProvider>
	);
}
