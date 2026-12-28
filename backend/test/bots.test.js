// Bots are ordinary traders paid from the vault, and cannot be milked
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const bots = require('../services/botService');
const { BOTS, ECONOMY } = require('../config/game');

// Repeatable random numbers from 0 to 1
const seeded = (seed) => () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};

describe('bots', () => {
  before(() => t.start('bots'));
  after(() => t.stop());
  beforeEach(async () => {
    await t.resetData();
  });

  const trade = async (rounds, seed) => {
    const random = seeded(seed);
    await bots.ensure();
    const all = await t.User.find({ role: 'bot' }).lean();
    let placed = 0;
    for (let i = 0; i < rounds; i++) {
      const bot = await t.User.findById(all[i % all.length]._id).lean();
      if (await bots.act(bot, random)) placed += 1;
    }
    return placed;
  };

  it('are funded from the vault, once, and create no money', async () => {
    const supply = (await t.request('/api/market/economy')).body.totalSupply;
    await bots.ensure();
    await bots.ensure();
    const { body } = await t.request('/api/market/economy');
    assert.equal(body.bots, BOTS.count);
    assert.equal(body.heldByBots, BOTS.count * BOTS.cash);
    assert.equal(body.totalSupply, supply);
    assert.equal(body.players, 0);
    assert.equal(body.heldByPlayers, 0);
    await t.assertBalanced();
  });

  it('trade, move prices and leave the accounts balanced', async () => {
    const placed = await trade(120, 7);
    assert.ok(placed > 60, `${placed} orders`);
    assert.equal(await t.Transaction.countDocuments(), placed);
    await t.assertBalanced();
  });

  it('never move a price by as much as it costs to buy and sell straight back', async () => {
    const roundTrip = ECONOMY.spread + 2 * ECONOMY.feeRate;
    assert.ok(BOTS.count * BOTS.maxHolding * ECONOMY.impactPerDollar < roundTrip);

    await bots.ensure();
    // Even after a company has fallen far below its listing price
    await t.setPrice('AAPL', 30);
    await trade(400, 11);
    const stocks = await t.Stock.find().lean();
    const held = await t.User.aggregate([
      { $match: { role: 'bot' } }, { $unwind: '$portfolio' },
      { $group: { _id: '$portfolio.symbol', shares: { $sum: '$portfolio.quantity' } } }
    ]);
    for (const { _id, shares } of held) {
      const stock = stocks.find((s) => s.symbol === _id);
      const moved = Math.exp(stock.k * shares) - 1;
      assert.ok(stock.k * shares <= BOTS.count * BOTS.maxHolding * ECONOMY.impactPerDollar * 1.01);
      assert.ok(moved < roundTrip, `${_id}: bots moved it ${moved}`);
    }
  });

  it('are kept off the leaderboard and cannot sign in', async () => {
    await bots.ensure();
    const player = await t.register();
    t.valuation.clearCache();
    const { body } = await t.request('/api/leaderboard');
    assert.deepEqual(body.leaderboard.map((e) => e.userId), [player.id]);
    const login = await t.request('/api/auth/login', {
      method: 'POST', body: { email: 'bot.trend1@bots.invalid', password: 'test-password-1' }
    });
    assert.equal(login.status, 400);
  });

  it('can be switched off, and do nothing at real prices', async () => {
    assert.equal(await bots.maybeRun(() => 0), null);
    assert.equal(await t.User.countDocuments({ role: 'bot' }), 0);
    delete process.env.BOTS;
    process.env.FINNHUB_API_KEY = 'test-key';
    try {
      assert.equal(await bots.maybeRun(() => 0), null);
      assert.equal(await t.User.countDocuments({ role: 'bot' }), 0);
      delete process.env.FINNHUB_API_KEY;
      await bots.maybeRun(() => 0);
      assert.equal(await t.User.countDocuments({ role: 'bot' }), BOTS.count);
    } finally {
      delete process.env.FINNHUB_API_KEY;
      process.env.BOTS = 'false';
    }
  });
});
