// A skill's result kept in the GTM Brain (GET-1895): brain/reports/<kind>/<day>-<title>.md.
//
// A pipeline review, a forecast, a win/loss or a leadership brief is drawn in the person's own agent
// (an artifact, a canvas, a document) and then kept here, so the team and every agent can find the last
// one and the next one can say what moved. A report is a dated record, not strategy: it is written, not
// proposed, and it never changes another Brain file. The audit keeps its own place (brain/audits/).

export const REPORTS_DIR = 'brain/reports';

/** The kinds of report, each its own folder under brain/reports/. */
export const REPORT_KINDS = {
  'pipeline-review': 'pipeline-reviews',
  'pipeline-risk': 'pipeline-risk',
  forecast: 'forecasts',
  'win-loss': 'win-loss',
  'crm-review': 'crm-reviews',
  'icp-review': 'icp-reviews',
  objections: 'objections',
  coaching: 'coaching',
  'leadership-brief': 'leadership-briefs',
  'account-brief': 'account-briefs',
  other: 'other',
};

const slugOf = (t) => String(t ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');

const dayOf = (d) => {
  const s = String(d ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null;
};

/**
 * Where a report goes and the text it is saved as. Pure.
 * -> { path, text, title } or { error }
 */
export function reportFile({ kind, title, text, day = null } = {}, now = new Date()) {
  const folder = REPORT_KINDS[String(kind ?? '').trim().toLowerCase()];
  if (!folder) return { error: 'invalid_kind', kinds: Object.keys(REPORT_KINDS) };
  const t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const body = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!t || !body) return { error: 'title_and_text_required' };
  const d = dayOf(day) ?? now.toISOString().slice(0, 10);
  const path = `${REPORTS_DIR}/${folder}/${d}-${slugOf(t) || 'report'}.md`;
  // Front matter the Brain reads (title), plus what kind and day it is. A text with its own is kept as it is.
  const head = body.startsWith('---\n') ? '' : `---\ntitle: ${JSON.stringify(t)}\nkind: ${kind}\ndate: ${d}\n---\n\n`;
  return { path, text: `${head}${body}\n`, title: t };
}
