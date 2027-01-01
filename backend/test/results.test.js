const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const results = require('../services/resultsService');

const DAY = 24 * 60 * 60 * 1000;
const run = async (now, random) => {
  process.env.RESULTS = 'true';
  try { await results.maybeRun(now, () => random); } finally { process.env.RESULTS = 'false'; }
};
const window = async () => (await t.request('/api/stocks/AAPL')).body;

describe('company results', () => {
  before(() => t.start('results'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('says what is expected and when, and moves nothing before the day', async () => {
    await run(Date.now(), 0.5);
    const first = await window();
    assert.ok(first.results.expectedProfit > 0 && first.results.priceToEarnings > 0);
    assert.deepEqual(first.results.past, []);
    await run(Date.now(), 0.5);
    assert.equal((await window()).price, first.price);
    const { calendar } = (await t.request('/api/market/calendar')).body;
    assert.equal(calendar.length, 6);
  });

  for (const [what, random, direction] of [['better', 0.6, 1], ['worse', 0.4, -1], ['the same as', 0.5, 0]]) {
    it(`moves the price on a surprise: ${what} expected`, async () => {
      const now = Date.now();
      await run(now, 0.5);
      const before = await window();
      await run(now + 100 * DAY, random);
      const after = await window();
      assert.equal(Math.sign(after.price - before.price), direction);
      const [report] = after.results.past;
      assert.equal(Math.sign(Math.round((report.profit - report.expected) * 10000)), direction);
      assert.ok(await t.MarketEvent.exists({ title: /AAPL\) results/ }));
      await t.assertBalanced();
    });
  }
});
