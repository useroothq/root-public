// GET-1561: a LinkedIn lead's title and company from their headline, when the lookup finds nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headlineJob } from '../dist/services/dataSteps.mjs';

test('title and company read from the part of a headline that says "<title> at|@ <company>"', () => {
  assert.deepEqual(headlineJob('Head of Sales @ Harborline | Your analytics agent: Ask, Fix, Automate'), { title: 'Head of Sales', company: 'Harborline' });
  assert.deepEqual(headlineJob('CEO @Fernpoint | More pipeline, less outreach'), { title: 'CEO', company: 'Fernpoint' });
  assert.deepEqual(headlineJob('Founder & Chief Strategist at Lumen Labz'), { title: 'Founder & Chief Strategist', company: 'Lumen Labz' });
  assert.deepEqual(headlineJob('Bringing humanity to AI | CEO@Fernpoint.example | Founder@Lumen.example'), { title: 'CEO', company: 'Fernpoint.example' }, 'the first part that says it');
  assert.deepEqual(headlineJob('🟢 HubSpot that just works | HubSpot ops for B2B | Founder & Revenue Architect at Fernpoint Latam | Platinum Partner'), { title: 'Founder & Revenue Architect', company: 'Fernpoint Latam' });
});

test('a headline that names no job gives nothing, and words like "great at" are not a company', () => {
  assert.equal(headlineJob('Revenue Operations & Workflow Automation | HubSpot certified'), null);
  assert.equal(headlineJob('I help coaches get seen, trusted and booked at events and on podcasts every single week of the year'), null, 'too long to be a title');
  assert.deepEqual(headlineJob('Built a Global Tech Company Starting at Age 24 | 12+ Years | CEO at Harborline'), { title: 'CEO', company: 'Harborline' }, 'a title names a job');
  assert.equal(headlineJob('Built a Global Tech Company Starting at Age 24'), null);
  assert.deepEqual(headlineJob('Built a company at 24 | 12+ Years | 𝐂𝐄𝐎 𝐚𝐭 𝐅𝐞𝐫𝐧𝐩𝐨𝐢𝐧𝐭'), { title: 'CEO', company: 'Fernpoint' }, 'decorative letters read as plain ones');
  assert.equal(headlineJob(''), null);
  assert.equal(headlineJob(null), null);
});
