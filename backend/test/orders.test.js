const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const orders = require('../services/orderService');
const simulator = require('../services/marketSimulator');

describe('limit and stop-loss orders', () => {
  before(() => t.start('orders'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  const place = (player, body) => t.request('/api/orders', {
    method: 'POST', token: player.token, body: { symbol: 'AAPL', side: 'buy', type: 'limit', quantity: 10, ...body }
  });
  const list = async (player) => (await t.request('/api/orders', { token: player.token })).body;
  const holding = async (player) => (await t.User.findById(player.id).lean()).portfolio[0]?.quantity || 0;

  it('buys only once the whole cost per share is within the limit', async () => {
    const player = await t.register();
    assert.equal((await place(player, { price: 100 })).status, 201);
    // The shown price is 100, but the spread makes each share cost a little more
    assert.equal(await orders.run(), 0);
    assert.equal((await list(player)).open.length, 1);

    await t.setPrice('AAPL', 99);
    assert.equal(await orders.run(), 1);
    assert.equal(await orders.run(), 0);
    assert.equal(await holding(player), 10);
    const [done] = (await list(player)).closed;
    assert.equal(done.status, 'filled');
    assert.ok(done.filledPrice <= 100);
    await t.assertBalanced();
  });

  it('sells on a stop-loss even below the price asked for', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 10);
    assert.equal((await place(player, { side: 'sell', type: 'stop', price: 95 })).status, 201);
    assert.equal(await orders.run(), 0);

    // News takes the price straight past the stop
    await simulator.createEvent({
      title: 'Chip slump', description: 'Orders fall', type: 'negative', sectors: ['Technology'], impact: -10, durationMs: 60000
    });
    assert.equal(await holding(player), 0);
    const [done] = (await list(player)).closed;
    assert.equal(done.status, 'filled');
    assert.ok(done.filledPrice < 95);
    await t.assertBalanced();
  });

  it('gives up on an order the player cannot pay for', async () => {
    const player = await t.register();
    await place(player, { price: 150, quantity: 100 });
    await t.setCash(player.id, 100);
    await simulator.tick();
    const [done] = (await list(player)).closed;
    assert.equal(done.status, 'failed');
    assert.equal(done.reason, 'Insufficient funds');
  });

  it('can be cancelled by its owner only, and then does nothing', async () => {
    const player = await t.register();
    const other = await t.register();
    const { body } = await place(player, { price: 150 });
    const remove = (who) => t.request(`/api/orders/${body.id}`, { method: 'DELETE', token: who.token });
    assert.equal((await remove(other)).status, 404);
    assert.equal((await remove(player)).status, 200);
    assert.equal(await orders.run(), 0);
    assert.equal(await holding(player), 0);
  });

  it('refuses orders that make no sense', async () => {
    const player = await t.register();
    assert.equal((await t.request('/api/orders')).status, 401);
    for (const bad of [{ price: 0 }, { price: '5' }, { price: 90, quantity: 0 }, { price: 90, type: 'stop' },
      { price: 90, side: 'sell' }]) {
      assert.equal((await place(player, bad)).status, 400, JSON.stringify(bad));
    }
    await t.order(player, 'buy', 'AAPL', 10);
    assert.equal((await place(player, { side: 'sell', type: 'stop', price: 200 })).status, 400);
    assert.equal((await place(player, { symbol: 'ZZZZ', price: 90 })).status, 404);
    for (let i = 0; i < 20; i++) assert.equal((await place(player, { price: 1 })).status, 201);
    assert.equal((await place(player, { price: 1 })).status, 400);
  });
});
