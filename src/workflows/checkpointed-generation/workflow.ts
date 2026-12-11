import {
	checkEvidenceStep,
	curatePicksStep,
	finalizePlaylistStep,
	interpretIntentStep,
	recordFailureStep,
	repairRecordingsStep,
	rerankRecordingsStep,
	resolveRecordingsStep,
	retrieveCandidatesStep,
} from "./steps";

export async function checkpointedGenerationWorkflow(id: string) {
	"use workflow";
	try {
		// Steps pass only the id: the Workflow event log keeps every step's
		// arguments and result, so each stage reads its inputs from checkpoints.
		await interpretIntentStep(id);
		await retrieveCandidatesStep(id);
		await curatePicksStep(id);
		await resolveRecordingsStep(id);
		await checkEvidenceStep(id);
		await repairRecordingsStep(id);
		await rerankRecordingsStep(id);
		await finalizePlaylistStep(id);
	} catch {
		await recordFailureStep(id);
	}
}
