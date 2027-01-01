const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const shorts = require('../services/shortService');
const dividends = require('../services/dividendService');
const lifecycle = require('../services/lifecycleService');
const { SHORT, BANKING, ECONOMY } = require('../config/game');

const call = (player, path, body) => t.request(`/api/short/${path}`, { method: 'POST', token: player.token, body });
const open = (player, symbol, quantity, extra) => call(player, 'open', { symbol, quantity, acceptRisk: true, ...extra });
const mine = async (player) => (await t.request('/api/short', { token: player.token })).body;
const worth = async (player) => (await t.request('/api/portfolio', { token: player.token })).body.totalValue;
const userOf = (player) => t.User.findById(player.id).lean();
// A player with enough trades behind them
const trader = async () => {
  const player = await t.register();
  for (let i = 0; i < SHORT.unlockTrades; i += 1) {
    assert.equal((await t.order(player, i % 2 ? 'sell' : 'buy', 'VZ', 1)).status, 200);
  }
  assert.equal((await t.order(player, 'sell', 'VZ', 1)).status, 200);
  return player;
};

describe('short selling', () => {
  before(() => t.start('short'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('keeps the shares that can be borrowed too few to move a price further than a round trip costs', () => {
    assert.ok(BANKING.maxPerCompany * ECONOMY.impactPerDollar < ECONOMY.spread + 2 * ECONOMY.feeRate);
  });

  it('is locked until the player has traded, and needs the risk accepted', async () => {
    const player = await t.register();
    assert.equal((await open(player, 'AAPL', 1)).status, 403);
    assert.equal((await mine(player)).unlocked, false);
    assert.equal((await call(player, 'open', { symbol: 'AAPL', quantity: 1 })).status, 400);
  });

  it('gains when the price falls', async () => {
    const player = await trader();
    const before = await worth(player);
    assert.equal((await open(player, 'AAPL', 10)).status, 200);
    await t.assertBalanced();
    assert.ok(before - await worth(player) < 10, 'opening costs only the spread and fees');
    await t.setPrice('AAPL', 90);
    assert.ok(await worth(player) > before + 90);
    const result = await call(player, 'cover', { symbol: 'AAPL' });
    assert.equal(result.status, 200);
    assert.ok(result.body.transaction.realizedPnl > 90);
    assert.deepEqual((await userOf(player)).shorts, []);
    await t.assertBalanced();
  });

  it('does not let one company be both held and short', async () => {
    const player = await trader();
    await t.order(player, 'buy', 'MSFT', 1);
    assert.equal((await open(player, 'MSFT', 1)).status, 400);
    assert.equal((await open(player, 'AAPL', 1)).status, 200);
    assert.equal((await t.order(player, 'buy', 'AAPL', 1)).status, 400);
  });

  it('asks for margin in cash, and repeats of a request do nothing new', async () => {
    const player = await trader();
    await t.setCash(player.id, 100);
    assert.equal((await open(player, 'AAPL', 10)).status, 400);
    await t.setCash(player.id, 1000);
    assert.equal((await open(player, 'AAPL', 10, { requestId: 'short-0001' })).status, 200);
    assert.equal((await open(player, 'AAPL', 10, { requestId: 'short-0001' })).status, 200);
    assert.equal((await userOf(player)).shorts[0].quantity, 10);
  });

  it('buys the shares back when the price has risen too far, even past the cash', async () => {
    const player = await trader();
    await t.setCash(player.id, 501);
    assert.equal((await open(player, 'AAPL', 10)).status, 200);
    await t.setPrice('AAPL', 115);
    await shorts.maybeRun();
    assert.equal((await userOf(player)).shorts.length, 1);
    await t.setPrice('AAPL', 200);
    await shorts.maybeRun();
    const user = await userOf(player);
    assert.deepEqual(user.shorts, []);
    assert.equal(user.cash, 0);
    await t.assertBalanced();
  });

  it('charges for borrowing and for dividends', async () => {
    const player = await trader();
    await open(player, 'AAPL', 10);
    const held = async () => (await userOf(player)).shorts[0].held;
    const start = await held();
    await shorts.accrue(player.id, new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10));
    const charged = await held();
    assert.ok(charged < start);
    process.env.DIVIDENDS = 'true';
    try {
      await dividends.maybeRun(Date.now());
      await dividends.maybeRun(Date.now() + 120 * 86400000);
    } finally {
      process.env.DIVIDENDS = 'false';
    }
    assert.ok(await held() < charged);
    await t.assertBalanced();
  });

  it('returns everything locked when the company fails', async () => {
    const player = await trader();
    await open(player, 'AAPL', 10);
    const { held } = (await userOf(player)).shorts[0];
    const { cash } = await userOf(player);
    await t.Stock.updateOne({ symbol: 'AAPL' }, { status: 'distressed', distressDays: 2 });
    assert.equal((await open(player, 'AAPL', 1)).status, 400);
    await lifecycle.daily(() => 0);
    const user = await userOf(player);
    assert.deepEqual(user.shorts, []);
    assert.equal(user.cash, cash + held);
    await t.assertBalanced();
  });
});
