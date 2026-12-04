// The learned ICP scorer's door in the API (GET-754 slice 8, open source since GET-1722).
//
// A workspace's accounts are scored by Root's learned scorecard or by the workspace's own model,
// posted to POST /v2/scores (GET-586). The learned half: building the scorecard from the ICP
// (lib/scorecardSeed.mjs), learning from closed deals (lib/closedDealsLearn.mjs), the learned-model
// export (lib/icpModel.mjs) and the POST /v2/score verb (lib/scoreIdentifier.mjs). They load on
// first use, so a route that never scores never pays for them.
// Core's half (staking, re-scoring) has its own door: packages/core/src/services/icpScorer.ts.

let loading = null;
/** The learned ICP model's API half. Loaded once. */
export function learnedIcpModel() {
  loading ??= Promise.all([
    import('./scorecardSeed.mjs'),
    import('./icpModel.mjs'),
    import('./closedDealsLearn.mjs'),
    import('./scoreIdentifier.mjs'),
  ]).then(([seed, model, learn, score]) => ({
    seedScorecardFromMemory: seed.seedScorecardFromMemory,
    readIcpModel: model.readIcpModel,
    learnFromClosedDeals: learn.learnFromClosedDeals,
    scoreIdentifier: score.scoreIdentifier,
    scoreLeadsInline: score.scoreLeadsInline,
  }));
  return loading;
}
