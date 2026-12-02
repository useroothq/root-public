// An AI step's answer that is only data is never filed as a page (GET-1474).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDataAnswer } from '../dist/services/automationRun.mjs';

test('a JSON list or object, fenced or not, is data; a report is not', () => {
  assert.equal(isDataAnswer('[]'), '[]');
  assert.equal(isDataAnswer('```json\n[{"name":"Acme"}]\n```'), '[{"name":"Acme"}]');
  assert.equal(isDataAnswer('{"rows": []}'), '{"rows": []}');
  assert.equal(isDataAnswer('# Quiet deals\n\nNone this week.'), false);
  assert.equal(isDataAnswer('[not json'), false);
  assert.equal(isDataAnswer(''), false);
});
