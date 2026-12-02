// Send a Pulse point to Linear (GET-1299): a Feature ask, Bug or Friction becomes an issue, with who
// asked, when, and their words. The Insights board did this for its topics; Pulse replaced the board.
//
// No new storage: the point's link in the app is the key. Linear keeps attachments by URL, so a second
// send finds the issue the first one filed and returns it instead of filing another.

export const LINEAR_TAGS = new Set(['feature_ask', 'bug', 'friction']);
const LABEL = { feature_ask: 'Feature ask', bug: 'Bug', friction: 'Friction' };

const Q_ATTACHMENTS_FOR_URL = `query AttachmentsForUrl($url: String!) {
  attachmentsForURL(url: $url) { nodes { issue { id identifier url } } }
}`;
const M_ISSUE_CREATE = `mutation IssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier url } }
}`;
const M_ATTACHMENT_CREATE = `mutation AttachmentCreate($input: AttachmentCreateInput!) {
  attachmentCreate(input: $input) { success }
}`;

const one = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Where a point lives in the app: the key a second send finds its issue by. Pure. */
export function pointUrl(base, topicId, beliefId) {
  return `${String(base).replace(/\/+$/, '')}/memory?topic=${topicId}&point=${beliefId}`;
}

/**
 * The issue for a point: a short title from its kind and topic, and a body with the point, who it came
 * from and their own words. `sources` are the facts behind it that the sender may read. Pure.
 */
export function issueInput({ teamId, url, topic, text, tags, from = [], sources = [] }) {
  const kind = tags.find((t) => LINEAR_TAGS.has(t));
  const title = one(`${LABEL[kind] ?? 'Feedback'} · ${topic}: ${text}`, 120);
  const who = from.length ? `\n\nFrom: ${from.map((f) => f.name ?? 'someone').join(', ')}` : '';
  const said = sources.slice(0, 6).map((s) => `- ${s.said_at ? `${String(s.said_at).slice(0, 10)}: ` : ''}${one(s.content, 300)}${s.quote ? `\n  > ${one(s.quote, 300)}` : ''}`).join('\n');
  const description = `${one(text, 1500)}${who}${said ? `\n\n**What was said**\n${said}` : ''}\n\n[Open in Root](${url})`;
  return { teamId, title, description };
}

/**
 * File the point in Linear, or return the issue a previous send filed. `point` is what the route read
 * and checked the viewer may see: { id, topic_id, topic, text, tags, from, sources }.
 */
export async function sendPointToLinear(point, { gql, teamId, appUrl }) {
  if (!point.tags?.some((t) => LINEAR_TAGS.has(t))) return { status: 400, body: { error: 'not_a_product_point', message: 'Only a Feature ask, Bug or Friction goes to Linear.' } };
  const url = pointUrl(appUrl, point.topic_id, point.id);
  const found = await gql(Q_ATTACHMENTS_FOR_URL, { url });
  const existing = found?.attachmentsForURL?.nodes?.find((n) => n?.issue)?.issue ?? null;
  if (existing) return { status: 200, body: { created: false, issue: existing } };
  const res = await gql(M_ISSUE_CREATE, { input: issueInput({ teamId, url, ...point }) });
  const issue = res?.issueCreate?.success ? res.issueCreate.issue : null;
  if (!issue) return { status: 502, body: { error: 'linear_issue_failed', message: 'Linear did not create the issue.' } };
  await gql(M_ATTACHMENT_CREATE, { input: { issueId: issue.id, url, title: `Root · ${one(point.topic, 60)}`, subtitle: one(point.text, 80) } }).catch(() => {});
  return { status: 201, body: { created: true, issue } };
}
