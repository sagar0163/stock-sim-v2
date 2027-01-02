const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const { getChallenges, forWeek } = require('../services/challengeService');
const { weekStartKey } = require('../services/valuationService');

const DAY = 24 * 60 * 60 * 1000;
const find = (result, id) => result.challenges.find((c) => c.id === id);

describe('challenges', () => {
  before(() => t.start('challenges'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('offers three for the week', async () => {
    const { token } = await t.register();
    const { body, status } = await t.request('/api/account/challenges', { token });
    assert.equal(status, 200);
    assert.deepEqual(body.challenges.map((c) => c.id), forWeek(weekStartKey()).map((c) => c.id));
    assert.equal(body.completed, 0);
  });

  it('changes the three each week and comes round after three weeks', () => {
    const ids = [0, 1, 2, 3].map((n) => forWeek(weekStartKey(new Date(Date.now() + n * 7 * DAY))).map((c) => c.id));
    assert.equal(new Set(ids.slice(0, 3).flat()).size, 9);
    assert.deepEqual(ids[3], ids[0]);
  });

  it('counts three sectors only after they were held a day, and only once', async () => {
    const player = await t.register();
    for (const symbol of ['AAPL', 'JPM', 'XOM']) assert.equal((await t.order(player, 'buy', symbol, 0.1)).status, 200);
    // A time in a week that sets these goals, with the buys dated back from it
    let now = new Date();
    while (!forWeek(weekStartKey(now)).some((c) => c.id === 'three-sectors')) now = new Date(now.getTime() + 7 * DAY);
    assert.equal(find(await getChallenges(player.id), 'three-sectors')?.done ?? false, false);

    await t.Transaction.updateMany({}, { timestamp: new Date(now - 2 * DAY) });
    const first = await getChallenges(player.id, now);
    const again = await getChallenges(player.id, now);
    assert.equal(find(first, 'three-sectors').done, true);
    assert.equal(again.completed, first.completed);
    assert.equal(find(first, 'patience').progress, 2);
  });
});
