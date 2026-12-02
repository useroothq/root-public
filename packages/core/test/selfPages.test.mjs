// Who we are (GET-1174): the pages about our own company and people, and what a read gets from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asDraft, isDraft, withoutDraft, pageText, pageSections, whoWeAreDigest, pageTitle, aboutCompany, competitorEvidence, buildCompetitorPagePrompt, companyEvidence, isBrandName, notCompetitor, asNotCompetitor, isNotCompetitor } from '../src/context/selfPages.mjs';

const ABOUT = `# About Lumen

Lumen keeps one memory of every customer conversation for sales teams.

## What we do
- Reads calls and emails into facts

## Our thesis
- Teams want a memory to build on, not another CRM

## Around us
- **Gridbook**: open-source CRM you build on

## Names we're heard as
Lumen, Lumin`;

const PROFILE = `# Ada Rossi

Builds two companies at once.

## Ventures
- **Lumen**: sales memory. With Ben Ito. *(calls: 2026-10-01, 2026-10-03)*
- **Harbor**: company brain for property firms. With Kai Vos (Vos Capital). *(calls: 2026-10-05)*

## People around them
- **Kai Vos**: partner in Harbor. *(calls: 2026-10-05)*

## Working on now
- Pitch for Harbor *(2026-10-05)*`;

test('a page nobody reviewed yet is read all the same, without its draft lines', () => {
  const draft = asDraft(ABOUT, 'written from lumen.io.');
  assert.ok(isDraft(draft));
  const d = whoWeAreDigest({ about: draft });
  assert.match(d, /Our company: Lumen\./);
  assert.doesNotMatch(d, /Draft by (Root|Root)|root:draft/);
  assert.ok(!isDraft(withoutDraft(draft)));
  assert.equal(pageTitle(withoutDraft(draft)), 'About Lumen');
});

test('the digest holds our thesis, who is around us, and every venture of who recorded the call, without call dates', () => {
  const d = whoWeAreDigest({ about: ABOUT, profile: PROFILE });
  assert.match(d, /Our company: Lumen\./);
  assert.match(d, /Teams want a memory to build on/);
  assert.match(d, /Gridbook/);
  assert.match(d, /\*\*Lumen\*\*.*\n.*\*\*Harbor\*\*: company brain for property firms\. With Kai Vos \(Vos Capital\)\./);
  assert.doesNotMatch(d, /calls:/);
  assert.equal(pageSections(PROFILE)['Working on now'], '- Pitch for Harbor *(2026-10-05)*');
});

test('a web page reads as its text', () => {
  assert.equal(pageText('<html><style>x{}</style><h1>Lumen</h1><p>Memory&nbsp;for <b>sales</b></p><script>1</script></html>'), 'Lumen\n Memory for sales');
});

test('a call about another of our ventures does not count toward the company page; an untagged one does', () => {
  const names = ['About Lumen', 'Lumen Labs', 'lumen.io'];
  assert.ok(aboutCompany('Lumen', names));
  assert.ok(aboutCompany('lumen.io', names));
  assert.ok(aboutCompany(null, names));
  assert.ok(!aboutCompany('Harbor', names));
  assert.ok(!aboutCompany('Harbor (with Vos Capital)', names));
});

test('a competitor gathers every call that names it, one page for one name however it was spelled', () => {
  const runs = [
    { date: '2026-10-01', output: { frame: { discussed: [{ name: 'Gridbook (gridbook.io)', what: 'competitor', note: 'Open CRM you build on' }] },
      items: [{ kind: 'relayed', about: 'p1', fact: 'A prospect asked how this differs from Gridbook', from: 'a prospect' }, { kind: 'ours', fact: 'We read calls into facts' }] } },
    { date: '2026-10-05', output: { frame: { discussed: [{ name: 'Gridbook', what: 'competitor' }, { name: 'Vos Capital', what: 'company' }] },
      items: [{ kind: 'mention', about: 'x:Gridbook', fact: 'Raised prices this quarter' }] } },
  ];
  const [g, ...rest] = competitorEvidence(runs);
  assert.equal(rest.length, 0);
  assert.equal(g.name, 'Gridbook');
  assert.deepEqual(g.calls, ['2026-10-01', '2026-10-05']);
  assert.deepEqual(g.evidence.map((e) => e.kind), ['named', 'relayed', 'mention']);
  const p = buildCompetitorPagePrompt({ ourCompany: 'Lumen', competitor: g });
  assert.match(p.user, /2026-10-01 · relayed \(from a prospect\): A prospect asked how this differs from Gridbook/);
  assert.match(p.system, /never add what you\nknow about the company from elsewhere/);
});

test('the company page hears a teammate who is not a member, but only in a call among ourselves', () => {
  const roster = [{ ref: 'u1', side: 'us', id: 'm1' }, { ref: 'p1', side: 'them', id: 'c-teammate' }, { ref: 'p2', side: 'them', id: 'c-buyer' }];
  const runs = [
    { date: '2026-07-13', output: { roster, frame: { type: 'partner_planning', discussed: [{ name: 'Gridbook', what: 'competitor' }] },
      items: [{ kind: 'learned', speaker: 'p1', fact: 'Teams want one memory, not another CRM' }, { kind: 'ours', speaker: 'u1', fact: 'We read calls into facts' }] } },
    { date: '2026-07-20', output: { roster, frame: { type: 'sale', discussed: [] },
      items: [{ kind: 'learned', speaker: 'p2', fact: 'Budget is $40k' }, { kind: 'learned', speaker: 'p1', fact: 'Said in front of a buyer' }] } },
  ];
  const { said, named } = companyEvidence(runs, new Set(['c-teammate']));
  assert.deepEqual(said, ['Teams want one memory, not another CRM (2026-07-13)', 'We read calls into facts (2026-07-13)']);
  assert.deepEqual(named.map((n) => n.name), ['Gridbook']);
});

test('competitors: a description is no name, and two spellings of one company are one page', () => {
  for (const n of ['Gridbook', 'Day AI', 'reo.dev', 'T3 Chat', 'Athena HQ']) assert.ok(isBrandName(n), n);
  for (const n of ['Inbox management platform', 'Signal-based website', 'Context graph for every GTM agent']) assert.ok(!isBrandName(n), n);
  const runs = [
    { date: '2026-07-01', output: { frame: { discussed: [{ name: 'Quorliss', what: 'competitor', note: 'Proposal tool' }, { name: 'Inbox management platform', what: 'competitor', note: 'x' }] } } },
    { date: '2026-07-08', output: { frame: { discussed: [{ name: 'Quorlis', what: 'competitor', note: 'Sends proposals' }, { name: 'Ferro', what: 'competitor' }] } } },
    { date: '2026-07-09', output: { frame: { discussed: [{ name: 'Quorliss', what: 'competitor' }, { name: 'Ferro HQ', what: 'competitor' }] } } },
  ];
  const found = competitorEvidence(runs);
  assert.deepEqual(found.map((c) => c.name).sort(), ['Ferro', 'Quorliss']);
  assert.deepEqual(found.find((c) => c.name === 'Quorliss').calls, ['2026-07-01', '2026-07-08', '2026-07-09']);
});

test('competitors: the writer can say they are none, and the page is kept but marked', () => {
  const p = buildCompetitorPagePrompt({ competitor: { name: 'Ferro', evidence: [] } });
  assert.match(p.system, /NOT A COMPETITOR/);
  assert.equal(notCompetitor('NOT A COMPETITOR: an enrichment tool the prospect uses'), 'an enrichment tool the prospect uses');
  assert.equal(notCompetitor('# Ferro\n\nSells proposals.'), null);
  const kept = asNotCompetitor(asDraft('# Ferro\n\nSells proposals.', 'written from 1 call.'), 'a tool they use');
  assert.ok(isNotCompetitor(kept));
  assert.match(kept, /# Ferro\n\nSells proposals\./);
  assert.ok(isNotCompetitor(asNotCompetitor(kept, 'still a tool')));
  assert.equal(kept.match(/Not a competitor/g).length, 1);
});

test('a read knows what we do and who our buyer is, so a competitor is judged by that, in any business', () => {
  const about = `# About Harrowgate Partners\n\nHarrowgate buys founder-owned industrial services companies.\n\n## What we do\n- Buys majority stakes\n\n## Who it's for\n- **Our buyer:** founders selling a majority stake\n\n## Our thesis\n- Founders stay on`;
  const d = whoWeAreDigest({ about });
  assert.match(d, /What we do:\n- Buys majority stakes/);
  assert.match(d, /Our buyer:\*\* founders selling a majority stake/);
  const p = buildCompetitorPagePrompt({ competitor: { name: 'Kestrel Capital', evidence: [] }, about });
  assert.match(p.system, /for OUR buyer \(its "Our buyer"\)/);
  assert.match(p.system, /got an offer, quote or pitch from them/);
  assert.match(p.system, /bank, lawyers or advisers/);
});
