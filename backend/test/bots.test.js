// Bots are ordinary traders paid from the vault, and cannot be milked
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const bots = require('../services/botService');
const orders = require('../services/orderService');
const { DailyBar } = t;
const pricing = require('../services/pricing');
const { executeTrade } = require('../services/tradeService');
const { BOTS, ECONOMY } = require('../config/game');
const { roundShares } = require('../utils/shares');

const DAY_MS = 24 * 60 * 60 * 1000;

// Repeatable random numbers from 0 to 1
const seeded = (seed) => () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};

describe('bots', () => {
  before(() => t.start('bots'));
  after(() => t.stop());
  // There are only a few companies here, so a test of a full bot lets it hold fewer
  const usual = Object.fromEntries(Object.entries(bots.STYLES).map(([name, style]) => [name, style.companies]));
  beforeEach(async () => {
    await t.resetData();
    for (const [name, companies] of Object.entries(usual)) bots.STYLES[name].companies = companies;
  });

  const trade = async (rounds, seed) => {
    const random = seeded(seed);
    await bots.ensure();
    const all = await t.User.find({ role: 'bot' }).lean();
    for (let i = 0; i < rounds; i++) {
      await bots.act(await t.User.findById(all[i % all.length]._id).lean(), random);
      if (i % 20 === 19) await orders.run();
    }
  };
  const bot = (username) => t.User.findOne({ username }).lean();
  const look = async (username, times, random = seeded(5)) => {
    const placed = [];
    for (let i = 0; i < times; i++) placed.push(await bots.act(await bot(username), random));
    return placed.filter(Boolean);
  };
  // Gives a bot shares of every company, as the bots of earlier versions had
  const spread = async (username) => {
    const { _id } = await bot(username);
    for (const { symbol, price } of await t.Stock.find().lean()) {
      await executeTrade(_id, { symbol, side: 'buy', quantity: roundShares(BOTS.minTrade / price) });
    }
  };
  // Everything a bot could like about one company, and nothing else to buy
  const praise = async (symbol) => {
    await t.Stock.updateMany({ symbol: { $ne: symbol } }, { status: 'distressed' });
    await t.Stock.updateOne({ symbol }, {
      results: { period: 0, expected: 2, margin: 0.1, past: [{ date: '2027-01-01', sales: 20, profit: 2.2, expected: 2, movePercent: 2 }] }
    });
    const { price } = await t.Stock.findOne({ symbol }).lean();
    await DailyBar.deleteMany({});
    await DailyBar.create({ symbol, date: pricing.dayKey(new Date(Date.now() - 4 * DAY_MS)), open: price * 0.9 });
    await t.MarketEvent.create({
      title: `News (${symbol})`, description: 'Good news', impact: 3, sectors: ['Technology'], startTime: new Date(Date.now() - 7 * 60 * 60 * 1000)
    });
  };

  it('are funded from the vault, once, and create no money', async () => {
    const supply = (await t.request('/api/market/economy')).body.totalSupply;
    await bots.ensure();
    await bots.ensure();
    const { body } = await t.request('/api/market/economy');
    assert.equal(body.bots, BOTS.count);
    assert.equal(body.heldByBots, BOTS.count * BOTS.cash);
    assert.equal(body.totalSupply, supply);
    assert.equal(body.players, 0);
    assert.equal(body.heldByPlayers, 0);
    await t.assertBalanced();
  });

  it('trade, move prices and leave the accounts balanced', async () => {
    await trade(120, 7);
    const made = await t.Transaction.find().lean();
    assert.ok(made.length > 30, `${made.length} trades`);
    // No order is so small that rounding its fee up matters
    for (const { type, total } of made) assert.ok(type === 'sell' || total > BOTS.minTrade * 0.98, `a purchase of ${total}`);
    await t.assertBalanced();
  });

  it('never move a price by as much as it costs to buy and sell straight back', async () => {
    const roundTrip = ECONOMY.spread + 2 * ECONOMY.feeRate;
    assert.ok(BOTS.count * BOTS.maxHolding * ECONOMY.impactPerDollar < roundTrip);

    await bots.ensure();
    // Even after a company has fallen far below its listing price
    await t.setPrice('AAPL', 30);
    await trade(400, 11);
    // Shares on order count too: here every waiting order is carried out
    for (const o of await t.Order.find({ side: 'buy', status: 'open' }).lean()) await t.setPrice(o.symbol, o.price * 0.98);
    await orders.run();
    const stocks = await t.Stock.find().lean();
    const held = new Map();
    for (const { portfolio } of await t.User.find({ role: 'bot' }).lean()) {
      for (const { symbol, quantity } of portfolio) held.set(symbol, (held.get(symbol) || 0) + quantity);
    }
    for (const [_id, shares] of held) {
      const stock = stocks.find((s) => s.symbol === _id);
      const moved = Math.exp(stock.k * shares) - 1;
      assert.ok(stock.k * shares <= BOTS.count * BOTS.maxHolding * ECONOMY.impactPerDollar * 1.01);
      assert.ok(moved < roundTrip, `${_id}: bots moved it ${moved}`);
    }
  });

  it('cannot be got ahead of for a profit, even knowing that all of them will buy', async () => {
    await bots.ensure();
    await praise('AAPL');
    const player = await t.register();
    const quantity = 500;
    const trading = (side) => executeTrade(player.id, { symbol: 'AAPL', side, quantity });
    const before = await t.cashOf(player.id);
    const { k } = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
    const held = async () => (await t.User.find({ role: 'bot' }).lean()).flatMap((b) => b.portfolio).reduce((sum, p) => sum + p.quantity, 0);

    await trading('buy');
    for (const seed of [3, 5, 8, 13, 21]) {
      await trade(BOTS.count * 2, seed);
      // Waiting orders are brought in at the market price, which is the worst case
      for (const o of await t.Order.find({ side: 'buy', status: 'open' }).lean()) {
        await orders.cancel(o.userId, o._id);
        await executeTrade(o.userId, { symbol: o.symbol, side: 'buy', quantity: o.quantity });
      }
    }
    const most = (BOTS.count * BOTS.maxHolding * ECONOMY.impactPerDollar) / k;
    assert.ok(await held() > most * 0.6, `bots bought ${await held()} of at most ${most}`);
    await trading('sell');
    assert.ok(await t.cashOf(player.id) < before);
    await t.assertBalanced();
  });

  it('holders trade rarely: they fill up, then sit still', async () => {
    await bots.ensure();
    const random = seeded(17);
    await look('bot.holder1', 30, random);
    const { _id, portfolio, cash } = await bot('bot.holder1');
    assert.ok(portfolio.length >= 4);
    assert.ok(cash / 100 >= BOTS.cash * BOTS.keepCash * 0.95);
    // Neither rises nor falls make a holder move
    await t.setPrice('AAPL', 130);
    await t.setPrice('JPM', 35);
    const before = await t.Transaction.countDocuments({ userId: _id });
    await look('bot.holder1', 60, random);
    assert.ok(await t.Transaction.countDocuments({ userId: _id }) - before <= 2);
    assert.equal(await t.Transaction.countDocuments({ userId: _id, type: 'sell' }), 0);
  });

  it('take a gain, and one with all its companies swaps out the weakest', async () => {
    await bots.ensure();
    await praise('AAPL');
    const { _id } = await bot('bot.news1');
    await executeTrade(_id, { symbol: 'AAPL', side: 'buy', quantity: 60 });
    const { price } = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
    await t.setPrice('AAPL', price * 1.2);
    assert.deepEqual((await look('bot.news1', 1)).map((o) => [o.symbol, o.side]), [['AAPL', 'sell']]);

    await t.resetData();
    await bots.ensure();
    bots.STYLES.news.companies = 5;
    const full = (await bot('bot.news1'))._id;
    const symbols = (await t.Stock.find().lean()).slice(0, bots.STYLES.news.companies);
    for (const { symbol, price: at } of symbols) {
      await executeTrade(full, { symbol, side: 'buy', quantity: roundShares(BOTS.minTrade / at) });
    }
    const weakest = symbols[2];
    await t.setPrice(weakest.symbol, weakest.price * 0.9);
    // The lowest number every time, so the chance of a swap comes up
    const [placed] = await look('bot.news1', 1, () => 0);
    assert.deepEqual([placed.symbol, placed.side], [weakest.symbol, 'sell']);
    await t.assertBalanced();
  });

  it('bots with too many companies sell one at a time', async () => {
    await bots.ensure();
    bots.STYLES.trend.companies = 5;
    await spread('bot.trend1');
    const many = (await bot('bot.trend1')).portfolio.length;
    assert.ok(many > bots.STYLES.trend.companies);
    const [placed] = await look('bot.trend1', 1);
    assert.equal(placed.side, 'sell');
    assert.equal((await bot('bot.trend1')).portfolio.length, many - 1);
  });

  it('trend followers keep a stop-loss under what they hold', async () => {
    await bots.ensure();
    await praise('AAPL');
    await look('bot.trend1', 1);
    const { _id, portfolio } = await bot('bot.trend1');
    const [stop] = await t.Order.find({ userId: _id, status: 'open' }).lean();
    assert.equal(stop.type, 'stop');
    assert.equal(stop.quantity, portfolio[0].quantity);
    await t.setPrice('AAPL', stop.price - 1);
    await orders.run();
    assert.equal((await bot('bot.trend1')).portfolio.length, 0);
    await t.assertBalanced();
  });

  it('move a stop up behind a rising price, and do not buy straight back', async () => {
    await bots.ensure();
    await praise('AAPL');
    await look('bot.trend1', 1);
    const { _id } = await bot('bot.trend1');
    const stops = () => t.Order.find({ userId: _id, status: 'open' }).lean();
    const [first] = await stops();
    const { price } = await t.Stock.findOne({ symbol: 'AAPL' }).lean();

    await t.setPrice('AAPL', price * 1.3);
    await look('bot.trend1', 1);
    const [moved, ...others] = await stops();
    assert.equal(others.length, 0);
    assert.ok(moved.price > first.price && moved.price < price * 1.3);

    await t.setPrice('AAPL', moved.price - 1);
    await orders.run();
    assert.equal((await bot('bot.trend1')).portfolio.length, 0);
    assert.deepEqual(await look('bot.trend1', 3), []);
    await t.assertBalanced();
  });

  it('sell a company in trouble', async () => {
    await bots.ensure();
    await executeTrade((await bot('bot.bargain1'))._id, { symbol: 'AAPL', side: 'buy', quantity: 60 });
    await t.Stock.updateOne({ symbol: 'AAPL' }, { status: 'distressed' });
    assert.deepEqual((await look('bot.bargain1', 1)).map((o) => [o.symbol, o.side]), [['AAPL', 'sell']]);
  });

  it('value bots go by price to earnings, news bots by headlines that are not fresh', async () => {
    await bots.ensure();
    // From cheap to dear for their profits
    const cheapest = ['AAPL', 'XOM', 'VZ', 'JPM', 'MSFT', 'PFE'];
    for (const { symbol, price } of await t.Stock.find().lean()) {
      const expected = price / (10 * (cheapest.indexOf(symbol) + 1)) / 4;
      await t.Stock.updateOne({ symbol }, { results: { period: 0, expected, margin: 0.1, past: [] } });
    }
    const value = await look('bot.bargain1', 8);
    assert.ok(value.length);
    assert.ok(value.every((o) => o.side === 'buy' && cheapest.indexOf(o.symbol) < 3));
    // The dearest is sold
    await executeTrade((await bot('bot.bargain1'))._id, { symbol: 'PFE', side: 'buy', quantity: 300 });
    assert.deepEqual((await look('bot.bargain1', 1)).map((o) => [o.symbol, o.side]), [['PFE', 'sell']]);

    const event = await t.MarketEvent.create({ title: 'Oil', description: 'Up', impact: 3, sectors: ['Energy'], startTime: new Date() });
    assert.deepEqual(await look('bot.news1', 10), []);
    await t.MarketEvent.updateOne({ _id: event._id }, { startTime: new Date(Date.now() - 7 * 60 * 60 * 1000) });
    const read = await look('bot.news1', 10);
    assert.ok(read.length);
    assert.ok(read.every((o) => o.symbol === 'XOM'));
  });

  // A bot left with a few shares and little money
  const ruin = async (username) => {
    const { _id } = await bot(username);
    await executeTrade(_id, { symbol: 'AAPL', side: 'buy', quantity: 90 });
    await executeTrade(_id, { symbol: 'JPM', side: 'buy', quantity: 180 });
    await orders.place(_id, { symbol: 'XOM', side: 'buy', type: 'limit', quantity: 1, price: 70 });
    await t.setCash(_id, BOTS.cash * 0.05);
  };

  it('count paper losses, and get careful as they lose', async () => {
    await bots.ensure();
    const { _id } = await bot('bot.holder1');
    await executeTrade(_id, { symbol: 'AAPL', side: 'buy', quantity: 90 });
    // 30% down is nothing to a holder with its money intact, and too much for one that is nearly out
    await t.setPrice('AAPL', 70);
    assert.ok((await look('bot.holder1', 1)).every((o) => o.side === 'buy'));
    await t.setCash(_id, BOTS.cash * 0.25);
    assert.deepEqual((await look('bot.holder1', 1)).map((o) => [o.symbol, o.side]), [['AAPL', 'sell']]);
    // With the same money it has room for more, but keeps nearly half of it
    await look('bot.holder1', 20);
    const left = await bot('bot.holder1');
    assert.ok(left.cash / 100 > BOTS.cash * 0.25 * 0.35, `${left.cash / 100} left`);
    // What it paid for its shares does not count, only what they would fetch
    for (const { symbol } of left.portfolio) await t.setPrice(symbol, 1);
    await t.setCash(_id, BOTS.cash * 0.2);
    await look('bot.holder1', 1);
    assert.ok((await bot('bot.holder1')).bustAt);
  });

  it('go bust: sell up, give the money back, and leave a lesson and their history', async () => {
    await bots.ensure();
    await ruin('bot.trend1');
    const vault = async () => (await t.request('/api/market/economy')).body.heldByBank;
    const supply = (await t.request('/api/market/economy')).body.totalSupply;

    // JPM has stopped for the day, so it has to wait
    await t.setPrice('JPM', 50, { dayOpen: 40 });
    await look('bot.trend1', 6);
    let broke = await bot('bot.trend1');
    assert.ok(broke.bustAt);
    assert.equal(broke.goneAt, undefined);
    assert.deepEqual(broke.portfolio.map((p) => p.symbol), ['JPM']);
    assert.equal(await t.Order.countDocuments({ userId: broke._id, status: 'open' }), 0);
    // Nothing is said, and nobody takes its place, while it still has shares to sell
    assert.equal(await t.MarketEvent.countDocuments(), 0);
    await bots.ensure();
    assert.equal(await t.User.countDocuments({ role: 'bot' }), BOTS.count);

    await t.setPrice('JPM', 50);
    await look('bot.trend1', 1);
    broke = await bot('bot.trend1');
    assert.equal(broke.portfolio.length, 0);
    const prices = await t.Stock.find({}, 'symbol price').lean();
    const before = await vault();
    await look('bot.trend1', 1);
    const gone = await bot('bot.trend1');
    assert.ok(gone.goneAt);
    assert.equal(gone.cash, 0);
    assert.equal(Math.round((await vault() - before) * 100), broke.cash);
    assert.deepEqual(await t.Stock.find({}, 'symbol price').lean(), prices);
    assert.equal(await t.Transaction.countDocuments({ userId: gone._id }), 4);

    const [news] = await t.MarketEvent.find().lean();
    assert.equal(news.impact, 0);
    assert.deepEqual(news.sectors, []);
    for (const { symbol } of prices) assert.ok(!`${news.title} ${news.description}`.includes(symbol));
    const { body } = await t.request('/api/market/economy');
    assert.equal(body.bots, BOTS.count - 1);
    assert.equal(body.totalSupply, supply);
    await t.assertBalanced();
  });

  it('are replaced after some days by a new bot, paid from the vault if it can spare it', async () => {
    await bots.ensure();
    const ids = new Set((await t.User.find({ role: 'bot' }).lean()).map((b) => String(b._id)));
    await ruin('bot.news2');
    await look('bot.news2', 3);
    assert.ok((await bot('bot.news2')).goneAt);
    await bots.ensure();
    assert.equal(await t.User.countDocuments({ role: 'bot' }), BOTS.count);

    await t.User.updateOne({ username: 'bot.news2' }, { goneAt: new Date(Date.now() - BOTS.replaceAfterMs - 1000) });
    const keeps = BOTS.vaultKeeps;
    BOTS.vaultKeeps = Infinity;
    try {
      await bots.ensure();
      assert.equal(await t.User.countDocuments({ role: 'bot' }), BOTS.count);
    } finally {
      BOTS.vaultKeeps = keeps;
    }
    await bots.ensure();
    await bots.ensure();
    const fresh = (await t.User.find({ role: 'bot' }).lean()).filter((b) => !ids.has(String(b._id)));
    assert.equal(fresh.length, 1);
    assert.match(fresh[0].username, /^bot\.[a-z]+4$/);
    assert.equal(fresh[0].cash / 100, BOTS.cash);
    assert.equal(await t.User.countDocuments({ role: 'bot', goneAt: null }), BOTS.count);
    await t.assertBalanced();
  });

  it('are kept off the leaderboard and cannot sign in', async () => {
    await bots.ensure();
    const player = await t.register();
    t.valuation.clearCache();
    const { body } = await t.request('/api/leaderboard');
    assert.deepEqual(body.leaderboard.map((e) => e.userId), [player.id]);
    const login = await t.request('/api/auth/login', {
      method: 'POST', body: { email: 'bot.trend1@bots.invalid', password: 'test-password-1' }
    });
    assert.equal(login.status, 400);
  });

  it('can be switched off, and do nothing at real prices', async () => {
    assert.equal(await bots.maybeRun(() => 0), null);
    assert.equal(await t.User.countDocuments({ role: 'bot' }), 0);
    delete process.env.BOTS;
    process.env.FINNHUB_API_KEY = 'test-key';
    try {
      assert.equal(await bots.maybeRun(() => 0), null);
      assert.equal(await t.User.countDocuments({ role: 'bot' }), 0);
      delete process.env.FINNHUB_API_KEY;
      await bots.maybeRun(() => 0);
      assert.equal(await t.User.countDocuments({ role: 'bot' }), BOTS.count);
    } finally {
      delete process.env.FINNHUB_API_KEY;
      process.env.BOTS = 'false';
    }
  });
});
