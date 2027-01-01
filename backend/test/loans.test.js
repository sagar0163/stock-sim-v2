const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const banks = require('../services/bankService');
const loans = require('../services/loanService');
const { BANKING, ECONOMY } = require('../config/game');

const HOUR = 60 * 60 * 1000;
const days = (n) => new Date(Date.now() + n * 24 * HOUR).toISOString().slice(0, 10);

const call = (player, path, body) => t.request(`/api/bank/${path}`, { method: 'POST', token: player.token, body });
const user = async (player) => t.User.findById(player.id).lean();
const portfolio = async (player) => (await t.request('/api/portfolio', { token: player.token })).body;
// 100 AAPL at $100 pledged
const borrower = async (amount = 4000, bank = 'meridian') => {
  const player = await t.register();
  await t.order(player, 'buy', 'AAPL', 100);
  const result = await call(player, 'borrow', { bank, symbol: 'AAPL', quantity: 100, amount });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return player;
};

describe('saving and borrowing', () => {
  before(() => t.start('loans'));
  after(() => t.stop());
  beforeEach(async () => {
    await t.resetData();
    await banks.open();
  });

  it('says when a waiting sell order covers the shares to be pledged', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 100);
    const stop = await t.request('/api/orders', {
      method: 'POST', token: player.token, body: { symbol: 'AAPL', side: 'sell', type: 'stop', quantity: 100, price: 50 }
    });
    assert.equal(stop.status, 201, stop.body.message);
    const { status, body } = await call(player, 'borrow', { bank: 'meridian', symbol: 'AAPL', quantity: 100, amount: 4000 });
    assert.equal(status, 400);
    assert.match(body.message, /waiting sell orders/);
  });

  it('keeps borrowed money from moving a price further than a round trip costs', () => {
    assert.ok(BANKING.maxPerCompany * ECONOMY.impactPerDollar < ECONOMY.spread + 2 * ECONOMY.feeRate);
  });

  it('moves savings to the bank and back without changing what the player is worth', async () => {
    const player = await t.register();
    const before = (await portfolio(player)).totalValue;
    assert.equal((await call(player, 'deposit', { bank: 'harbour', amount: 500 })).status, 200);
    const after = await portfolio(player);
    assert.equal(after.savings, 500);
    assert.equal(after.totalValue, before);
    await t.assertBalanced();
    assert.equal((await call(player, 'withdraw', { bank: 'harbour', amount: 600 })).status, 400);
    assert.equal((await call(player, 'withdraw', { bank: 'harbour', amount: 500 })).status, 200);
    assert.deepEqual((await user(player)).savings, []);
    await t.assertBalanced();
  });

  it('pays interest only on money left for a full day, out of the bank', async () => {
    const player = await t.register();
    await call(player, 'deposit', { bank: 'kestrel', amount: 1000 });
    const cash = (await user(player)).cash;
    await loans.accrue(player.id, days(1));
    assert.equal((await user(player)).cash, cash);
    await loans.accrue(player.id, days(2));
    // Kestrel pays 5.5% a year: 15.07 cents a day
    assert.equal((await user(player)).cash - cash, 15);
    await t.assertBalanced();
  });

  it('lends against shares, which then cannot be sold, and charges for the first day', async () => {
    const player = await borrower();
    const { loan, cash } = await user(player);
    assert.equal(loan.quantity, 100);
    assert.ok(loan.cents > 400000 && loan.cents < 400300);
    await t.assertBalanced();

    const sale = await t.order(player, 'sell', 'AAPL', 100);
    assert.equal(sale.status, 400);
    assert.match(sale.body.message, /pledged/);
    const order = await t.request('/api/orders', {
      method: 'POST', token: player.token, body: { symbol: 'AAPL', side: 'sell', type: 'limit', quantity: 100, price: 500 }
    });
    assert.equal(order.status, 400);

    // Owing does not count as a gain or a loss beyond the interest
    assert.ok(Math.abs((await portfolio(player)).totalPnL) < 50);
    assert.equal((await call(player, 'repay', { amount: 100000 })).status, 200);
    assert.equal((await user(player)).loan, undefined);
    assert.equal((await user(player)).cash, cash - loan.cents);
    assert.equal((await t.order(player, 'sell', 'AAPL', 100)).status, 200);
    await t.assertBalanced();
  });

  it('refuses loans that are too large, a second one, or against the bank itself', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 100);
    await t.order(player, 'buy', 'KSTB', 100);
    const ask = (body) => call(player, 'borrow', { bank: 'meridian', symbol: 'AAPL', quantity: 100, amount: 4000, ...body });
    assert.equal((await ask({ amount: 6000 })).status, 400);
    assert.equal((await ask({ quantity: 101 })).status, 400);
    assert.equal((await ask({ bank: 'kestrel', symbol: 'KSTB', quantity: 100 })).status, 400);
    assert.equal((await ask({ amount: -5 })).status, 400);
    const taken = await ask({});
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.equal((await ask({})).status, 400);
    await t.assertBalanced();
  });

  it('warns first, then sells enough shares to make the loan safe', async () => {
    const player = await borrower(4900);
    await t.setPrice('AAPL', 65);
    const now = new Date();
    assert.equal(await loans.checkMargin(player.id, now), 'warned');
    assert.equal(await loans.checkMargin(player.id, new Date(now.getTime() + HOUR / 2)), 'warned');
    assert.equal(await loans.checkMargin(player.id, new Date(now.getTime() + HOUR + 1000)), 'sold');
    const after = await user(player);
    assert.ok(after.portfolio[0].quantity < 100);
    assert.ok(after.loan.cents / (after.loan.quantity * 6500) <= 0.51);
    assert.equal(await loans.checkMargin(player.id), 'safe');
    await t.assertBalanced();
  });

  it('collects an unsecured debt from savings too, and stops new buying until then', async () => {
    const player = await borrower(4000);
    await call(player, 'deposit', { bank: 'harbour', amount: 80000 });
    await t.setCash(player.id, 100);
    // The pledged company is gone
    await t.User.updateOne({ _id: player.id }, { portfolio: [] });
    await t.Stock.updateOne({ symbol: 'AAPL' }, { $inc: { issued: -100 } });
    const buy = await t.order(player, 'buy', 'MSFT', 1);
    assert.equal(buy.status, 400);
    assert.match(buy.body.message, /Repay your loan/);
    assert.equal(await loans.checkMargin(player.id), 'collected');
    const after = await user(player);
    assert.equal(after.loan, undefined);
    assert.ok(after.savings[0].cents < 8000000);
  });

  it('forgives the debt and returns savings when a player starts again', async () => {
    const player = await borrower(4900);
    await call(player, 'deposit', { bank: 'harbour', amount: 10 });
    await t.setCash(player.id, 1);
    await t.setPrice('AAPL', 40);
    const result = await t.request('/api/account/reset', { method: 'POST', token: player.token, body: { confirm: 'RESET' } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const after = await user(player);
    assert.equal(after.loan, undefined);
    assert.deepEqual(after.savings, []);
    await t.assertBalanced();
  });
});
