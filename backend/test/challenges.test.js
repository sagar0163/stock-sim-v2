const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const { getChallenges } = require('../services/challengeService');

const DAY = 24 * 60 * 60 * 1000;
const find = (result, id) => result.challenges.find((c) => c.id === id);

describe('challenges', () => {
  before(() => t.start('challenges'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('offers one for the day and two for the week', async () => {
    const { token } = await t.register();
    const { body, status } = await t.request('/api/account/challenges', { token });
    assert.equal(status, 200);
    assert.deepEqual(body.challenges.map((c) => c.every), ['day', 'week', 'week']);
    assert.equal(body.completed, 0);
  });

  it('counts three sectors only after they were held a day, and only once', async () => {
    const player = await t.register();
    for (const symbol of ['AAPL', 'JPM', 'XOM']) assert.equal((await t.order(player, 'buy', symbol, 0.1)).status, 200);
    assert.equal(find(await getChallenges(player.id), 'three-sectors').done, false);

    await t.Transaction.updateMany({}, { timestamp: new Date(Date.now() - 2 * DAY) });
    const first = await getChallenges(player.id);
    const again = await getChallenges(player.id);
    assert.equal(find(first, 'three-sectors').done, true);
    assert.equal(again.completed, first.completed);
    assert.equal(find(first, 'patience').progress, 2);
  });
});
