const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const banks = require('../services/bankService');
const policy = require('../services/policyService');
const lifecycle = require('../services/lifecycleService');
const { COMMERCIAL_BANKS } = require('../config/game');

const vault = async () => (await t.Account.findById('bank').lean()).cents;
const offers = async () => (await t.request('/api/market/banks')).body;

describe('commercial banks', () => {
  before(() => t.start('banks'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('are capitalised from the vault and listed, once', async () => {
    const before = await vault();
    const first = COMMERCIAL_BANKS.filter((b) => !b.reserve);
    assert.equal(await banks.open(), first.length);
    assert.equal(await banks.open(), 0);
    const capital = first.reduce((sum, b) => sum + b.capital * 100, 0);
    assert.equal(before - await vault(), capital);
    await t.assertBalanced();

    const player = await t.register();
    assert.equal((await t.order(player, 'buy', 'KSTB', 2)).status, 200);
    await t.assertBalanced();
  });

  it('compete on rates that follow the policy rate', async () => {
    await banks.open();
    const rate = (list, id, key) => list.find((b) => b.id === id)[key];
    const before = await offers();
    assert.equal(before.length, 5);
    assert.ok(rate(before, 'kestrel', 'depositRate') > rate(before, 'harbour', 'depositRate'));
    assert.ok(rate(before, 'kestrel', 'loanRate') > rate(before, 'harbour', 'loanRate'));
    await policy.step(1);
    const after = await offers();
    for (const bank of after) assert.equal(bank.loanRate, rate(before, bank.id, 'loanRate') + 0.25);
  });

  it('do not fail by chance like other companies', async () => {
    await banks.open();
    await lifecycle.daily(() => 0);
    assert.equal(await t.Stock.countDocuments({ bank: { $exists: true }, status: 'active' }), 5);
  });

  it('are not opened when the vault cannot spare their capital', async () => {
    // Parked with the market maker, so that the accounts still balance
    const all = await vault();
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: -all } });
    await t.Account.updateOne({ _id: 'maker' }, { $inc: { cents: all } });
    assert.equal(await banks.open(), 0);
  });
});

describe('banks competing', () => {
  before(() => t.start('repricing'));
  after(() => t.stop());

  it('lets a bank with less business offer more, once a day and within its range', async () => {
    const banks = require('../services/bankService');
    const Bank = require('../models/Bank');
    await banks.open();
    const player = await t.register();
    await t.request('/api/bank/deposit', { method: 'POST', token: player.token, body: { bank: 'harbour', amount: 1000 } });
    const margins = async (id) => (await Bank.findById(id).lean()).depositMargin;
    const [busy, quiet] = [await margins('harbour'), await margins('meridian')];

    assert.ok(await banks.reprice('2030-01-01') > 0);
    assert.equal(await banks.reprice('2030-01-01'), 0);
    assert.equal(await margins('harbour'), busy + 0.25);
    assert.equal(await margins('meridian'), quiet - 0.25);

    for (let day = 2; day < 12; day++) await banks.reprice(`2030-01-${String(day).padStart(2, '0')}`);
    assert.equal(await margins('harbour'), busy + 1);
    assert.equal(await margins('meridian'), Math.max(0.25, quiet - 1));
  });
});
