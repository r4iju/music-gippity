// src/app/api/edge/recommendations/route.ts

import type { ServerRuntime } from "next";
import { z } from "zod";
import {
	CREATIVITY,
	CREATIVITY_LEVELS,
	DEFAULT_CREATIVITY,
} from "~/lib/creativity";
import { ENGINE_IDS } from "~/lib/engines";
import { runEngine } from "~/server/api/engines";
import { curatorSystemPrompt } from "~/server/api/engines/common";
import { processEngineStream } from "~/server/api/stream-helpers";
import { auth } from "~/server/auth";
import { logger } from "~/utils";

export const runtime = "edge" satisfies ServerRuntime;

// Everything here is interpolated into a prompt, hence the size bounds. The
// browser keeps rejected artists between visits, so a long list is cut to its
// latest entries rather than refused.
const Label = z.string().max(300);
const LabelList = z.array(Label).transform((labels) => labels.slice(-200));
const RecommendationSchema = z.object({
	engine: z.enum(ENGINE_IDS),
	mood: Label,
	genres: LabelList,
	selectedArtists: LabelList,
	rejectedArtists: LabelList,
	expectedCount: z.number().int().min(0).max(50),
	creativity: z.enum(CREATIVITY_LEVELS).default(DEFAULT_CREATIVITY),
});

function createRecommendationPrompt({
	mood,
	genres,
	expectedCount,
	selectedArtists,
	rejectedArtists,
}: Omit<
	z.infer<typeof RecommendationSchema>,
	"engine" | "creativity"
>): string {
	const genreClause =
		genres.length > 0
			? ` and the genres ${genres.join(", ")}`
			: " in any genre";
	return `Based on the mood "${mood}"${genreClause}, please recommend exactly ${expectedCount} new artists that have not been previously selected.
Do use the following selected artists as a reference for similarity: ${selectedArtists.join(", ") || "none"}.
Exclude the following rejected artists: ${rejectedArtists.join(", ") || "none"}.
Provide the response in the following JSON format:
[
  {
    "artist": "Artist Name 1"
  },
  {
    "artist": "Artist Name 2"
  },
  ...
]
Do not include any extra text.`;
}

export async function POST(req: Request) {
	const session = await auth();
	if (!session) return new Response("Unauthorized", { status: 401 });

	const parsed = RecommendationSchema.safeParse(
		await req.json().catch(() => null),
	);
	if (!parsed.success) return new Response("Invalid request", { status: 400 });

	try {
		const {
			engine,
			mood,
			genres,
			selectedArtists,
			rejectedArtists,
			expectedCount,
			creativity,
		} = parsed.data;
		const prompt = createRecommendationPrompt({
			mood,
			genres,
			expectedCount,
			selectedArtists,
			rejectedArtists,
		});
		logger.info(`Using ${engine} engine.`);
		const result = await runEngine(engine, {
			system: curatorSystemPrompt,
			prompt,
			temperature: CREATIVITY[creativity].temperature,
		});

		if (result instanceof Response) {
			logger.error(`Engine answered with HTTP ${result.status}`);
			return new Response("Could not get recommendations", { status: 502 });
		}

		const textEncoder = new TextEncoder();
		const incrementalStream = new ReadableStream<Uint8Array>({
			async start(controller) {
				await processEngineStream<{ artist: string }>(
					result,
					controller,
					(obj) => {
						// For recommendations, simply forward objects that have an "artist" property.
						if ("artist" in obj) {
							controller.enqueue(
								textEncoder.encode(`${JSON.stringify(obj)}\n`),
							);
						} else {
							logger.warning("Unrecognized object:", obj);
						}
					},
				);
				controller.close();
			},
		});

		return new Response(incrementalStream, {
			headers: { "Content-Type": "text/event-stream; charset=utf-8" },
		});
	} catch (error: unknown) {
		logger.error("Error in /api/recommendations:", error as Error);
		return new Response("Could not get recommendations", { status: 500 });
	}
}
