// Call scope/topic classification & operational workflow connector routing (GET-1942).
// Pure functions shared across API, worker, and frontend-compatible specs so call_ended routing
// and connector eligibility never diverge.

export const CALL_SCOPES = Object.freeze(['all', 'internal', 'external']);
export const CALL_TOPICS = Object.freeze(['product_dev', 'gtm', 'customer', 'hiring', 'ops', 'general']);
export const LINEAR_MODES = Object.freeze(['always', 'product_dev']);

const TOPIC_KEYWORDS = {
  product_dev: [
    /\b(linear|roadmap|sprint|backlog|pr\b|pull request|deploy|release|migration|schema|endpoint|api\b|mcp\b|frontend|backend|bug|regression|architecture|refactor|feature|spec|engineering|ship|shipped|staging|prod|database|supabase|worker|workflow engine|codebase)\b/i,
    /\b(product development|product dev|build|implement|ticket|issue|GET-\d+)\b/i,
  ],
  gtm: [
    /\b(pipeline|outbound|positioning|campaign|icp\b|pricing|content|blog|youtube|seo|geo\b|demo|prospect|sales|funnel|conversion|marketing|messaging|lead|cold email|linkedin)\b/i,
  ],
  customer: [
    /\b(onboarding|renewal|churn|support|qbr|implementation|customer success|account review|escalation|adoption|expansion|contract renewal)\b/i,
  ],
  hiring: [
    /\b(candidate|interview|hiring|recruiting|offer|headcount|role|resume|applicant|debrief)\b/i,
  ],
  ops: [
    /\b(finance|invoice|legal|compliance|soc2|payroll|tax|accounting|budget|vendor|procurement|billing|admin)\b/i,
  ],
};

/** Classify a finished call as 'internal' or 'external'. Pure. */
export function classifyCallScope(call = {}) {
  if (!call || typeof call !== 'object') return 'external';
  const ct = String(call.callType ?? call.call_type ?? '').toLowerCase().trim();
  const rel = String(call.relationship ?? '').toLowerCase().trim();
  if (call.isInternal === true || ct === 'internal' || rel === 'teammate') return 'internal';
  return 'external';
}

/**
 * Deterministic topic classification over a call's title, summary, and transcript excerpt.
 * Returns { primary, topics } where topics is ordered by score descending. Pure.
 */
export function classifyCallTopic({ title = '', summary = '', transcript = '' } = {}) {
  const head = `${String(title ?? '')}\n${String(summary ?? '')}`.slice(0, 4000);
  const tail = String(transcript ?? '').slice(0, 6000);
  const scores = new Map();
  for (const [topic, patterns] of Object.entries(TOPIC_KEYWORDS)) {
    let score = 0;
    for (const re of patterns) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      const headHits = (head.match(g) ?? []).length;
      const tailHits = (tail.match(g) ?? []).length;
      score += headHits * 3 + Math.min(tailHits, 10);
    }
    if (score > 0) scores.set(topic, score);
  }
  if (!scores.size) return { primary: 'general', topics: ['general'] };
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return { primary: ranked[0], topics: ranked };
}

/**
 * Does a call_ended workflow trigger match this classified call? Pure.
 * triggerConfig: { call_scope?: 'all'|'internal'|'external', topics?: string[], tools?: string[] }
 * call: { scope: 'internal'|'external', topics: string[], source?: string|null }
 */
export function matchesCallTrigger(triggerConfig = {}, call = {}) {
  const cfg = triggerConfig && typeof triggerConfig === 'object' ? triggerConfig : {};
  const scope = call.scope ?? classifyCallScope(call);
  const topics = Array.isArray(call.topics) && call.topics.length ? call.topics : ['general'];

  const wantScope = CALL_SCOPES.includes(cfg.call_scope) ? cfg.call_scope : 'all';
  if (wantScope !== 'all' && wantScope !== scope) {
    return { matched: false, scope, topics, reason: `scope_mismatch:${wantScope}` };
  }

  const wantTopics = Array.isArray(cfg.topics) ? cfg.topics.filter((t) => CALL_TOPICS.includes(t)) : [];
  if (wantTopics.length && !wantTopics.some((t) => topics.includes(t))) {
    return { matched: false, scope, topics, reason: 'topic_mismatch' };
  }

  const wantTools = Array.isArray(cfg.tools) ? cfg.tools.map((s) => String(s).toLowerCase().trim()).filter(Boolean) : [];
  const recorder = String(call.source ?? '').toLowerCase().trim();
  if (wantTools.length && (!recorder || !wantTools.includes(recorder))) {
    return { matched: false, scope, topics, reason: 'recorder_mismatch' };
  }

  return { matched: true, scope, topics };
}

/**
 * Should the Linear connector be enabled for this workflow run? Pure.
 * - linearCfg.on must be true.
 * - mode 'always' enables Linear on every run.
 * - mode 'product_dev' enables Linear on manual tests (no callContext) OR when callContext matches product_dev.
 */
export function shouldEnableLinear(linearCfg = null, callContext = null) {
  if (!linearCfg || linearCfg.on !== true) return false;
  const mode = LINEAR_MODES.includes(linearCfg.mode) ? linearCfg.mode : 'product_dev';
  if (mode === 'always' || !callContext) return true;
  const topics = Array.isArray(callContext.topics) ? callContext.topics : [];
  return topics.includes('product_dev');
}

/** Ready-made Post-Meeting Brief operational workflow template (GET-1942). */
export const POST_MEETING_BRIEF_TEMPLATE = Object.freeze({
  id: 'post_meeting_brief',
  name: 'Post-Meeting Brief',
  description: 'After internal product calls, cross-check Linear and write a private brief with decisions, priorities, and commitments.',
  visibility: 'personal',
  brain_enabled: false,
  memory_enabled: false,
  trigger: { kind: 'call_ended', call_scope: 'internal', topics: ['product_dev'], tools: [] },
  instructions: [
    'Write a concise, actionable post-meeting brief for the call that just ended.',
    'If Linear tools are available, search existing issues related to the topics discussed so you can link exact issue keys (e.g. GET-xxxx) and avoid duplicates.',
    'Structure the brief in markdown with:',
    '# Post-Meeting Brief: <Call Title>',
    '## Key Decisions',
    '## Product Development Priorities (ordered by urgency)',
    '## Commitments & Next Steps (with owner and target timing)',
    '## Related Linear Issues (existing keys + gaps worth filing)',
    'Never invent facts, issue keys, or quotes. Cite what was actually said on the call.',
  ].join('\n'),
});
