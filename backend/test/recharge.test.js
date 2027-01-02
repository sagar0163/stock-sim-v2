// The recharge shop: real money buys game dollars out of the bank's vault, and nothing is created
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const provider = require('../services/paymentProvider');
const recharge = require('../services/rechargeService');
const { RECHARGE } = require('../config/game');

process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret';

describe('recharge shop', () => {
  before(() => t.start('recharge'));
  after(() => t.stop());
  beforeEach(async () => {
    delete process.env.PAYMENT_PROVIDER;
    process.env.NODE_ENV = 'test';
    await t.resetData();
  });

  const vault = async () => (await t.Account.findById('bank').lean()).cents;
  const supply = async () => (await t.request('/api/market/economy')).body.totalSupply;
  const buy = (player, amount) => t.request('/api/recharge', { method: 'POST', token: player.token, body: { amount } });
  const pay = (player, id) => t.request(`/api/recharge/${id}/test-pay`, { method: 'POST', token: player.token });
  const webhook = (paymentId, status, secret = 'test-webhook-secret') => {
    const raw = JSON.stringify({ paymentId, status });
    return t.request('/api/recharge/webhook', { method: 'POST', raw, headers: { 'X-Signature': provider.sign(raw, secret) } });
  };

  it('credits game dollars from the vault only once the payment is confirmed', async () => {
    const player = await t.register();
    const total = await supply();
    const before = { vault: await vault(), cash: await t.cashOf(player.id) };

    const started = await buy(player, RECHARGE.minOrder);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.status, 'pending');
    assert.equal(await t.cashOf(player.id), before.cash, 'nothing is credited before payment');

    const paid = await pay(player, started.body.id);
    assert.equal(paid.body.status, 'paid');
    assert.equal(await t.cashOf(player.id), before.cash + RECHARGE.minOrder);
    assert.equal(await vault(), before.vault - RECHARGE.minOrder * 100);
    assert.equal(await supply(), total, 'no money was created');
    assert.equal(await t.LedgerEntry.countDocuments({ kind: 'recharge' }), 1);
    await t.assertBalanced();

    // Hearing about the same payment again changes nothing
    await webhook(started.body.paymentId, 'succeeded');
    assert.equal(await t.cashOf(player.id), before.cash + RECHARGE.minOrder);
  });

  it('sets the price by what is left in the vault, and shows the price after an order', async () => {
    const player = await t.register();
    const quote = await recharge.quote(RECHARGE.minOrder);
    assert.ok(quote.per100After > quote.per100Now, 'the price rises after buying');
    const shown = (await t.request(`/api/recharge/quote?amount=${RECHARGE.minOrder}`)).body;
    assert.equal(shown.per100Now, quote.per100Now);
    const before = (await t.request('/api/recharge')).body.per100;
    const started = await buy(player, RECHARGE.minOrder);
    await pay(player, started.body.id);
    assert.ok((await t.request('/api/recharge')).body.per100 >= before);
    assert.ok((await recharge.quote(RECHARGE.minOrder)).per100Now > quote.per100Now);
  });

  it('has no cap on an order or a day, and splitting an order saves nothing', async () => {
    const whole = await recharge.quote(1000000);
    const half = await recharge.quote(500000);
    assert.equal(whole.gameDollars, 1000000);
    // Two halves, the second priced after the first, cost the same as the whole (to rounding)
    const second = Math.ceil(RECHARGE.baseRate * 100 * RECHARGE.referenceVault
      * Math.log(((await t.Account.findById('bank').lean()).cents - 50000000) / ((await t.Account.findById('bank').lean()).cents - 100000000)));
    assert.ok(Math.abs(half.realCents + second - whole.realCents) <= 2);
    const player = await t.register();
    for (let i = 0; i < 5; i++) {
      const bought = await buy(player, 100000);
      assert.equal(bought.status, 201);
      await pay(player, bought.body.id);
    }
  });

  it('never runs the vault dry: the price climbs without limit as it empties', async () => {
    const cents = await vault();
    const nearly = await recharge.quote((cents - 100) / 100);
    const most = await recharge.quote(cents / 100 / 2);
    assert.ok(nearly.realCents > most.realCents * 5);
    const player = await t.register();
    assert.equal((await buy(player, cents / 100)).status, 400);
    assert.equal((await buy(player, RECHARGE.minOrder - 1)).status, 400);
    assert.equal((await buy(player, 'ten')).status, 400);
  });

  it('asks for the real money back when the vault can no longer fund a paid order', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    const spare = (await vault()) - 100;
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: -spare } });
    await t.Account.updateOne({ _id: 'maker' }, { $inc: { cents: spare } });
    const before = await t.cashOf(player.id);
    assert.equal((await pay(player, started.body.id)).body.status, 'refund_due');
    assert.equal(await t.cashOf(player.id), before);
    assert.equal((await webhook(started.body.paymentId, 'refunded')).body.status, 'refunded');
    await t.assertBalanced();
  });

  it('credits a payment that failed and then went through', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    const before = await t.cashOf(player.id);
    await webhook(started.body.paymentId, 'failed');
    assert.equal((await webhook(started.body.paymentId, 'succeeded')).body.status, 'paid');
    assert.equal(await t.cashOf(player.id), before + RECHARGE.minOrder);
    await t.assertBalanced();
  });

  it('credits nothing for a payment already refunded', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    const before = await t.cashOf(player.id);
    assert.equal((await webhook(started.body.paymentId, 'refunded')).body.status, 'refunded');
    assert.equal((await webhook(started.body.paymentId, 'succeeded')).body.status, 'refunded');
    assert.equal(await t.cashOf(player.id), before);
  });

  it('does not sell at an old price to someone who pays late after it has risen', async () => {
    const player = await t.register();
    const old = await buy(player, RECHARGE.minOrder);
    const other = await t.register();
    await pay(other, (await buy(other, RECHARGE.referenceVault / 2)).body.id);
    await buy(player, RECHARGE.minOrder); // expires the first
    assert.equal((await webhook(old.body.paymentId, 'succeeded')).body.status, 'refund_due');
    await t.assertBalanced();
  });

  it('takes a refund from savings when the cash has been put there', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    await pay(player, started.body.id);
    await require('../services/bankService').open();
    const [bank] = (await t.request('/api/bank')).body.banks;
    const cash = await t.cashOf(player.id);
    const saved = await t.request('/api/bank/deposit', { method: 'POST', token: player.token, body: { bank: bank.id, amount: cash } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    await webhook(started.body.paymentId, 'refunded');
    const refunded = await t.Recharge.findById(started.body.id).lean();
    assert.equal(refunded.shortfallCents, 0);
    assert.equal(await t.cashOf(player.id), 0);
    await t.assertBalanced();
  });

  it('only accepts confirmations signed by the provider', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    const raw = JSON.stringify({ paymentId: started.body.paymentId, status: 'succeeded' });
    const unsigned = await t.request('/api/recharge/webhook', { method: 'POST', raw });
    assert.equal(unsigned.status, 401);
    assert.equal((await webhook(started.body.paymentId, 'succeeded', 'wrong-secret')).status, 401);
    assert.equal((await t.Recharge.findById(started.body.id).lean()).status, 'pending');
    assert.equal((await webhook(started.body.paymentId, 'succeeded')).body.status, 'paid');
    assert.equal((await webhook('test_unknown', 'succeeded')).status, 404);
  });

  it('takes back what a refund can from the player, and reports what was already spent', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    await pay(player, started.body.id);
    const total = await supply();
    // The player spends most of it before the refund
    await t.setCash(player.id, 10);
    assert.equal((await webhook(started.body.paymentId, 'refunded')).body.status, 'refunded');
    const refunded = await t.Recharge.findById(started.body.id).lean();
    assert.equal(refunded.clawedCents, 1000);
    assert.equal(refunded.shortfallCents, RECHARGE.minOrder * 100 - 1000);
    assert.equal(await t.cashOf(player.id), 0);
    assert.equal(await supply(), total);
    await t.assertBalanced();
  });

  it('does not count bought money as a gain on the leaderboard', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder * 4);
    await pay(player, started.body.id);
    t.valuation.clearCache();
    for (const period of ['all', 'daily', 'weekly']) {
      const entry = (await t.request(`/api/leaderboard/my-rank?period=${period}`, { token: player.token })).body;
      assert.equal(entry.pnl, 0, period);
    }
  });

  it('does not count bought money as a gain on the portfolio, the comparison or the awards', async () => {
    const player = await t.register();
    const get = async (path) => (await t.request(path, { token: player.token })).body;
    await get('/api/portfolio');
    const started = await buy(player, RECHARGE.minOrder);
    await pay(player, started.body.id);
    const portfolio = await get('/api/portfolio');
    assert.equal(portfolio.totalPnL, 0);
    assert.equal(portfolio.initialBalance, portfolio.totalValue, 'the screen measures gains from this');
    assert.equal(portfolio.dailyPnL, 0);
    assert.equal(portfolio.comparison.yourPercent, 0);
    const { achievements } = await get('/api/account/achievements');
    assert.equal(achievements.find((a) => a.id === 'in-profit').earnedAt, null);
  });

  it('only sells when a provider is connected, and cannot be paid for from the page in production', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    process.env.NODE_ENV = 'production';
    assert.equal((await pay(player, started.body.id)).status, 404);
    assert.equal((await t.Recharge.findById(started.body.id).lean()).status, 'pending');
    process.env.NODE_ENV = 'test';
    process.env.PAYMENT_PROVIDER = 'stripe';
    assert.equal((await buy(player, RECHARGE.minOrder)).status, 501);
  });
});
