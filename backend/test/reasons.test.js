const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');

describe('reasons for buying', () => {
  before(() => t.start('reasons'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('shares what a sale earned between the reasons the shares were bought for', async () => {
    const { token } = await t.register('why');
    const order = (side, body) => t.request(`/api/portfolio/${side}`, { method: 'POST', token, body: { symbol: 'AAPL', ...body } });
    assert.equal((await order('buy', { quantity: 1, reason: 'news' })).status, 200);
    assert.equal((await order('buy', { quantity: 1 })).status, 200);
    const sale = await order('sell', { quantity: 2 });
    const { reasons } = (await t.request('/api/transactions/reasons', { token })).body;
    assert.deepEqual(reasons.map((r) => [r.reason, r.buys, r.sales]), [['news', 1, 1], ['none', 1, 1]]);
    const total = reasons.reduce((sum, r) => sum + r.pnl, 0);
    assert.ok(Math.abs(total - sale.body.transaction.realizedPnl) <= 0.01);
  });

  it('refuses a reason that is not on the list', async () => {
    const { token } = await t.register('odd');
    const res = await t.request('/api/portfolio/buy', { method: 'POST', token, body: { symbol: 'AAPL', quantity: 1, reason: 'vibes' } });
    assert.equal(res.status, 400);
  });
});
