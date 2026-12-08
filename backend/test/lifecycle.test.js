// Companies list, come under a cloud, and fail without upsetting the accounts
const { describe, it, before, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const lifecycle = require('../services/lifecycleService');
const { MARKET } = require('../config/game');

const original = { ...MARKET.lifecycle };

describe('company lifecycle', () => {
  before(() => t.start('lifecycle'));
  after(() => t.stop());
  beforeEach(() => t.resetData());
  afterEach(() => Object.assign(MARKET.lifecycle, original));

  const set = (values) => Object.assign(MARKET.lifecycle, { distressChance: 0, listChance: 0, ...values });
  const half = () => 0.5;
  const holding = async (player, symbol) =>
    (await t.User.findById(player.id).lean()).portfolio.find((p) => p.symbol === symbol)?.quantity || 0;

  it('lists a new company that players can trade', async () => {
    set({ listChance: 1 });
    const before = await t.Stock.countDocuments();
    const report = await lifecycle.daily(half);
    assert.equal(report.listed.length, 1);
    assert.equal(await t.Stock.countDocuments(), before + 1);
    const [symbol] = report.listed;
    const stock = await t.Stock.findOne({ symbol }).lean();
    assert.ok(stock.ref > 0 && stock.k > 0 && stock.makerShares > 0);
    assert.equal(stock.issued, stock.makerShares);
    assert.ok(await t.MarketEvent.exists({ title: new RegExp(`\\(${symbol}\\) lists`) }));
    const player = await t.register();
    assert.equal((await t.order(player, 'buy', symbol, 0.5)).status, 200);
    await t.assertBalanced();
  });

  it('does not list more than the limit, or a company twice', async () => {
    set({ listChance: 1, maxCompanies: await t.Stock.countDocuments() });
    assert.deepEqual((await lifecycle.daily(half)).listed, []);
    set({ listChance: 1, maxCompanies: 1000 });
    const first = (await lifecycle.daily(half)).listed;
    const second = (await lifecycle.daily(half)).listed;
    assert.equal(first.length + second.length, 2);
    assert.notEqual(first[0], second[0]);
  });

  it('writes off the shares of a company that fails, and settles every account', async () => {
    const player = await t.register();
    const other = await t.register();
    set({ distressChance: 1, minCompanies: (await t.Stock.countDocuments()) - 1 });
    const { distressed } = await lifecycle.daily(half);
    assert.equal(distressed.length, 1);
    const [symbol] = distressed;
    const cloud = await t.Stock.findOne({ symbol }).lean();
    assert.equal(cloud.status, 'distressed');

    await t.order(player, 'buy', symbol, 1.5);
    await t.request(`/api/watchlist/${symbol}`, { method: 'POST', token: player.token });
    await t.request('/api/orders', {
      method: 'POST', token: other.token, body: { symbol, side: 'buy', type: 'limit', quantity: 1, price: 1 }
    });
    const price = (await t.Stock.findOne({ symbol }).lean()).price;

    set({ failChance: 1 });
    for (let day = 0; day < 3; day++) await lifecycle.daily(half);

    assert.equal(await t.Stock.exists({ symbol }), null);
    assert.equal(await holding(player, symbol), 0);
    const record = await t.Delisting.findOne({ symbol }).lean();
    assert.equal(record.holders, 1);
    assert.equal(record.sharesWrittenOff, 1.5);
    assert.ok(record.lastPrice < price);
    const [loss] = await t.Transaction.find({ userId: player.id, type: 'writeoff' }).lean();
    assert.equal(loss.quantity, 1.5);
    assert.ok(loss.realizedPnl < 0);
    assert.deepEqual((await t.User.findById(player.id).lean()).watchlist, []);
    assert.equal((await t.Order.findOne({ symbol }).lean()).status, 'failed');
    assert.ok(await t.MarketEvent.exists({ title: new RegExp(`\\(${symbol}\\) has failed`) }));
    await t.assertBalanced();
    assert.equal((await t.request('/api/portfolio', { token: player.token })).status, 200);
    assert.equal((await t.request('/api/transactions/summary', { token: player.token })).status, 200);
  });

  it('lets a company recover without a bounce', async () => {
    set({ distressChance: 1, minCompanies: (await t.Stock.countDocuments()) - 1 });
    const [symbol] = (await lifecycle.daily(half)).distressed;
    set({ failChance: 0 });
    await lifecycle.daily(half);
    await lifecycle.daily(half);
    const before = await t.Stock.findOne({ symbol }).lean();
    const report = await lifecycle.daily(half);
    assert.deepEqual(report.recovered, [symbol]);
    const after = await t.Stock.findOne({ symbol }).lean();
    assert.equal(after.status, 'active');
    assert.equal(after.price, before.price);
    await t.assertBalanced();
  });

  it('runs once a day, and the first day only starts the count', async () => {
    delete process.env.LIFECYCLE;
    try {
      set({});
      assert.equal(await lifecycle.maybeRun(), null);
      assert.equal(await lifecycle.maybeRun(), null);
      await t.LifecycleState.updateOne({ _id: 'state' }, { day: '2000-01-01' });
      assert.ok(await lifecycle.maybeRun());
      assert.equal(await lifecycle.maybeRun(), null);
    } finally {
      process.env.LIFECYCLE = 'false';
    }
  });
});
