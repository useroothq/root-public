// Root Cloud's core layer (GET-754 slice 8). See ./README.md.
//
// The learned ICP scorer's code is open source since 2026-10-29 (src/icp/: the scorer, staking,
// re-scoring, the backtest and the win-model fit); this folder still turns it on. Public core reaches
// `learnedIcpScorer` only through services/icpScorer.ts, which loads it when the folder exists. The
// API and the worker's cloud folders import all of it as '@useroothq/core/features', so they are unchanged.
import type { LearnedIcpScorer } from '../services/icpScorer.js';
import { registerAutomationExtension } from '../services/automationExtension.mjs';
import { retiredBoxJobsExtension } from './retiredBoxJobs.mjs';
import { scoreLead, modelVersion } from '../icp/scorecard.js';
import { scoreAndStake } from '../icp/predictions.js';
import { rescoreEntityFromClaims, rescoreCompanyMembers, rescoreOpenPredictions } from '../icp/rescore.js';

export * from '../icp/scorecard.js';
export * from '../icp/predictions.js';
export * from '../icp/rescore.js';
export * from './discovery.js';
export * from './slackIngestion.mjs';
export * from './slackIdentity.mjs';
export * from './whatsapp.mjs';
export * from './meetingBot.mjs';
export * from '../icp/winModelFit.js';
export * from '../icp/icpBacktest.js';
// The revenue forecast: the period roll-up, its band and the weekly snapshot (GET-843).
export * from './forecast.js';
// Workspace signals (GET-862): definitions, their extraction, and the catalog of what starts a play.
export * from './customSignals.mjs';
// The built-in signal catalogue is public (GET-1575); re-exported so every features consumer is unchanged.
export * from '../services/signalCatalog.mjs';
// The built-in drafters' email voice (GET-902) and what a failed Slack post means (GET-901).
export * from './emailVoice.mjs';
export * from './slackHealth.mjs';
// RevBoxes are retired (GET-1763): their jobs never run. Importing this registers the engine's extension.
export { retiredBoxJobsExtension as automationExtension, isRetiredBoxJob } from './retiredBoxJobs.mjs';
// The Intelligence files, read for call prep, drafts and agents (GET-1042): open source since
// 2026-10-29 (src/context/intelligence.mjs, registered by '@useroothq/core').
export * from '../context/intelligence.mjs';

registerAutomationExtension(retiredBoxJobsExtension);

export const learnedIcpScorer: LearnedIcpScorer = {
  scoreAndStake,
  rescoreEntityFromClaims,
  rescoreCompanyMembers,
  rescoreOpenPredictions,
  scoreLead,
  modelVersion,
};
