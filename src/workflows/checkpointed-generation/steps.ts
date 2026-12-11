import { FatalError, getWorkflowMetadata, RetryableError } from "workflow";
import type { z } from "zod";
import { IntentSchema } from "~/lib/intent";
import { readRequestIntent } from "~/server/api/intent";
import {
	CheckedSchema,
	checkEvidence,
	repairChecked,
	rerankChecked,
} from "~/server/generation/checking";
import { CuratedSchema, curatePicks } from "~/server/generation/curation";
import { withNotifications } from "~/server/generation/notifications";
import { annotateRecording } from "~/server/generation/provenance";
import {
	ResearchSchema,
	retrieveCandidates,
} from "~/server/generation/research";
import {
	ResolvedSchema,
	resolveRecordings,
} from "~/server/generation/resolution";
import {
	AmbiguousStageError,
	executeStage as executeCheckpoint,
	StageBusyError,
} from "~/server/generation/stage";
import { getRunRepository } from "~/server/generation/store";
import { getSpotifyToken } from "~/server/spotify-token";

function executeStage<T>(...args: Parameters<typeof executeCheckpoint<T>>) {
	return withNotifications(() => executeCheckpoint<T>(...args));
}

async function active(id: string) {
	const owner = getWorkflowMetadata().workflowRunId;
	const row = await getRunRepository().claim(id, owner);
	if (!row?.playlist.contents.request)
		throw new FatalError("Generation is no longer active");
	return { owner, row, request: row.playlist.contents.request };
}

/**
 * A finished stage's output, read back from its checkpoint. Steps pass only
 * the generation id between them, because the Workflow event log keeps step
 * arguments and results after the run ends, outside the scrub that clears
 * Spotify content from finished checkpoints.
 */
async function stageOutput<T>(
	id: string,
	owner: string,
	phase:
		| "intent"
		| "retrieval"
		| "curation"
		| "resolution"
		| "checking"
		| "repair",
	schema: z.ZodType<T>,
): Promise<T> {
	const confirmed = await getRunRepository().confirmedStage(id, owner, phase);
	if (!confirmed) throw new FatalError(`The ${phase} stage has no output`);
	return schema.parse(confirmed.output);
}

function stageError(error: unknown): never {
	if (error instanceof StageBusyError)
		throw new RetryableError(error.message, { retryAfter: "3m" });
	if (error instanceof AmbiguousStageError) throw new FatalError(error.message);
	throw error;
}

export async function interpretIntentStep(id: string) {
	"use step";
	const { owner, row, request } = await active(id);
	try {
		await executeStage(getRunRepository(), id, owner, {
			phase: "intent",
			paid: true,
			schema: IntentSchema.nullable(),
			progress: (intent) => [
				{ kind: "intent", intent, purpose: request.purpose },
			],
			operation: (signal) =>
				readRequestIntent(request, signal, row.run.userId, true),
		});
	} catch (error) {
		stageError(error);
	}
}

export async function retrieveCandidatesStep(id: string) {
	"use step";
	const { owner, row, request } = await active(id);
	const intent = await stageOutput(
		id,
		owner,
		"intent",
		IntentSchema.nullable(),
	);
	let spotifyToken = "";
	try {
		await executeStage(getRunRepository(), id, owner, {
			phase: "retrieval",
			paid: true,
			schema: ResearchSchema,
			prepare: async () => {
				spotifyToken = (await getSpotifyToken(row.run.userId, 10 * 60_000))
					.accessToken;
			},
			progress: (research) => [research.known.event, research.search.event],
			operation: (signal) =>
				retrieveCandidates(
					request,
					intent,
					row.run.userId,
					spotifyToken,
					signal,
				),
		});
	} catch (error) {
		stageError(error);
	}
}

export async function curatePicksStep(id: string) {
	"use step";
	const { owner, row, request } = await active(id);
	const research = await stageOutput(id, owner, "retrieval", ResearchSchema);
	try {
		await executeStage(getRunRepository(), id, owner, {
			phase: "curation",
			paid: true,
			schema: CuratedSchema,
			operation: (signal) =>
				curatePicks(request, research, row.run.userId, signal),
			progress: (output) => [
				{ kind: "name", name: output.name },
				{ kind: "description", description: output.description },
				...output.picks.slice(0, request.trackCount).map((song) => ({
					...song,
					kind: "song" as const,
					origin: "pick" as const,
				})),
			],
		});
	} catch (error) {
		stageError(error);
	}
}

export async function resolveRecordingsStep(id: string) {
	"use step";
	const { owner, row, request } = await active(id);
	const research = await stageOutput(id, owner, "retrieval", ResearchSchema);
	const curated = await stageOutput(id, owner, "curation", CuratedSchema);
	let token = "";
	try {
		await executeStage(getRunRepository(), id, owner, {
			phase: "resolution",
			paid: false,
			schema: ResolvedSchema,
			prepare: async () => {
				token = (await getSpotifyToken(row.run.userId, 5 * 60_000)).accessToken;
			},
			operation: (signal, attempt) =>
				resolveRecordings(
					curated,
					research.intent,
					request.trackCount,
					token,
					signal,
					(line) =>
						getRunRepository().append(
							id,
							owner,
							line.kind === "song" ? annotateRecording(line, research) : line,
							{
								phase: "resolution",
								attempt,
							},
						),
				),
		});
	} catch (error) {
		stageError(error);
	}
}

export async function checkEvidenceStep(id: string) {
	"use step";
	const { owner, row, request } = await active(id);
	const research = await stageOutput(id, owner, "retrieval", ResearchSchema);
	const resolved = await stageOutput(id, owner, "resolution", ResolvedSchema);
	try {
		await executeStage(getRunRepository(), id, owner, {
			phase: "checking",
			paid: false,
			schema: CheckedSchema,
			operation: (signal, attempt) =>
				checkEvidence(
					resolved,
					research,
					request,
					row.run.userId,
					signal,
					(line) =>
						getRunRepository().append(id, owner, line, {
							phase: "checking",
							attempt,
						}),
				),
		});
	} catch (error) {
		stageError(error);
	}
}

export async function repairRecordingsStep(id: string) {
	"use step";
	const { owner, row, request } = await active(id);
	const research = await stageOutput(id, owner, "retrieval", ResearchSchema);
	const checked = await stageOutput(id, owner, "checking", CheckedSchema);
	let token = "";
	try {
		await executeStage(getRunRepository(), id, owner, {
			phase: "repair",
			paid: true,
			schema: CheckedSchema,
			prepare: async () => {
				token = (await getSpotifyToken(row.run.userId, 10 * 60_000))
					.accessToken;
			},
			operation: (signal, attempt) =>
				repairChecked(
					checked,
					research,
					request,
					row.run.userId,
					token,
					signal,
					(line) =>
						getRunRepository().append(id, owner, line, {
							phase: "repair",
							attempt,
						}),
				),
		});
	} catch (error) {
		stageError(error);
	}
}

export async function rerankRecordingsStep(id: string) {
	"use step";
	const { owner, row, request } = await active(id);
	const research = await stageOutput(id, owner, "retrieval", ResearchSchema);
	const repaired = await stageOutput(id, owner, "repair", CheckedSchema);
	try {
		await executeStage(getRunRepository(), id, owner, {
			phase: "rerank",
			paid: true,
			schema: CheckedSchema,
			operation: (signal, attempt) =>
				rerankChecked(
					repaired,
					research,
					request,
					row.run.userId,
					signal,
					(line) =>
						getRunRepository().append(id, owner, line, {
							phase: "rerank",
							attempt,
						}),
				),
		});
	} catch (error) {
		stageError(error);
	}
}

export async function finalizePlaylistStep(id: string) {
	"use step";
	await withNotifications(
		() => getRunRepository().finalize(id, getWorkflowMetadata().workflowRunId),
		true,
	);
}

export async function recordFailureStep(id: string) {
	"use step";
	await withNotifications(
		() =>
			getRunRepository().fail(id, getWorkflowMetadata().workflowRunId, {
				code: "unavailable",
				message:
					"Generation could not finish. Your saved recordings are available; generate another playlist to try again.",
			}),
		true,
	);
}
