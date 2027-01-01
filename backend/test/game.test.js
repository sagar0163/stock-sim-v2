const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const { weekStartKey, dayKey } = require('../services/valuationService');

describe('game features', () => {
  before(() => t.start('game'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  const board = async (period) => (await t.request(`/api/leaderboard?period=${period}`)).body.leaderboard;

  it('starts weeks on Monday', () => {
    assert.equal(weekStartKey(new Date('2026-11-29T23:00:00Z')), '2026-11-23');
    assert.equal(weekStartKey(new Date('2026-11-30T00:00:00Z')), '2026-11-30');
  });

  it('ranks by total value, and by gain for a period', async () => {
    const rich = await t.register();
    const rising = await t.register();
    await t.setCash(rich.id, 200000);
    await t.setCash(rising.id, 110000);
    await t.Snapshot.deleteMany({});
    await t.Snapshot.create([
      { userId: rich.id, date: dayKey(), value: 200000 },
      { userId: rising.id, date: dayKey(), value: 100000 }
    ]);
    t.valuation.clearCache();

    assert.equal((await board('all'))[0].userId, rich.id);
    for (const period of ['daily', 'weekly']) {
      const top = (await board(period))[0];
      assert.equal(top.userId, rising.id, period);
      assert.equal(top.pnlPercent, 10);
    }
    assert.equal((await board('all'))[0].email, undefined);

    const mine = await t.request('/api/leaderboard/my-rank?period=daily', { token: rich.token });
    assert.equal(mine.body.rank, 2);
    assert.equal((await t.request('/api/leaderboard?period=yearly')).status, 400);
  });

  it('reports the change since the start of the day', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 10);
    await t.setPrice('AAPL', 120);
    const { body } = await t.request('/api/portfolio', { token: player.token });
    // Bought for $1,002.03; selling now would pay $1,197.58
    assert.equal(body.dailyPnL, 195.55);
    assert.equal(body.dailyPnLPercent, 0.2);
  });

  it('compares a player with holding every company', async () => {
    const player = await t.register();
    const compare = async () => (await t.request('/api/portfolio', { token: player.token })).body.comparison;
    const first = await compare();
    assert.equal(first.yourPercent, 0);
    // Nothing has moved, so the market is down only by the costs of buying and selling
    assert.equal(first.marketPercent, -0.4);

    // One of six companies rises by 60%, so the average rises by 10%
    await t.setPrice('AAPL', 160);
    const later = await compare();
    assert.equal(later.marketPercent, 9.56);
    assert.equal(later.yourPercent, 0);
    assert.equal(later.since, first.since);
  });

  it('dates trade awards from the trade, and rounds average prices', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 0.3);
    const traded = (await t.request('/api/transactions', { token: player.token })).body.transactions[0].timestamp;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { achievements } = (await t.request('/api/account/achievements', { token: player.token })).body;
    assert.equal(achievements.find((a) => a.id === 'first-trade').earnedAt, traded);

    const [{ avgPrice }] = (await t.request('/api/portfolio', { token: player.token })).body.portfolio;
    assert.equal(avgPrice, Math.round(avgPrice * 10000) / 10000);
    const me = await t.request('/api/auth/me', { token: player.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.portfolio[0].avgPrice, avgPrice);
  });

  it('awards achievements once', async () => {
    const player = await t.register();
    const get = async () => (await t.request('/api/account/achievements', { token: player.token })).body.achievements;
    assert.ok((await get()).every((a) => !a.earnedAt));

    for (const symbol of ['AAPL', 'MSFT', 'JPM', 'XOM', 'PFE']) await t.order(player, 'buy', symbol, 1);
    await Promise.all([get(), get(), get()]);
    const earned = (await get()).filter((a) => a.earnedAt).map((a) => a.id);
    assert.deepEqual(earned, ['first-trade', 'diversified', 'explorer']);
    assert.equal((await t.User.findById(player.id)).achievements.length, 3);

    await t.setPrice('AAPL', 200);
    await t.order(player, 'sell', 'AAPL', 1);
    assert.ok((await get()).find((a) => a.id === 'winner').earnedAt);
  });

  it('allows a fresh start only after heavy losses', async () => {
    const player = await t.register();
    const reset = (body = { confirm: 'RESET' }) =>
      t.request('/api/account/reset', { method: 'POST', token: player.token, body });

    await t.order(player, 'buy', 'AAPL', 900);
    assert.equal((await reset()).status, 403);
    await t.setPrice('AAPL', 10);
    assert.equal((await t.request('/api/portfolio', { token: player.token })).body.canReset, true);
    assert.equal((await reset({})).status, 400);

    const results = await Promise.all([reset(), reset(), reset()]);
    assert.equal(results.filter((r) => r.status === 200).length, 1, results.map((r) => r.status).join());

    const user = await t.User.findById(player.id).lean();
    assert.equal(user.cash, 10000000);
    assert.equal(user.resets, 1);
    assert.deepEqual(user.portfolio, []);
    assert.equal(await t.Transaction.countDocuments(), 0);
    assert.equal((await board('all'))[0].resets, 1);
    await t.assertBalanced();

    // Only once a week
    await t.setCash(player.id, 100);
    const again = await reset();
    assert.equal(again.status, 403);
    assert.match(again.body.message, /once a week/);
    const waiting = (await t.request('/api/portfolio', { token: player.token })).body;
    assert.equal(waiting.canReset, false);
    assert.ok(new Date(waiting.nextResetAt) > new Date());
    await t.User.updateOne({ _id: player.id }, { lastResetAt: new Date(Date.now() - 8 * 86400000) });
    assert.equal((await reset()).status, 200);
    await t.assertBalanced();
  });

  it('does not reset while a held stock is stopped for the day', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 900);
    await t.setPrice('AAPL', 10, { dayOpen: 12.5 });
    const refused = await t.request('/api/account/reset', { method: 'POST', token: player.token, body: { confirm: 'RESET' } });
    assert.equal(refused.status, 409);
    const user = await t.User.findById(player.id).lean();
    assert.equal(user.portfolio[0].quantity, 900);
    assert.equal(user.resets, 0);
    await t.assertBalanced();
  });

  it('manages the watchlist', async () => {
    const player = await t.register();
    const call = (method, symbol = '') => t.request(`/api/watchlist/${symbol}`, { method, token: player.token });
    assert.deepEqual((await call('POST', 'aapl')).body.watchlist, ['AAPL']);
    assert.equal((await call('POST', 'AAPL')).status, 400);
    assert.equal((await call('POST', 'NOPE')).status, 404);
    assert.equal((await call('GET')).body.watchlist[0].price, 100);
    assert.deepEqual((await call('DELETE', 'AAPL')).body.watchlist, []);
    assert.equal((await call('DELETE', 'AAPL')).status, 400);
  });
});
