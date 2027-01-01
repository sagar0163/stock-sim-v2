const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const { STARTING_BALANCE, NEW_PLAYER_TRADES } = require('../config/game');

const supply = async () => -(await t.Account.findById('supply').lean()).cents / 100;

describe('money for new players', () => {
  before(() => t.start('newmoney'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('adds the starting money to the supply once, after a few trades', async () => {
    const start = await supply();
    const player = await t.register();
    for (let i = 1; i < NEW_PLAYER_TRADES; i += 1) await t.order(player, 'buy', 'VZ', 1);
    assert.equal(await supply(), start, 'signing up and barely trading creates nothing');
    assert.equal((await t.order(player, 'buy', 'VZ', 1, 'third-order')).status, 200);
    assert.equal(await supply(), start + STARTING_BALANCE);
    await t.order(player, 'buy', 'VZ', 1, 'third-order');
    await t.order(player, 'buy', 'VZ', 1);
    assert.equal(await supply(), start + STARTING_BALANCE);
    await t.assertBalanced();
  });
});
