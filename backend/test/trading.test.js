const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const t = require('./helpers');

describe('trading', () => {
  let player;
  before(() => t.start('trading'));
  after(() => t.stop());
  beforeEach(async () => {
    await t.resetData();
    player = await t.register();
  });

  const account = () => t.User.findById(player.id).lean();

  it('buys and sells with exact cents and records the profit', async () => {
    const bought = await t.order(player, 'buy', 'pfe', 3);
    assert.equal(bought.status, 200);
    assert.equal(bought.body.transaction.total, 76.65);
    assert.equal(bought.body.balance, 99923.35);

    await t.setPrice('PFE', 30.1);
    const sold = await t.order(player, 'sell', 'PFE', 3);
    assert.equal(sold.body.transaction.total, 90.3);
    assert.equal(sold.body.transaction.realizedPnl, 13.65);
    assert.equal(sold.body.balance, 100013.65);
    assert.deepEqual((await account()).portfolio, []);
  });

  it('averages the cost of repeated purchases', async () => {
    await t.order(player, 'buy', 'AAPL', 10);
    await t.setPrice('AAPL', 130);
    await t.order(player, 'buy', 'AAPL', 5);
    const { body } = await t.request('/api/portfolio', { token: player.token });
    assert.equal(body.portfolio[0].quantity, 15);
    assert.equal(body.portfolio[0].avgPrice, 110);
    assert.equal(body.portfolio[0].pnl, 300);
    assert.equal(body.totalValue, 100300);
    assert.equal(typeof body.totalValue, 'number');
  });

  it('refuses invalid orders and changes nothing', async () => {
    const bad = [1.5, 0, -1, '2', null, 1e9, undefined, [1]];
    for (const quantity of bad) {
      assert.equal((await t.order(player, 'buy', 'AAPL', quantity)).status, 400, String(quantity));
    }
    assert.equal((await t.order(player, 'buy', 'NOPE', 1)).status, 404);
    assert.equal((await t.order(player, 'buy', { $ne: '' }, 1)).status, 400);
    assert.equal((await t.order(player, 'buy', 'AAPL', 1001)).body.message, 'Insufficient funds');
    assert.equal((await t.order(player, 'sell', 'AAPL', 1)).body.message, 'Insufficient shares');
    assert.equal((await account()).balance, 100000);
    assert.equal(await t.Transaction.countDocuments(), 0);
  });

  it('rolls the account back when the history cannot be saved', async () => {
    await t.order(player, 'buy', 'AAPL', 2);
    const db = mongoose.connection.db;
    await db.command({ collMod: 'transactions', validator: { neverMatches: true }, validationAction: 'error' });
    try {
      assert.notEqual((await t.order(player, 'buy', 'AAPL', 5)).status, 200);
      assert.notEqual((await t.order(player, 'sell', 'AAPL', 1)).status, 200);
    } finally {
      await db.command({ collMod: 'transactions', validator: {} });
    }
    const user = await account();
    assert.equal(user.balance, 99800);
    assert.equal(user.portfolio[0].quantity, 2);
    assert.equal(await t.Transaction.countDocuments(), 1);
  });

  it('never overspends or oversells under concurrent orders', async () => {
    const buys = await Promise.all(Array.from({ length: 15 }, () => t.order(player, 'buy', 'AAPL', 100)));
    const bought = buys.filter((r) => r.status === 200).length;
    assert.ok(bought >= 1 && bought <= 10, `${bought} purchases`);
    assert.ok(buys.every((r) => [200, 400, 409].includes(r.status)), buys.map((r) => r.status).join());

    let user = await account();
    assert.equal(user.balance, 100000 - bought * 10000);
    assert.equal(user.portfolio[0].quantity, bought * 100);

    const sells = await Promise.all(Array.from({ length: 8 }, () => t.order(player, 'sell', 'AAPL', bought * 100)));
    assert.equal(sells.filter((r) => r.status === 200).length, 1);
    user = await account();
    assert.equal(user.balance, 100000);
    assert.equal(await t.Transaction.countDocuments(), bought + 1);
  });

  it('keeps watchlist changes and trades from colliding', async () => {
    const symbols = ['AAPL', 'MSFT', 'JPM', 'XOM', 'PFE', 'VZ'];
    const results = await Promise.all([
      ...symbols.map((s) => t.request(`/api/watchlist/${s}`, { method: 'POST', token: player.token })),
      ...symbols.map((s) => t.order(player, 'buy', s, 1))
    ]);
    assert.ok(results.every((r) => r.status < 500), results.map((r) => r.status).join());
    assert.equal(results.slice(0, 6).filter((r) => r.status === 200).length, 6);
    const user = await account();
    assert.equal(user.watchlist.length, 6);
    assert.equal(user.portfolio.length, await t.Transaction.countDocuments());
  });

  it('performs a repeated request only once', async () => {
    const id = 'request-0001';
    const results = await Promise.all(Array.from({ length: 6 }, () => t.order(player, 'buy', 'AAPL', 2, id)));
    assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join());
    await t.setPrice('AAPL', 500);
    const again = await t.order(player, 'buy', 'AAPL', 2, id);
    assert.equal(again.body.transaction.price, 100);
    assert.equal((await account()).balance, 99800);
    assert.equal(await t.Transaction.countDocuments(), 1);

    assert.equal((await t.order(player, 'buy', 'AAPL', 3, id)).status, 409);
    assert.equal((await t.order(player, 'buy', 'AAPL', 1, 'short')).status, 400);

    // The same id from another player is a different request
    const other = await t.register();
    assert.equal((await t.order(other, 'buy', 'AAPL', 1, id)).status, 200);
  });

  it('filters and pages through history', async () => {
    await t.order(player, 'buy', 'AAPL', 2);
    await t.order(player, 'buy', 'JPM', 4);
    await t.order(player, 'sell', 'AAPL', 1);
    const get = (query) => t.request(`/api/transactions${query}`, { token: player.token });

    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await get('?type=sell')).body.total, 1);
    assert.equal((await get('?symbol=jpm')).body.total, 1);
    assert.equal((await get(`?from=${today}&to=${today}`)).body.total, 3);
    assert.equal((await get('?to=2000-01-01')).body.total, 0);
    const page = (await get('?limit=2&page=2')).body;
    assert.equal(page.transactions.length, 1);
    assert.equal(page.totalPages, 2);
    assert.equal(page.transactions[0].requestId, undefined);

    for (const query of ['?page=-1', '?page=0', '?limit=100000', '?type=gift', '?from=nonsense', '?symbol=a&symbol=b']) {
      assert.equal((await get(query)).status, 400, query);
    }
    const { body } = await t.request('/api/transactions/summary', { token: player.token });
    assert.deepEqual([body.totalTransactions, body.totalBought, body.totalSold, body.realizedPnl], [3, 400, 100, 0]);
  });
});
