const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const banks = require('../services/bankService');
const stories = require('../services/storyService');
const simulator = require('../services/marketSimulator');
const Bank = require('../models/Bank');
const { BANKING, STORIES } = require('../config/game');

const later = (beats) => new Date(Date.now() + beats * STORIES.beatMs + 1000);
const publish = (news) => simulator.publishStory(news);
const call = (player, path, body) => t.request(`/api/bank/${path}`, { method: 'POST', token: player.token, body });
const user = async (player) => t.User.findById(player.id).lean();
const open = async () => (await t.request('/api/market/banks')).body.map((b) => b.id);

describe('bank failures', () => {
  before(() => t.start('failures'));
  after(() => t.stop());
  beforeEach(async () => {
    await t.resetData();
    await banks.open();
  });

  it('protects savings up to the limit, moves loans, and wipes out the shares', async () => {
    const small = await t.register();
    const large = await t.register();
    await call(small, 'deposit', { bank: 'kestrel', amount: 100 });
    await call(large, 'deposit', { bank: 'kestrel', amount: BANKING.protected + 1000 });
    await t.order(small, 'buy', 'AAPL', 100);
    assert.equal((await call(small, 'borrow', { bank: 'kestrel', symbol: 'AAPL', quantity: 100, amount: 4000 })).status, 200);
    await t.order(large, 'buy', 'KSTB', 10);
    const cash = { small: (await user(small)).cash, large: (await user(large)).cash };
    // Leave the bank with 1,200, so that half of it cannot cover what is above the limit
    const spare = (await t.Account.findById('lender:kestrel').lean()).cents - 120000;
    await t.Account.updateOne({ _id: 'lender:kestrel' }, { $inc: { cents: -spare } });
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: spare } });

    await banks.fail('kestrel');
    await banks.fail('kestrel');

    assert.equal((await user(small)).cash - cash.small, 10000);
    const paid = ((await user(large)).cash - cash.large) / 100;
    assert.equal(paid, BANKING.protected + 600);
    assert.notEqual((await user(small)).loan.bank, 'kestrel');
    assert.equal((await user(large)).portfolio.length, 0);
    assert.equal(await t.Stock.countDocuments({ symbol: 'KSTB' }), 0);
    assert.ok(!(await open()).includes('kestrel'));
    assert.equal((await call(small, 'deposit', { bank: 'kestrel', amount: 5 })).status, 404);
    await t.assertBalanced();
  });

  it('licenses a new bank only when fewer than four are left, and never reopens a failed one', async () => {
    assert.equal(await banks.open(), 0);
    await banks.fail('kestrel');
    assert.equal(await banks.open(), 0);
    await banks.fail('harbour');
    assert.equal(await banks.open(), 1);
    const ids = await open();
    assert.equal(ids.length, 4);
    assert.ok(ids.includes('saffron') && !ids.includes('kestrel'));
    await t.assertBalanced();
  });

  it('gives warnings through a story, and the ending fails the bank', async () => {
    // The first bank by id, and the first ending, which is failure
    const story = await stories.createForBank(() => 0);
    assert.equal(story.outcome, 'confirmed');
    const bank = await Bank.findById(story.bank).lean();
    const price = async () => (await t.Stock.findOne({ symbol: bank.symbol }).lean())?.price;
    const before = await price();

    await stories.advance(publish);
    assert.ok(await price() < before);
    assert.ok((await open()).includes(bank._id));
    for (let beat = 1; beat < 4; beat++) await stories.advance(publish, later(beat));

    assert.ok((await Bank.findById(bank._id).lean()).failedAt);
    assert.equal(await price(), undefined);
    const titles = (await t.MarketEvent.find().lean()).map((n) => n.title).join(' | ');
    assert.match(titles, new RegExp(`${bank.name} has failed`));
    assert.ok(!titles.includes('{bank}'));
    await t.assertBalanced();
  });

  it('keeps the reserve behind savings when a bank only loses money', async () => {
    const player = await t.register();
    await call(player, 'deposit', { bank: 'harbour', amount: 1000 });
    const cash = async () => (await t.Account.findById('lender:harbour').lean()).cents;
    const before = await cash();
    await banks.lose('harbour');
    assert.equal(await cash(), before - Math.floor(before * 0.3));
    await t.assertBalanced();
  });
});

describe('the central bank as lender', () => {
  before(() => t.start('lender'));
  after(() => t.stop());
  beforeEach(async () => {
    await t.resetData();
    await banks.open();
  });

  const owed = async () => (await Bank.findById('harbour').lean()).owed;

  it('lends a short bank what its savers ask for, and is repaid with interest', async () => {
    const player = await t.register();
    await call(player, 'deposit', { bank: 'harbour', amount: 1000 });
    // The bank has lent nearly everything away
    const { cents } = await t.Account.findById('lender:harbour').lean();
    await t.Account.updateOne({ _id: 'lender:harbour' }, { $inc: { cents: -(cents - 40000) } });
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: cents - 40000 } });

    assert.equal((await call(player, 'withdraw', { bank: 'harbour', amount: 1000 })).status, 200);
    assert.equal(await owed(), 60000);
    await t.assertBalanced();

    await t.Account.updateOne({ _id: 'lender:harbour' }, { $inc: { cents: 100000 } });
    await t.Account.updateOne({ _id: 'bank' }, { $inc: { cents: -100000 } });
    await banks.settle(new Date(Date.now() + STORIES.beatMs).toISOString().slice(0, 10));
    assert.equal(await owed(), 0);
    // 60,000 cents at 7% for a day is 12 cents of interest
    assert.equal((await t.Account.findById('lender:harbour').lean()).cents, 100000 - 60012);
    await t.assertBalanced();
  });
});
