const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const dividends = require('../services/dividendService');
const economy = require('../services/economyService');

const YEAR = 365 * 24 * 60 * 60 * 1000;

describe('dividends', () => {
  before(() => t.start('dividends'));
  beforeEach(() => { process.env.DIVIDENDS = 'true'; });
  after(() => { process.env.DIVIDENDS = 'false'; return t.stop(); });

  it('pays holders from the vault once a quarter and drops the price by as much', async () => {
    const player = await t.register();
    const trade = { symbol: 'JPM', quantity: 10 };
    assert.equal((await t.request('/api/portfolio/buy', { method: 'POST', token: player.token, body: trade })).status, 200);
    const now = Date.now();
    assert.equal(await dividends.maybeRun(now), 0);
    const before = await t.Stock.findOne({ symbol: 'JPM' }).lean();
    const cash = (await t.User.findById(player.id).lean()).cash;

    assert.equal(await dividends.maybeRun(now + YEAR / 4), 1);
    assert.equal(await dividends.maybeRun(now + YEAR / 4), 0);

    // JPM is a bank: 4% a year, so 1% a quarter
    const stock = await t.Stock.findOne({ symbol: 'JPM' }).lean();
    const paid = (await t.User.findById(player.id).lean()).cash - cash;
    assert.equal(paid, Math.floor(10 * before.price * 0.01 * 100));
    assert.ok(Math.abs(stock.price - before.price * 0.99) <= 0.01);
    assert.equal(await t.Transaction.countDocuments({ type: 'dividend' }), 1);
    await economy.check();
    assert.ok(!economy.problem, String(economy.problem));
  });

  it('tells the order window the yield and the next date', async () => {
    const { body } = await t.request('/api/stocks/JPM');
    assert.equal(body.dividend.yearlyPercent, 4);
    assert.match(body.dividend.nextDate, /^\d{4}-\d\d-\d\d$/);
    assert.equal(body.dividendPeriod, undefined);
  });
});
