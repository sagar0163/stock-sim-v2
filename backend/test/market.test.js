const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const simulator = require('../services/marketSimulator');
const { nextPrice } = require('../services/marketSimulator');
const { priceOf } = require('../services/pricing');
const { MARKET, SECTORS, normalizeSector } = require('../config/game');
const defaultStocks = require('../seed-data/default-stocks.json');

// Repeatable normal random numbers (mulberry32 and Box-Muller)
const seededGaussian = (seed) => {
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
};

describe('price movement', () => {
  it('stays within the daily limit however long it runs', () => {
    for (const shock of [10, -10]) {
      let price = 100;
      for (let i = 0; i < 5000; i++) price = nextPrice(price, 100, shock);
      assert.ok(price >= 80 && price <= 120, String(price));
    }
  });

  it('moves in small steps with no pull towards the open', () => {
    assert.ok(Math.abs(nextPrice(100, 100, 1) - 100) <= 0.1);
    assert.equal(nextPrice(110, 100, 0), 110);
    assert.equal(nextPrice(90, 100, 0), 90);
  });

  it('stops at the daily limit instead of bouncing back', () => {
    for (const price of [80, 120, 70, 130]) {
      for (const shock of [10, -10]) assert.equal(nextPrice(price, 100, shock), price);
    }
  });

  it('gives no edge to buying below the open', () => {
    const shock = seededGaussian(2026);
    const days = 400;
    const ticksPerDay = (24 * 60 * 60 * 1000) / MARKET.tickMs;
    for (const dip of [0.015, 0.05, 0.19]) {
      let total = 0;
      for (let day = 0; day < days; day++) {
        let price = 100;
        let bought = null;
        let value = 1;
        for (let tick = 0; tick < ticksPerDay; tick++) {
          price = nextPrice(price, 100, shock());
          if (bought === null && price <= 100 * (1 - dip)) bought = price;
          else if (bought !== null && price >= 100) {
            value *= price / bought;
            bought = null;
          }
        }
        if (bought !== null) value *= price / bought;
        total += value - 1;
      }
      // The old model earned about 14% a day with a 1.5% dip
      assert.ok(Math.abs(total / days) < 0.01, `dip ${dip}: ${total / days}`);
    }
  });

  it('never reaches zero, and shows whole cents', () => {
    assert.equal(nextPrice(0.01, 0.01, -50), 0.01);
    const price = priceOf(nextPrice(123.45, 120, 0.7));
    assert.equal(price, Math.round(price * 100) / 100);
  });

  it('accepts every sector in the bundled stock list', () => {
    for (const stock of defaultStocks) assert.ok(SECTORS.includes(normalizeSector(stock.sector)), stock.sector);
  });
});

describe('market', () => {
  before(() => t.start('market'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  const admin = async () => {
    const player = await t.register();
    await t.User.updateOne({ _id: player.id }, { role: 'admin' });
    return player;
  };
  const publish = (player, body) => t.request('/api/market/events', { method: 'POST', token: player.token, body });
  const event = { title: 'Chip boom', description: 'Orders rise', type: 'positive', sectors: ['Technology'], impact: 10 };
  const price = async (symbol) => (await t.Stock.findOne({ symbol }).lean()).price;

  it('lists stocks with recent prices', async () => {
    const { status, body } = await t.request('/api/stocks?limit=2&sort=price_desc');
    assert.equal(status, 200);
    assert.deepEqual(body.stocks.map((s) => s.symbol), ['MSFT', 'AAPL']);
    assert.deepEqual(body.stocks[0].spark, [200, 200]);
    assert.equal(body.stocks[0].priceHistory, undefined);
    assert.equal(body.totalPages, 3);
    assert.equal((await t.request('/api/stocks/aapl')).body.priceHistory.length, 2);
    assert.equal((await t.request('/api/stocks?sector=Telecom')).body.total, 1);
    assert.equal((await t.request('/api/stocks/movers')).status, 200);
  });

  it('treats search text literally', async () => {
    for (const query of ['((', '.*', '[a-', '\\']) {
      const response = await t.request(`/api/stocks/search/${encodeURIComponent(query)}`);
      assert.equal(response.status, 200, query);
      assert.deepEqual(response.body, [], query);
    }
    const found = await t.request(`/api/stocks/search/${encodeURIComponent('(test)')}`);
    assert.deepEqual(found.body.map((s) => s.symbol), ['MSFT']);
  });

  it('answers bad list requests with a 400', async () => {
    for (const query of ['page=-1', 'page=1.5', 'limit=0', 'limit=601', 'sort=__proto__', 'sector=a&sector=b']) {
      assert.equal((await t.request(`/api/stocks?${query}`)).status, 400, query);
    }
    assert.equal((await t.request('/api/stocks/%24where')).status, 400);
    assert.equal((await t.request('/api/stocks/ZZZZ')).status, 404);
  });

  it('measures change from the day open and keeps a bounded history', async () => {
    for (let i = 0; i < 3; i++) await simulator.tick();
    const stock = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
    assert.equal(stock.dayOpen, 100);
    assert.equal(stock.change, Math.round((stock.price - 100) * 100) / 100);
    assert.equal(stock.priceHistory.length, 5);

    await t.setPrice('AAPL', 150);
    await t.Stock.updateOne({ symbol: 'AAPL' }, {
      priceHistory: Array.from({ length: MARKET.historyPoints }, () => ({ price: 100 })),
      dayDate: '2000-01-01'
    });
    await simulator.tick();
    const next = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
    assert.equal(next.priceHistory.length, MARKET.historyPoints);
    // A new day opens at the last price
    assert.equal(next.dayOpen, 150);
  });

  it('moves companies together, more so within a sector', () => {
    const random = seededGaussian(7);
    let sameSector = 0;
    let otherSector = 0;
    let variance = 0;
    const steps = 20000;
    for (let i = 0; i < steps; i++) {
      const shockFor = simulator.shocks(random);
      const a = shockFor('Technology');
      sameSector += a * shockFor('Technology');
      otherSector += a * shockFor('Energy');
      variance += a * a;
    }
    assert.ok(Math.abs(variance / steps - 1) < 0.05);
    assert.ok(Math.abs(sameSector / steps - 0.5) < 0.05);
    assert.ok(Math.abs(otherSector / steps - 0.3) < 0.05);
  });

  it('keeps a daily history with the market average', async () => {
    const history = require('../services/historyService');
    assert.equal(await history.backfill(simulator.shocks, 10), 10);
    assert.equal(await history.backfill(simulator.shocks, 10), 0);
    await simulator.tick();

    const { status, body } = await t.request('/api/stocks/aapl/daily');
    assert.equal(status, 200);
    assert.equal(body.length, 11);
    assert.deepEqual([...body].sort((a, b) => a.date.localeCompare(b.date)), body);
    for (const day of body) {
      assert.ok(day.low <= Math.min(day.open, day.close) && day.high >= Math.max(day.open, day.close), day.date);
      assert.ok(day.market > 0);
    }
    // The invented days lead up to the price the market had
    assert.equal(body[9].close, 100);

    // The average moves by the mean of the companies' moves: one of six rising 12% is 2%
    const before = body[10].market;
    const now = (await t.Stock.findOne({ symbol: 'AAPL' }).lean()).price;
    await t.setPrice('AAPL', now * 1.12);
    await history.record();
    const after = (await t.request('/api/stocks/AAPL/daily?days=2')).body[1];
    assert.ok(Math.abs(after.market / before - 1.02) < 0.001, String(after.market / before));

    assert.equal((await t.request('/api/stocks/ZZZZ/daily')).status, 404);
    assert.equal((await t.request('/api/stocks/AAPL/daily?days=1')).status, 400);
  });

  it('lets only administrators publish and end events', async () => {
    assert.equal((await t.request('/api/market/events', { method: 'POST', body: event })).status, 401);
    const player = await t.register();
    assert.equal((await publish(player, event)).status, 403);
    assert.equal((await t.request('/api/market/events/000000000000000000000000', { method: 'DELETE', token: player.token })).status, 403);
    assert.equal(await price('AAPL'), 100);
  });

  it('moves only the named sectors and lets events end', async () => {
    const boss = await admin();
    const created = await publish(boss, event);
    assert.equal(created.status, 201);
    assert.equal(await price('AAPL'), 110);
    assert.equal(await price('JPM'), 50);
    assert.equal((await t.request('/api/market/events')).body.length, 1);

    await t.MarketEvent.updateOne({}, { endTime: new Date(Date.now() - 1000) });
    assert.equal((await t.request('/api/market/events')).body.length, 0);
    await simulator.expireEvents();
    assert.equal((await t.MarketEvent.findOne()).active, false);
    assert.equal((await t.request('/api/market/news')).body.length, 1);

    const second = await publish(boss, { ...event, impact: 0 });
    const ended = await t.request(`/api/market/events/${second.body._id}`, { method: 'DELETE', token: boss.token });
    assert.equal(ended.status, 200);
    assert.equal((await t.request('/api/market/events')).body.length, 0);
  });

  it('keeps news within the daily limit', async () => {
    const boss = await admin();
    await publish(boss, { ...event, impact: 20 });
    assert.equal(await price('AAPL'), 120);
    // Trading has stopped for the day, so later news leaves the price alone
    await publish(boss, { ...event, impact: -10 });
    assert.equal(await price('AAPL'), 120);
    await simulator.tick();
    assert.equal(await price('AAPL'), 120);
  });

  it('moves prices before the news can be read', async () => {
    const original = t.Stock.bulkWrite;
    let readable;
    t.Stock.bulkWrite = async (...args) => {
      readable = await t.MarketEvent.countDocuments();
      return original.apply(t.Stock, args);
    };
    try {
      await simulator.createEvent({ ...event, durationMs: 60000 });
    } finally {
      t.Stock.bulkWrite = original;
    }
    assert.equal(readable, 0);
    assert.equal(await t.MarketEvent.countDocuments(), 1);
  });

  it('validates events', async () => {
    const boss = await admin();
    const bad = [{ impact: 21 }, { impact: '5' }, { sectors: 'Technology' }, { sectors: ['Magic'] },
      { duration: 10 }, { title: '' }, { type: 'great' }];
    for (const change of bad) {
      assert.equal((await publish(boss, { ...event, ...change })).status, 400, JSON.stringify(change));
    }
    assert.equal((await t.request('/api/market/events/abc', { method: 'DELETE', token: boss.token })).status, 400);
    assert.equal(await t.MarketEvent.countDocuments(), 0);
  });

  it('creates news by itself', async () => {
    const created = await simulator.createRandomEvent();
    assert.equal(created.source, 'auto');
    assert.equal(created.sectors.length, 1);
    // Small enough that a day of headlines does not keep prices at the daily limit
    assert.ok(Math.abs(created.impact) <= 1, String(created.impact));
  });
});
