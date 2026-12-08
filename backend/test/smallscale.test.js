// The game as shipped: a $100 start, and a bank vault that funds 1,000 players
process.env.GAME_SCALE = '0.001';
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const { ECONOMY, STARTING_BALANCE, RESET_THRESHOLD } = require('../config/game');

describe('the $100 economy', () => {
  before(() => t.start('smallscale'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('starts players with $100 from a $100,000 vault', async () => {
    assert.equal(STARTING_BALANCE, 100);
    assert.equal(RESET_THRESHOLD, 50);
    const player = await t.register();
    assert.equal(player.user.balance, 100);
    const { body } = await t.request('/api/market/economy');
    assert.equal(body.totalSupply, 110000);
    assert.equal(body.heldByMarketMaker, 10000);
    assert.equal(body.heldByBank, 100000 - 100);
    assert.equal((await t.request('/api/market/status')).body.startingBalance, 100);
    await t.assertBalanced();
  });

  it('lets a player buy and sell a share, with a price move that is small but real', async () => {
    const player = await t.register();
    await t.setPrice('AAPL', 40);
    const buy = await t.order(player, 'buy', 'AAPL', 2);
    assert.equal(buy.status, 200, JSON.stringify(buy.body));
    assert.ok(buy.body.transaction.total > 80 && buy.body.transaction.total < 80.5);
    const stock = (await t.request('/api/stocks/AAPL')).body;
    assert.ok(stock.price > 40 && stock.price < 40.2, `price ${stock.price}`);
    assert.equal((await t.order(player, 'sell', 'AAPL', 2)).status, 200);
    assert.ok((await t.cashOf(player.id)) > 99 && (await t.cashOf(player.id)) < 100);
    await t.assertBalanced();
  });

  it('refuses a position above the scaled limit', async () => {
    const player = await t.register();
    await t.setCash(player.id, 1000);
    await t.setPrice('AAPL', 40);
    const response = await t.order(player, 'buy', 'AAPL', 6);
    assert.equal(response.status, 400);
    assert.match(response.body.message, /at most \$200/);
    assert.equal(ECONOMY.positionLimit, 200);
  });
});
