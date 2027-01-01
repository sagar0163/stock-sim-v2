const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');

describe('web security', () => {
  before(() => t.start('security'));
  after(() => t.stop());

  it('serves the app and its scripts from this server only', async () => {
    const page = await t.request('/');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.body, /<script[^>]+src="https?:/);
    assert.doesNotMatch(page.body, /<script(?![^>]*\bsrc=)[^>]*>/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-powered-by'), null);
    for (const path of ['/app.js', '/styles.css', '/vendor/vue.js']) {
      assert.equal((await t.request(path)).status, 200, path);
    }
    assert.equal((await t.request('/package.json')).status, 404);
  });

  it('sends its files compressed to browsers that ask', async () => {
    for (const path of ['/', '/app.js', '/vendor/vue.js']) {
      const packed = await t.request(path, { headers: { 'Accept-Encoding': 'br' } });
      assert.equal(packed.headers.get('content-encoding'), 'br', path);
      const plain = await t.request(path, { headers: { 'Accept-Encoding': 'identity' } });
      assert.equal(plain.headers.get('content-encoding'), null, path);
      assert.equal(packed.body, plain.body, path);
    }
    const list = await t.request('/api/stocks?limit=600', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(list.headers.get('content-encoding'), 'gzip');
    assert.equal(list.body.stocks.length, list.body.total);
  });

  it('does not invite other websites to call the API', async () => {
    const response = await t.request('/api/stocks', { headers: { Origin: 'https://elsewhere.example' } });
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  });

  it('answers errors as JSON without internal details', async () => {
    const badJson = await t.request('/api/auth/login', { method: 'POST', raw: '{nope' });
    assert.equal(badJson.status, 400);
    assert.equal(typeof badJson.body.message, 'string');
    const huge = await t.request('/api/auth/login', { method: 'POST', body: { email: 'x'.repeat(20000) } });
    assert.equal(huge.status, 413);
    assert.equal((await t.request('/api/stocks/search/%E0%A4%A')).status, 400);
    const missing = await t.request('/api/nothing');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.message, 'Not found');
  });

  it('reports health', async () => {
    const { status, body } = await t.request('/api/health');
    assert.equal(status, 200);
    assert.equal(body.database, 'connected');
  });

  it('limits floods of requests', async () => {
    process.env.API_RATE_LIMIT = '2';
    try {
      let last;
      for (let i = 0; i < 8; i++) last = await t.request('/api/market/status');
      assert.equal(last.status, 429);
    } finally {
      process.env.API_RATE_LIMIT = '100000';
    }
  });
});
