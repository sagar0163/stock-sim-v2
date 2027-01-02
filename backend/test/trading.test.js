const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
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
  const cash = () => t.cashOf(player.id);

  it('can always clear away a holding worth under a cent', async () => {
    const player = await t.register();
    assert.equal((await t.order(player, 'buy', 'AAPL', 1)).status, 200);
    assert.equal((await t.order(player, 'sell', 'AAPL', 0.999)).status, 200);
    await t.setPrice('AAPL', 1);
    const sold = await t.order(player, 'sell', 'AAPL', 0.001);
    assert.equal(sold.status, 200, JSON.stringify(sold.body));
    await t.assertBalanced();
  });

  it('buys and sells with exact cents and records the profit', async () => {
    const bought = await t.order(player, 'buy', 'pfe', 3);
    assert.equal(bought.status, 200);
    // 3 x $25.55, plus half the spread, rounded up, then a 0.1% fee rounded up
    assert.equal(bought.body.transaction.total, 76.81);
    assert.equal(bought.body.transaction.fee, 0.08);
    assert.equal(bought.body.balance, 99923.19);

    await t.setPrice('PFE', 30.1);
    const sold = await t.order(player, 'sell', 'PFE', 3);
    assert.equal(sold.body.transaction.total, 90.1);
    assert.equal(sold.body.transaction.fee, 0.1);
    assert.equal(sold.body.transaction.realizedPnl, 13.29);
    assert.equal(sold.body.balance, 100013.29);
    assert.deepEqual((await account()).portfolio, []);
    await t.assertBalanced();
  });

  it('averages the cost of repeated purchases', async () => {
    await t.order(player, 'buy', 'AAPL', 10);
    await t.setPrice('AAPL', 130);
    await t.order(player, 'buy', 'AAPL', 5);
    const { body } = await t.request('/api/portfolio', { token: player.token });
    assert.equal(body.portfolio[0].quantity, 15);
    assert.equal(body.portfolio[0].invested, 1653.35);
    assert.equal(body.portfolio[0].avgPrice, 110.2233);
    assert.equal(body.portfolio[0].currentValue, 1946.09);
    assert.equal(body.portfolio[0].pnl, 292.74);
    assert.equal(body.totalValue, 100292.74);
    assert.equal(typeof body.totalValue, 'number');
  });

  it('refuses invalid orders and changes nothing', async () => {
    const bad = [1.2345, 0.0004, 0, -1, '2', null, 1e9, undefined, [1]];
    for (const quantity of bad) {
      assert.equal((await t.order(player, 'buy', 'AAPL', quantity)).status, 400, String(quantity));
    }
    assert.equal((await t.order(player, 'buy', 'NOPE', 1)).status, 404);
    assert.equal((await t.order(player, 'buy', { $ne: '' }, 1)).status, 400);
    assert.equal((await t.order(player, 'buy', 'AAPL', 1001)).body.message, 'Insufficient funds');
    assert.equal((await t.order(player, 'sell', 'AAPL', 1)).body.message, 'Insufficient shares');
    assert.equal(await cash(), 100000);
    assert.equal(await t.Transaction.countDocuments(), 0);
  });

  it('moves the price with each order', async () => {
    const price = async () => (await t.Stock.findOne({ symbol: 'AAPL' }).lean()).price;
    await t.setCash(player.id, 200000);
    // $100,000 of buying moves the price by 0.2%
    await t.order(player, 'buy', 'AAPL', 1000);
    assert.equal(await price(), 100.2);
    await t.order(player, 'sell', 'AAPL', 1000);
    assert.equal(await price(), 100);
    // Out and back again costs the spread and both fees, about 0.4%
    const lost = 200000 - await cash();
    assert.ok(lost > 399 && lost < 401, String(lost));
    await t.assertBalanced();
  });

  it('shows the same total before an order as the order costs', async () => {
    for (const side of ['buy', 'sell']) {
      const quoted = await t.request(`/api/stocks/AAPL/quote?side=${side}&quantity=7`);
      const done = await t.order(player, side, 'AAPL', 7);
      assert.equal(done.body.transaction.total, quoted.body.total, side);
      assert.equal(done.body.transaction.fee, quoted.body.fee, side);
    }
    assert.equal((await t.request('/api/stocks/AAPL/quote?side=gift')).status, 400);
    assert.equal((await t.request('/api/stocks/AAPL/quote?quantity=0')).status, 400);
    assert.equal((await t.request('/api/stocks/ZZZZ/quote')).status, 404);
  });

  it('refuses an order that is worse than the player accepted', async () => {
    assert.equal((await t.order(player, 'buy', 'AAPL', 1, undefined, 100)).status, 409);
    assert.equal(await cash(), 100000);
    assert.equal((await t.order(player, 'buy', 'AAPL', 1, undefined, 101)).status, 200);
    assert.equal((await t.order(player, 'sell', 'AAPL', 1, undefined, 100)).status, 409);
    assert.equal((await t.order(player, 'sell', 'AAPL', 1, undefined, 99)).status, 200);
    for (const worst of ['101', -1, null]) {
      assert.equal((await t.order(player, 'buy', 'AAPL', 1, undefined, worst)).status, 400, String(worst));
    }
  });

  it('limits how much can go into one company', async () => {
    await t.setCash(player.id, 1000000);
    assert.match((await t.order(player, 'buy', 'AAPL', 2000)).body.message, /at most \$200,000/);
    assert.equal((await t.order(player, 'buy', 'AAPL', 1900)).status, 200);
    assert.match((await t.order(player, 'buy', 'AAPL', 100)).body.message, /at most \$200,000/);
    assert.equal((await t.order(player, 'buy', 'MSFT', 100)).status, 200);
  });

  it('refuses to sell shares the market maker does not have', async () => {
    // Move all but 5 of the maker's shares out of existence, keeping the books straight
    const { makerShares } = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
    await t.Stock.updateOne({ symbol: 'AAPL' }, { $inc: { makerShares: 5 - makerShares, issued: 5 - makerShares } });
    await t.setPrice('AAPL', 100);
    assert.equal((await t.order(player, 'buy', 'AAPL', 6)).body.message, 'Not enough shares are for sale');
    assert.equal((await t.order(player, 'buy', 'AAPL', 5)).status, 200);
    await t.assertBalanced();
  });

  it('stops all trading in a stock at its daily limit', async () => {
    await t.order(player, 'buy', 'AAPL', 10);
    await t.setPrice('AAPL', 119.9, { dayOpen: 100 });
    const crossing = await t.order(player, 'buy', 'AAPL', 600);
    assert.equal(crossing.status, 409);
    assert.match(crossing.body.message, /past today's price limit/);

    for (const price of [120, 80]) {
      await t.setPrice('AAPL', price, { dayOpen: 100 });
      for (const side of ['buy', 'sell']) {
        const refused = await t.order(player, side, 'AAPL', 1);
        assert.equal(refused.status, 409, `${side} at ${price}`);
        assert.match(refused.body.message, /until tomorrow/);
      }
    }
    assert.equal((await t.request('/api/stocks/AAPL')).status, 200);
    assert.equal((await t.request('/api/stocks?limit=10')).body.stocks.find((s) => s.symbol === 'AAPL').halted, true);
    // A new day opens trading again
    await t.Stock.updateOne({ symbol: 'AAPL' }, { dayDate: '2000-01-01' });
    assert.equal((await t.order(player, 'sell', 'AAPL', 1)).status, 200);
  });

  it('rolls the account back when the history cannot be saved', async () => {
    await t.order(player, 'buy', 'AAPL', 2);
    const before = {
      user: await account(),
      stock: await t.Stock.findOne({ symbol: 'AAPL' }).lean(),
      entries: await t.LedgerEntry.countDocuments()
    };
    await t.breakHistory(true);
    try {
      assert.notEqual((await t.order(player, 'buy', 'AAPL', 5)).status, 200);
      assert.notEqual((await t.order(player, 'sell', 'AAPL', 1)).status, 200);
    } finally {
      await t.breakHistory(false);
    }
    const user = await account();
    assert.equal(user.cash, before.user.cash);
    assert.equal(user.portfolio[0].quantity, 2);
    assert.deepEqual(await t.Stock.findOne({ symbol: 'AAPL' }).lean(), before.stock);
    assert.equal(await t.LedgerEntry.countDocuments(), before.entries);
    assert.equal(await t.Transaction.countDocuments(), 1);
    await t.assertBalanced();
  });

  it('never overspends or oversells under concurrent orders', async () => {
    const buys = await Promise.all(Array.from({ length: 15 }, () => t.order(player, 'buy', 'AAPL', 100)));
    const bought = buys.filter((r) => r.status === 200).length;
    assert.ok(bought >= 1 && bought <= 10, `${bought} purchases`);
    assert.ok(buys.every((r) => [200, 400, 409].includes(r.status)), buys.map((r) => r.status).join());

    const spent = buys.filter((r) => r.status === 200).reduce((sum, r) => sum + Math.round(r.body.transaction.total * 100), 0);
    let user = await account();
    assert.equal(user.cash, 10000000 - spent);
    assert.equal(user.portfolio[0].quantity, bought * 100);

    const sells = await Promise.all(Array.from({ length: 8 }, () => t.order(player, 'sell', 'AAPL', bought * 100)));
    assert.equal(sells.filter((r) => r.status === 200).length, 1);
    user = await account();
    assert.deepEqual(user.portfolio, []);
    assert.ok(user.cash < 10000000 && user.cash > 9900000);
    assert.equal(await t.Transaction.countDocuments(), bought + 1);
    await t.assertBalanced();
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
    assert.equal(again.body.transaction.total, 200.42);
    assert.equal(await cash(), 99799.58);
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
    assert.deepEqual(
      [body.totalTransactions, body.totalBought, body.totalSold, body.realizedPnl, body.fees],
      [3, 400.84, 99.8, -0.41, 0.52]
    );
  });
});
