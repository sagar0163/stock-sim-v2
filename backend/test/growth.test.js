// The money supply grows by a public rule, and only through the bank
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const growth = require('../services/growthService');
const { ECONOMY } = require('../config/game');

describe('money supply growth', () => {
  before(() => t.start('growth'));
  after(() => t.stop());
  beforeEach(async () => {
    await t.resetData();
    await require('../models/GrowthState').deleteMany({});
  });

  const account = async (id) => (await t.Account.findById(id).lean()).cents;
  const admin = async () => {
    const player = await t.register();
    await t.User.updateOne({ _id: player.id }, { role: 'admin' });
    return player;
  };

  it('issues a share of the supply into the vault once a day, from the second day', async () => {
    assert.equal(await growth.issueDaily(), 0, 'the first day only starts the count');
    assert.equal(await growth.issueDaily(), null, 'and a day is only issued once');

    await require('../models/GrowthState').updateOne({ _id: 'state' }, { lastIssuedDay: '2000-01-01' });
    const supply = -(await account('supply'));
    const vault = await account('bank');
    const issued = await growth.issueDaily();
    assert.equal(issued, Math.floor((supply * 6.5) / 100 / 365));
    assert.ok(issued > 0);
    assert.equal(-(await account('supply')), supply + issued);
    assert.equal(await account('bank'), vault + issued);
    assert.equal(await t.LedgerEntry.countDocuments({ kind: 'supply' }), 2);
    assert.equal(await growth.issueDaily(), null);
    await t.assertBalanced();

    const economy = (await t.request('/api/market/economy')).body;
    assert.equal(economy.totalSupply, (supply + issued) / 100);
    assert.equal(economy.growthPercent, 6.5);
  });

  it('shows the rate, its source and the size of a day', async () => {
    const { status, body } = await t.request('/api/market/growth');
    assert.equal(status, 200);
    assert.equal(body.ratePercent, 6.5);
    assert.equal(body.dailyIssue, Math.floor((ECONOMY.supply * 100 * 6.5) / 100 / 365) / 100);
    assert.deepEqual(body.limits, { min: 0, max: 10, maxStep: 0.5 });
  });

  it('lets only an administrator set the rate, within the limits and one small step at a time', async () => {
    const player = await t.register();
    const boss = await admin();
    const put = (who, body) => t.request('/api/market/growth', { method: 'PUT', token: who?.token, body });
    assert.equal((await put(undefined, { ratePercent: 6.8, source: 'x' })).status, 401);
    assert.equal((await put(player, { ratePercent: 6.8, source: 'x' })).status, 403);

    assert.equal((await put(boss, { ratePercent: 6.8, source: 'MoSPI release, Q1' })).status, 200);
    assert.equal((await t.request('/api/market/growth')).body.source, 'MoSPI release, Q1');
    for (const bad of [{ ratePercent: 7.4, source: 'x' }, { ratePercent: 11, source: 'x' }, { ratePercent: -1, source: 'x' },
      { ratePercent: '7', source: 'x' }, { ratePercent: 7 }, { ratePercent: 7, source: '' }]) {
      assert.equal((await put(boss, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await t.request('/api/market/growth')).body.ratePercent, 6.8);
    assert.equal((await put(boss, { ratePercent: 7.3, source: 'next release' })).status, 200);
  });

  it('issues at the new rate', async () => {
    await growth.setRate(6, 'test');
    await growth.issueDaily();
    await require('../models/GrowthState').updateOne({ _id: 'state' }, { lastIssuedDay: '2000-01-01' });
    const supply = -(await account('supply'));
    assert.equal(await growth.issueDaily(), Math.floor((supply * 6) / 100 / 365));
    await t.assertBalanced();
  });
});
