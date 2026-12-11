// Dates (12/2026): day/month alone in the current year, with the year from the next one on.
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');

test('mesmo ano: 6/12; ano seguinte: 6/12/26', () => {
  assert.strictEqual(loadApp('2026-12-11T10:00:00').ev('fmtDM(new Date(2026, 11, 6))'), '6/12');
  assert.strictEqual(loadApp('2027-01-05T10:00:00').ev('fmtDM(new Date(2026, 11, 6))'), '6/12/26');
  assert.strictEqual(loadApp('2027-01-05T10:00:00').ev('fmtDM(new Date(2027, 0, 3))'), '3/01');
});
