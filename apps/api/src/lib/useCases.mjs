// What is this team actually using AI for?
//
// An op name ("v2.context") is a tool, not a job. Nobody's boss asks how many
// times the context endpoint was called; they ask whether the team is getting
// anything out of it. So every op is classified into a JOB — the thing a person
// was trying to get done.
//
// The taxonomy below is derived from this workspace's real traffic, not imported
// from another product. The web questions people actually type ("brief me on my
// meeting with Ottoline", "what's gone quiet", "what patterns are across our
// meetings") and the MCP ops agents actually call (workspace reads, lead ops,
// write-backs) are what defined these categories.

// The jobs: meeting_prep, account_research, follow_up, pattern_analysis, icp_targeting,
// list_building, recording_intel, outreach, data_hygiene, other. The usage filter and the
// chat-turn classifier that also lived here had no caller and were removed (GET-1765).

// ─── Agent traffic: the tool says what the job was ───────────────────────────
//
// An agent calling v2.leads is building a list. One calling v2.observations.write
// is recording what happened. No model needed — the verb IS the intent, and
// guessing with an LLM here would be slower, costlier and less accurate.
const OP_USE_CASES = [
  [/^v2\.leads/,                          'list_building'],
  [/^v2\.observations\.write|^v2\.notes/, 'recording_intel'],
  [/^v2\.account\.merge|dedup|^v2\.verify/, 'data_hygiene'],
  [/^v2\.workspace/,                      'icp_targeting'],   // our own ICP / GTM profile
  [/^v2\.context|^v2\.account|^v2\.query/, 'account_research'],
  [/^v2\.attention/,                      'follow_up'],
  [/^v2\.report/,                         'pattern_analysis'],
  [/enrichment/,                          'list_building'],
];

/** Classify one op by its event type. Returns null when we genuinely can't tell. */
export function useCaseForOp(eventType) {
  const t = String(eventType ?? '');
  for (const [re, uc] of OP_USE_CASES) {
    if (re.test(t)) return uc;
  }
  return null;
}
