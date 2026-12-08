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

  it('prices game dollars dearer as the vault empties, and shows the price after an order', async () => {
    const player = await t.register();
    const shown = (await t.request(`/api/recharge/quote?amount=${RECHARGE.maxOrder}`)).body;
    assert.ok(shown.per100After >= shown.per100Now);
    const quote = await recharge.quote(RECHARGE.maxOrder);
    assert.ok(quote.factorAfter > quote.factorBefore, 'the price rises after buying');
    const started = await buy(player, RECHARGE.maxOrder);
    await pay(player, started.body.id);
    assert.ok((await recharge.quote(RECHARGE.maxOrder)).factorBefore > quote.factorBefore);
  });

  it('cannot move the price more than a tenth in a day', async () => {
    const day = (await t.request('/api/recharge')).body.per100;
    // Draining most of the vault asks for a far higher price
    const drained = (await vault()) - (RECHARGE.vaultFloor + 1000) * 100;
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: -drained } });
    await t.Account.updateOne({ _id: 'maker' }, { $inc: { cents: drained } });
    const after = (await t.request('/api/recharge')).body.per100;
    assert.ok(after <= Math.round(day * 1.1 * 100) / 100 + 0.01, `${after} vs ${day}`);
    assert.ok(after > day, 'the price did rise');
  });

  it('refuses orders that are too small, too large or over the daily limit', async () => {
    const player = await t.register();
    assert.equal((await buy(player, RECHARGE.minOrder - 1)).status, 400);
    assert.equal((await buy(player, RECHARGE.maxOrder + 1)).status, 400);
    assert.equal((await buy(player, 'ten')).status, 400);
    for (let spent = 0; spent + RECHARGE.maxOrder <= RECHARGE.playerDailyCap; spent += RECHARGE.maxOrder) {
      const bought = await buy(player, RECHARGE.maxOrder);
      assert.equal(bought.status, 201);
      await pay(player, bought.body.id);
    }
    assert.equal((await buy(player, RECHARGE.minOrder)).status, 429);
  });

  it('never draws the vault below its reserve', async () => {
    const player = await t.register();
    const spare = (await vault()) - RECHARGE.vaultFloor * 100;
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: -(spare - 100) } });
    await t.Account.updateOne({ _id: 'maker' }, { $inc: { cents: spare - 100 } });
    assert.equal((await buy(player, RECHARGE.minOrder)).status, 503);
    await t.assertBalanced();
  });

  it('asks for the real money back when the vault can no longer fund a paid order', async () => {
    const player = await t.register();
    const started = await buy(player, RECHARGE.minOrder);
    const spare = (await vault()) - RECHARGE.vaultFloor * 100;
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: -(spare - 100) } });
    await t.Account.updateOne({ _id: 'maker' }, { $inc: { cents: spare - 100 } });
    const before = await t.cashOf(player.id);
    assert.equal((await pay(player, started.body.id)).body.status, 'refund_due');
    assert.equal(await t.cashOf(player.id), before);
    assert.equal((await webhook(started.body.paymentId, 'refunded')).body.status, 'refunded');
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
    const started = await buy(player, RECHARGE.maxOrder);
    await pay(player, started.body.id);
    t.valuation.clearCache();
    for (const period of ['all', 'daily', 'weekly']) {
      const entry = (await t.request(`/api/leaderboard/my-rank?period=${period}`, { token: player.token })).body;
      assert.equal(entry.pnl, 0, period);
    }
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
