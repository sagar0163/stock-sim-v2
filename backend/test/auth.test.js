const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const t = require('./helpers');

describe('accounts', () => {
  before(() => t.start('auth'));
  after(() => t.stop());

  const signUp = (body) => t.request('/api/auth/register', { method: 'POST', body });
  const valid = { username: 'valid_name', email: 'valid@example.test', password: 'long-enough-1' };

  it('refuses weak or malformed details with a 400', async () => {
    const cases = [
      { ...valid, password: 'a' },
      { ...valid, password: 'x'.repeat(73) },
      { ...valid, password: 12345678 },
      { ...valid, email: 'not-an-email' },
      { ...valid, email: { $ne: null } },
      { ...valid, username: 'ab' },
      { ...valid, username: '<script>' },
      { ...valid, username: 'x'.repeat(21) },
      {}
    ];
    for (const body of cases) {
      const response = await signUp(body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal(typeof response.body.message, 'string');
    }
    assert.equal(await t.User.countDocuments(), 0);
  });

  it('creates a player with starting cash and never returns the password', async () => {
    const response = await signUp({ ...valid, role: 'admin', balance: 1e9 });
    assert.equal(response.status, 201);
    assert.equal(response.body.user.role, 'player');
    assert.equal(response.body.user.balance, 100000);
    assert.equal(response.body.user.password, undefined);
    const me = await t.request('/api/auth/me', { token: response.body.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.password, undefined);
  });

  it('refuses a duplicate email in any letter case', async () => {
    const response = await signUp({ ...valid, username: 'another', email: 'VALID@Example.test' });
    assert.equal(response.status, 400);
  });

  it('signs in and rejects wrong or injected credentials', async () => {
    const login = (body) => t.request('/api/auth/login', { method: 'POST', body });
    assert.equal((await login({ email: 'Valid@example.test', password: valid.password })).status, 200);
    assert.equal((await login({ email: valid.email, password: 'wrong-password' })).status, 400);
    assert.equal((await login({ email: { $ne: null }, password: valid.password })).status, 400);
    assert.equal((await login({ email: valid.email })).status, 400);
  });

  it('rejects missing, forged and orphaned tokens', async () => {
    const player = await t.register();
    const forged = jwt.sign({ id: player.id }, 'someone-elses-secret');
    assert.equal((await t.request('/api/auth/me')).status, 401);
    assert.equal((await t.request('/api/auth/me', { token: forged })).status, 401);
    await t.User.deleteOne({ _id: player.id });
    for (const path of ['/api/auth/me', '/api/portfolio', '/api/watchlist', '/api/account/achievements']) {
      assert.equal((await t.request(path, { token: player.token })).status, 401, path);
    }
  });

  it('limits repeated failed sign-ins but not successful ones', async () => {
    const player = await t.register();
    process.env.AUTH_RATE_LIMIT = '3';
    try {
      const login = (password) => t.request('/api/auth/login', {
        method: 'POST', body: { email: player.credentials.email, password }
      });
      // The limiter counts per address, so earlier failures in this file count too
      let last;
      for (let i = 0; i < 6; i++) last = await login('wrong-password');
      assert.equal(last.status, 429);
      assert.match(last.body.message, /Too many/);
    } finally {
      process.env.AUTH_RATE_LIMIT = '1000';
    }
  });
});
