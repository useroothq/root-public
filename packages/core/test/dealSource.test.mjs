// Where a customer came from (GET-1857): the reader's `source` field, the state observation it
// becomes, a deal's source, and wins by source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseSource, sourceObservation, sourceText, SOURCE_PROPERTY } from '../src/engineV2/dealSource.mjs';
import { dealSource, summarizeWinsBySource } from '../src/services/dealSource.mjs';

test('normaliseSource keeps a known channel and who brought them; anything else is null', () => {
  assert.deepEqual(normaliseSource({ channel: 'partner', via: 'Fernpoint' }), { channel: 'partner', via: 'Fernpoint' });
  assert.deepEqual(normaliseSource({ channel: 'founder network', via: '' }), { channel: 'founder_network', via: null });
  assert.deepEqual(normaliseSource('free trial'), { channel: 'inbound_trial', via: null });
  assert.deepEqual(normaliseSource({ channel: 'Outbound' }), { channel: 'outbound', via: null });
  assert.equal(normaliseSource({ channel: 'magic' }), null);
  assert.equal(normaliseSource(['partner']), null);
  assert.equal(normaliseSource(null), null);
  assert.equal(normaliseSource({ channel: 'referral', via: 'x'.repeat(90) }).via.length, 60);
});

test('sourceObservation is keyed on the conversation and the company, and sourceText reads it', () => {
  const o = sourceObservation({ workspaceId: 'w', entityId: 'c1', value: { channel: 'partner', via: 'Fernpoint' }, sourceRef: 'source://m/1', observedAt: '2026-10-01', quote: 'Fernpoint sent us Marlow' });
  assert.equal(o.property, SOURCE_PROPERTY);
  assert.equal(o.kind, 'state');
  assert.equal(o.externalId, 'source:source://m/1:c1');
  assert.equal(o.raw.quote, 'Fernpoint sent us Marlow');
  assert.equal(sourceText({ channel: 'partner', via: 'Fernpoint' }), 'A partner (Fernpoint)');
  assert.equal(sourceText({ channel: 'inbound_trial' }), 'Inbound: the free trial');
});

test('dealSource: the earliest stated source wins; a later one naming who fills in the name', () => {
  const s = dealSource({ stated: [
    { id: 'b', value: { channel: 'partner', via: 'Fernpoint' }, observed_at: '2026-11-01', raw: { quote: 'Fernpoint sent them' } },
    { id: 'a', value: { channel: 'partner', via: null }, observed_at: '2026-09-01', source_ref: 'r1', raw: { quote: 'a partner introduced us' } },
  ] });
  assert.equal(s.channel, 'partner');
  assert.equal(s.via, 'Fernpoint');
  assert.equal(s.basis, 'stated');
  assert.equal(s.quote, 'a partner introduced us');
  assert.equal(s.statements, 2);
});

test('dealSource falls back to the first touch, and is unknown with nothing to go on', () => {
  const sent = dealSource({ touches: [
    { id: '2', property: 'interaction.email_received', observed_at: '2026-05-03' },
    { id: '1', property: 'interaction.email_sent', observed_at: '2026-05-01' },
  ] });
  assert.deepEqual([sent.channel, sent.basis], ['outbound', 'first_touch']);
  const theyWrote = dealSource({ touches: [{ id: '1', property: 'interaction.email_received', observed_at: '2026-05-01' }] });
  assert.deepEqual([theyWrote.channel, theyWrote.basis], ['unknown', 'none']);
  assert.equal(dealSource().channel, 'unknown');
  // A stated source beats the first touch.
  const both = dealSource({ stated: [{ id: 'x', value: { channel: 'inbound_trial' }, observed_at: '2026-06-01' }], touches: [{ id: '1', property: 'interaction.email_sent', observed_at: '2026-05-01' }] });
  assert.equal(both.channel, 'inbound_trial');
});

test('summarizeWinsBySource puts every win in one source, partners by name, and the counts add up', () => {
  const w = (name, source, v = 20000) => ({ deal_id: name, entity_id: name, name, value_usd: v, source });
  const net = { channel: 'founder_network', via: 'Dana Reyes', basis: 'stated' };
  const r = summarizeWinsBySource([
    w('Kestrel', net), w('Pinewood', net), w('Alder', net),
    w('Marlow', { channel: 'partner', via: 'Fernpoint', basis: 'stated' }),
    w('Tidewell', { channel: 'inbound_trial', via: null, basis: 'stated' }),
    w('Cobb', { channel: 'outbound', basis: 'first_touch' }),
    w('Quay', { channel: 'unknown', basis: 'none' }, null),
  ]);
  assert.equal(r.total, 7);
  assert.equal(r.known, 6);
  assert.equal(r.sources.reduce((n, s) => n + s.wins, 0), 7);
  assert.equal(r.sources[0].channel, 'founder_network');
  assert.equal(r.sources[0].wins, 3);
  assert.equal(r.sources[0].value_usd, 60000);
  assert.equal(r.sources[0].share_pct, 42.9);
  const partner = r.sources.find(s => s.channel === 'partner');
  assert.equal(partner.label, 'A partner (Fernpoint)');
  assert.equal(r.sources.find(s => s.channel === 'outbound').first_touch, 1);
  assert.equal(r.sources.find(s => s.channel === 'unknown').value_usd, null);
  assert.ok(r.split.includes("A founder's own network: 3"));
  assert.deepEqual(summarizeWinsBySource([]), { total: 0, known: 0, sources: [], split: [] });
});

test('a source said with doubt gives way to one said plainly, whichever came first (GET-1885)', async () => {
  const { dealSource: ds } = await import('../dist/services/dealSource.mjs');
  const s = ds({ stated: [
    { id: '1', value: { channel: 'inbound' }, observed_at: '2026-08-06', raw: { quote: 'I think someone in a Slack community mentioned it? Or maybe it was a podcast.' } },
    { id: '2', value: { channel: 'founder_network', via: 'Theo Lind' }, observed_at: '2026-10-14', raw: { quote: 'Six came through people I know: Kestrel, Marlow, Alder.' } },
  ] });
  assert.deepEqual([s.channel, s.via], ['founder_network', 'Theo Lind']);
  // Only doubt on file: it still counts, it is all there is.
  const only = ds({ stated: [{ id: '1', value: { channel: 'inbound' }, observed_at: '2026-08-06', raw: { quote: 'Or maybe it was a podcast, not sure.' } }] });
  assert.equal(only.channel, 'inbound');
  // Two plain statements: the earliest still wins.
  const two = ds({ stated: [
    { id: '1', value: { channel: 'partner', via: 'Fernpoint' }, observed_at: '2026-03-01', raw: { quote: 'Fernpoint sent us your way.' } },
    { id: '2', value: { channel: 'outbound' }, observed_at: '2026-05-01', raw: { quote: 'You emailed me.' } },
  ] });
  assert.equal(two.channel, 'partner');
});

test('dealSource: an explicit stated origin beats an earlier incidental outbound follow-up remark', async () => {
  const { dealSource: ds } = await import('../dist/services/dealSource.mjs');
  const s = ds({ stated: [
    { id: '1', value: { channel: 'outbound' }, observed_at: '2026-03-01', raw: { quote: 'Following up on my earlier email to book a call.' } },
    { id: '2', value: { channel: 'founder_network', via: 'Theo Lind' }, observed_at: '2026-04-10', raw: { quote: 'They came through my founder network.' } },
  ] });
  assert.deepEqual([s.channel, s.via], ['founder_network', 'Theo Lind']);
  // When only an incidental outbound remark exists, it still counts.
  const onlyOutbound = ds({ stated: [
    { id: '1', value: { channel: 'outbound' }, observed_at: '2026-03-01', raw: { quote: 'Following up on my earlier email.' } },
  ] });
  assert.equal(onlyOutbound.channel, 'outbound');
  // Explicit cold outbound keeps normal earliest-wins priority against later plain statements.
  const cold = ds({ stated: [
    { id: '1', value: { channel: 'outbound' }, observed_at: '2026-03-01', raw: { quote: 'They replied to our cold email sequence.' } },
    { id: '2', value: { channel: 'inbound' }, observed_at: '2026-04-10', raw: { quote: 'Saw our website too.' } },
  ] });
  assert.equal(cold.channel, 'outbound');
});
