// Root Cloud's core layer (GET-754 slice 8). See ./README.md.
//
// The learned ICP scorer's code is open source since 2026-10-29 (src/icp/: the scorer, staking,
// re-scoring, the backtest and the win-model fit); this folder still turns it on. Public core reaches
// `learnedIcpScorer` only through services/icpScorer.ts, which loads it when the folder exists. The
// API and the worker's cloud folders import all of it as '@useroothq/core/features', so they are unchanged.
import type { LearnedIcpScorer } from '../services/icpScorer.js';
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
// RevBoxes and the Job Builder (GET-910). Importing this registers the automation engine's extension.
export * from './revboxes/index.mjs';
// The Intelligence files, read for call prep, drafts and agents (GET-1042): open source since
// 2026-10-29 (src/context/intelligence.mjs, registered by '@useroothq/core').
export * from '../context/intelligence.mjs';

export const learnedIcpScorer: LearnedIcpScorer = {
  scoreAndStake,
  rescoreEntityFromClaims,
  rescoreCompanyMembers,
  rescoreOpenPredictions,
  scoreLead,
  modelVersion,
};
