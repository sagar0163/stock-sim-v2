const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');

// In its own file, so that the limiter has counted nothing yet
describe('sign-up limit', () => {
  before(() => t.start('signup_limit'));
  after(() => t.stop());

  it('counts sign-ups that succeed, as each one is given money', async () => {
    process.env.REGISTER_RATE_LIMIT = '2';
    const signUp = async (n) => (await t.request('/api/auth/register', {
      method: 'POST',
      body: { username: `flood${n}`, email: `flood${n}@example.test`, password: 'long-enough-1' }
    })).status;
    assert.deepEqual([await signUp(1), await signUp(2), await signUp(3)], [201, 201, 429]);
    assert.equal(await t.User.countDocuments(), 2);
  });

  it('limits sign-ins that succeed as well, as each one costs a password check', async () => {
    process.env.LOGIN_RATE_LIMIT = '2';
    const signIn = async () => (await t.request('/api/auth/login', {
      method: 'POST', body: { email: 'flood1@example.test', password: 'long-enough-1' }
    })).status;
    assert.deepEqual([await signIn(), await signIn(), await signIn()], [200, 200, 429]);
  });
});
