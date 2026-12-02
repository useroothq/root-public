// RevBoxes (GET-858, GET-868) are Root Cloud's: boxes of jobs, their Job Builder, the context library,
// workspace signals, datasets and box delivery. Moved out of public core in GET-910; the open-source
// export drops this folder. Apps reach it as '@useroothq/core/features'. The public automation engine reaches
// it only through services/automationExtension.mjs: importing this registers the extension.
import { registerAutomationExtension } from '../../services/automationExtension.mjs';
import { automationExtension } from './automation.mjs';

registerAutomationExtension(automationExtension);

// RevBox configuration and reviewable job proposals (API-first).
export * from './revboxes.mjs';
export * from './accountNames.mjs';
// The workspace context library (GET-875).
export * from './contextLibrary.mjs';
// The built-in drafters' editable email voice (GET-902).
export * from './emailVoice.mjs';
export * from './revboxPlan.mjs';
export * from './revboxCompiler.mjs';
export * from './revboxUsage.mjs';
export * from './revboxRuns.mjs';
// The Job Builder's sessions and approve -> workflow-engine routine (GET-868).
export * from './revboxBuilder.mjs';
// RevBox datasets (GET-874): tables a box's jobs keep, the rows they add and read back.
export * from './revboxDatasets.mjs';
export * from './datasetFormats.mjs';
export * from './revboxExecution.mjs';
// Workspace signals (GET-862): definitions, their extraction, and the catalog of what starts a job.
export * from './customSignals.mjs';
export * from './customSignalExtraction.mjs';
// The built-in signal catalogue is public now (GET-1575): it is the base vocabulary, and a
// public file needed it. Re-exported here so every @useroothq/core/features consumer is unchanged.
export * from '../../services/signalCatalog.mjs';
// Slack trouble named on the job card, the Delivery rail and Results, and alerted once (GET-901).
export * from './slackHealth.mjs';
export * from './slackConnection.mjs';
// RevBox jobs on the engine (GET-868): the box context an AI step reads, box delivery, tables.
export { automationExtension, revboxContextText, revboxRoutineContext, REVBOX_CONTEXT_CHARS, withBoxContextForTest, datasetDedupeKey, boxSlackFormat, BOX_WEBHOOK_FETCH } from './automation.mjs';
