// Shares can be split into thousandths, and the accounts still balance to the thousandth
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');

describe('fractional shares', () => {
  before(() => t.start('fractions'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  const holding = async (player) => (await t.User.findById(player.id).lean()).portfolio[0]?.quantity || 0;

  it('buys and sells parts of a share', async () => {
    const player = await t.register();
    const buy = await t.order(player, 'buy', 'AAPL', 0.333);
    assert.equal(buy.status, 200, JSON.stringify(buy.body));
    assert.equal(await holding(player), 0.333);
    assert.equal((await t.order(player, 'buy', 'AAPL', 0.667)).status, 200);
    assert.equal(await holding(player), 1);
    assert.equal((await t.order(player, 'sell', 'AAPL', 0.4)).status, 200);
    assert.equal(await holding(player), 0.6);
    assert.equal((await t.order(player, 'sell', 'AAPL', 0.6)).status, 200);
    assert.equal(await holding(player), 0);
    assert.equal((await t.User.findById(player.id).lean()).portfolio.length, 0);
    await t.assertBalanced();
  });

  it('keeps every balance exact through many small orders', async () => {
    const players = [await t.register(), await t.register()];
    for (let i = 0; i < 30; i++) {
      const player = players[i % 2];
      const quantity = [0.1, 0.2, 0.007, 1.234, 0.5][i % 5];
      await t.order(player, 'buy', i % 3 ? 'AAPL' : 'MSFT', quantity);
    }
    for (const player of players) {
      for (const { symbol, quantity } of (await t.User.findById(player.id).lean()).portfolio) {
        assert.equal((await t.order(player, 'sell', symbol, quantity)).status, 200);
      }
      assert.equal(await holding(player), 0);
    }
    await t.assertBalanced();
  });

  it('refuses an order worth less than a cent, and more shares than held', async () => {
    const player = await t.register();
    await t.setPrice('AAPL', 5);
    await t.order(player, 'buy', 'AAPL', 1.5);
    // A thousandth of a $5 share pays less than a cent
    const tiny = await t.order(player, 'sell', 'AAPL', 0.001);
    assert.equal(tiny.status, 400);
    assert.match(tiny.body.message, /less than one cent/);
    assert.equal((await t.order(player, 'sell', 'AAPL', 1.501)).body.message, 'Insufficient shares');
    await t.assertBalanced();
  });

  it('quotes a part of a share and refuses more than three decimals', async () => {
    const player = await t.register();
    const quote = await t.request('/api/stocks/AAPL/quote?side=buy&quantity=0.25');
    assert.equal(quote.status, 200);
    assert.equal(quote.body.quantity, 0.25);
    assert.equal((await t.request('/api/stocks/AAPL/quote?quantity=0.0001')).status, 400);
    assert.equal((await t.request('/api/stocks/AAPL/quote?quantity=abc')).status, 400);
    const order = await t.request('/api/orders', {
      method: 'POST', token: player.token,
      body: { symbol: 'AAPL', side: 'buy', type: 'limit', quantity: 0.5, price: 1 }
    });
    assert.equal(order.status, 201);
  });
});
