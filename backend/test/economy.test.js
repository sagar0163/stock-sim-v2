// The closed economy: nothing is created or lost, and trading rules give no free money
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const t = require('./helpers');
const pricing = require('../services/pricing');
const ledger = require('../services/ledger');
const simulator = require('../services/marketSimulator');
const { executeTrade } = require('../services/tradeService');
const { migrate } = require('../services/migrationService');
const { ECONOMY } = require('../config/game');

// Repeatable random numbers from 0 to 1 (mulberry32)
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};

const testStock = (price) => ({
  price, ref: price, k: pricing.impactFor(price), issued: 100000000, makerShares: 100000000
});

// The stock after the maker has sold (or bought back) some shares
const traded = (stock, side, quantity) => {
  const next = { ...stock, makerShares: stock.makerShares - (side === 'buy' ? quantity : -quantity) };
  return { ...next, price: pricing.priceOf(pricing.midOf(next)) };
};

describe('pricing', () => {
  it('never makes a split order cheaper than a whole one', () => {
    const random = seeded(7);
    for (let i = 0; i < 3000; i++) {
      const side = i % 2 ? 'buy' : 'sell';
      const start = testStock(0.5 + random() * 900);
      const parts = Array.from({ length: 2 + Math.floor(random() * 6) }, () => 1 + Math.floor(random() * 300));
      const whole = pricing.quote(start, side, parts.reduce((a, b) => a + b, 0));
      let stock = start;
      let split = 0;
      for (const part of parts) {
        split += pricing.quote(stock, side, part).total;
        stock = traded(stock, side, part);
      }
      if (side === 'buy') assert.ok(split >= whole.total, `buy ${split} < ${whole.total}`);
      else assert.ok(split <= whole.total, `sell ${split} > ${whole.total}`);
    }
  });

  it('never pays out more than it took for buying and selling straight back', () => {
    const random = seeded(11);
    for (let i = 0; i < 3000; i++) {
      const start = testStock(0.01 + random() * 900);
      const quantity = 1 + Math.floor(random() * 5000);
      const bought = pricing.quote(start, 'buy', quantity);
      const sold = pricing.quote(traded(start, 'buy', quantity), 'sell', quantity);
      assert.ok(sold.total < bought.total, `${sold.total} >= ${bought.total}`);
    }
  });

  it('gives no trading rule an edge on the automatic prices', () => {
    const random = seeded(2026);
    const gaussian = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    // Each rule decides, from the price since its day began, whether to hold
    const rules = {
      'buy and hold': () => true,
      'buy the dip': (price, holding) => (holding ? price < 100 : price <= 98.5),
      'follow the trend': (price, holding) => (holding ? price > 100 : price >= 101.5),
      'at random': (price, holding) => (random() < 0.001 ? !holding : holding)
    };
    for (const [name, wants] of Object.entries(rules)) {
      const days = 600;
      const results = [];
      for (let day = 0; day < days; day++) {
        let stock = testStock(100);
        let mid = 100;
        let cash = 0;
        let held = 0;
        const act = (hold) => {
          if (hold === (held > 0)) return;
          const side = hold ? 'buy' : 'sell';
          const quantity = hold ? 500 : held;
          cash += (hold ? -1 : 1) * pricing.quote(stock, side, quantity).total;
          stock = traded(stock, side, quantity);
          held = hold ? quantity : 0;
          mid = pricing.midOf(stock);
        };
        // A day in steps of a minute, each with the random movement of twelve ticks
        for (let minute = 0; minute < 1440; minute++) {
          mid = simulator.nextPrice(mid, 100, gaussian() * Math.sqrt(12));
          stock = { ...stock, ref: pricing.refFor(mid, stock.k, pricing.netSold(stock)), price: pricing.priceOf(mid) };
          if (pricing.priceOf(mid) < 120 && pricing.priceOf(mid) > 80) act(Boolean(wants(stock.price, held > 0)));
        }
        // Anything still held is counted at what it would sell for
        if (held) cash += pricing.quote(stock, 'sell', held).total;
        results.push(cash / (500 * 100 * 100));
      }
      const mean = results.reduce((a, b) => a + b, 0) / days;
      const error = Math.sqrt(results.reduce((a, b) => a + (b - mean) ** 2, 0) / (days - 1) / days);
      // No average gain beyond what chance explains
      assert.ok(mean < 2 * error, `${name}: ${mean} (chance ${error})`);
    }
  });

  it('rejects a ledger entry that does not balance', () => {
    assert.throws(() => ledger.assertBalanced([{ account: 'maker', cents: 1 }]));
    assert.throws(() => ledger.assertBalanced([{ account: 'maker', symbol: 'A', shares: 1 }]));
    assert.throws(() => ledger.assertBalanced([{ account: 'maker', cents: 0.5 }, { account: 'bank', cents: -0.5 }]));
  });
});

// Adds up the ledger from the beginning and compares it with every balance
const assertLedgerExplainsBalances = async () => {
  const totals = new Map();
  const add = (key, amount) => amount && totals.set(key, (totals.get(key) || 0) + amount);
  for await (const entry of t.LedgerEntry.find().lean().cursor()) {
    ledger.assertBalanced(entry.postings);
    for (const p of entry.postings) {
      add(`${p.account} cash`, p.cents);
      if (p.symbol) add(`${p.account} ${p.symbol}`, p.shares);
    }
  }
  const expect = (key, value) => {
    assert.equal(totals.get(key) || 0, value, key);
    totals.delete(key);
  };
  for (const account of await t.Account.find().lean()) expect(`${account._id} cash`, account.cents);
  for (const stock of await t.Stock.find().lean()) {
    expect(`maker ${stock.symbol}`, stock.makerShares);
    expect(`treasury ${stock.symbol}`, -stock.issued);
  }
  for (const user of await t.User.find().lean()) {
    expect(`${user._id} cash`, user.cash);
    for (const item of user.portfolio) expect(`${user._id} ${item.symbol}`, item.quantity);
  }
  assert.deepEqual([...totals].filter(([, value]) => value !== 0), []);
};

describe('economy', () => {
  before(() => t.start('economy'));
  after(() => t.stop());
  beforeEach(async () => {
    delete process.env.FINNHUB_API_KEY;
    await t.resetData();
  });

  const symbols = ['AAPL', 'MSFT', 'JPM', 'XOM', 'PFE', 'VZ'];

  it('keeps every balance explained through random orders, price moves and failures', async () => {
    const orders = Number(process.env.STRESS_ORDERS) || 600;
    const random = seeded(99);
    const pick = (list) => list[Math.floor(random() * list.length)];
    const players = await Promise.all(Array.from({ length: 5 }, () => t.register()));

    let filled = 0;
    let failed = 0;
    const log = console.error;
    console.error = () => {};
    try {
      for (let done = 0; done < orders; done += 50) {
        // Every fourth round, nothing can be saved to the history
        const broken = done % 200 === 150;
        await t.breakHistory(broken);
        const round = Array.from({ length: 50 }, () => {
          const order = {
            symbol: pick(symbols),
            side: random() < 0.6 ? 'buy' : 'sell',
            quantity: 1 + Math.floor(random() ** 2 * 400)
          };
          return executeTrade(pick(players).id, order).then(() => { filled += 1; }, (error) => {
            if (!error.status) failed += 1;
          });
        });
        await Promise.all([...round, simulator.tick()]);
        await t.assertBalanced();
      }
    } finally {
      console.error = log;
      await t.breakHistory(false);
    }
    assert.ok(filled > orders / 5, `${filled} filled`);
    assert.ok(failed > 0, 'failures were injected');
    assert.equal(await t.Transaction.countDocuments(), filled);
    await assertLedgerExplainsBalances();
  });

  it('reports where the money is', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 100);
    const { body } = await t.request('/api/market/economy');
    assert.equal(body.players, 1);
    assert.equal(body.moneyInCirculation, Math.round((body.heldByPlayers + body.heldByMarketMaker) * 100) / 100);
    assert.equal(body.feesCollected, 10.02);
    assert.equal(body.moneyInCirculation, ECONOMY.makerCash + 100000 - 10.02);
  });

  it('funds new players from the bank and never creates money', async () => {
    const before = await t.request('/api/market/economy');
    assert.equal(before.body.totalSupply, ECONOMY.supply);
    await t.register();
    const { body } = await t.request('/api/market/economy');
    assert.equal(body.totalSupply, ECONOMY.supply);
    assert.equal(body.heldByBank, ECONOMY.supply - ECONOMY.makerCash - 100000);
    assert.equal(await t.LedgerEntry.countDocuments({ kind: 'supply' }), 1);
    await t.assertBalanced();
  });

  it('refuses a sign-up when the bank has no money left, and creates nothing', async () => {
    await db.transaction(() => ledger.post({
      kind: 'issue', postings: [{ account: 'bank', cents: -(5000 * 100) }, { account: 'maker', cents: 5000 * 100 }]
    })).catch(() => {});
    const { cents } = await t.Account.findById('bank').lean();
    await db.transaction(() => ledger.post({
      kind: 'issue', postings: [{ account: 'bank', cents: -(cents - 5000 * 100) }, { account: 'maker', cents: cents - 5000 * 100 }]
    }));
    const users = await t.User.countDocuments();
    const response = await t.request('/api/auth/register', {
      method: 'POST', body: { username: 'latecomer', email: 'late@example.test', password: 'test-password-1' }
    });
    assert.equal(response.status, 503);
    assert.equal(await t.User.countDocuments(), users);
    await t.assertBalanced();
  });

  it('leaves an empty database alone so that it can be seeded', async () => {
    await Promise.all([t.Stock.deleteMany({}), t.LedgerEntry.deleteMany({}), t.Account.deleteMany({})]);
    assert.equal(await t.economy.open(), 0);
    assert.equal(await t.LedgerEntry.countDocuments(), 0);
    assert.equal(await t.Account.countDocuments(), 0);
  });

  it('turns an old treasury into a supply without changing money in circulation', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 100);
    const before = await t.request('/api/market/economy');
    // Rebuild the accounts as the version with a treasury kept them
    const bank = await t.Account.findById('bank').lean();
    const supply = await t.Account.findById('supply').lean();
    await t.Account.deleteMany({ _id: { $in: ['bank', 'supply'] } });
    await t.Account.create({ _id: 'treasury', cents: supply.cents + bank.cents, fees: bank.fees });
    await db.transaction(() => t.economy.ensureBank());
    const after = await t.request('/api/market/economy');
    assert.equal(after.body.moneyInCirculation, before.body.moneyInCirculation);
    assert.equal(after.body.feesCollected, before.body.feesCollected);
    assert.equal(after.body.heldByBank, ECONOMY.bankReserve);
    assert.equal(after.body.totalSupply, before.body.moneyInCirculation + ECONOMY.bankReserve);
    await t.assertBalanced();
  });

  it('adds money when the market maker cannot pay for a sale', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 100);
    const { cents } = await t.Account.findById('maker').lean();
    await db.transaction(() => ledger.post({
      kind: 'issue', postings: [{ account: 'maker', cents: -cents }, { account: 'bank', cents }]
    }));
    assert.equal((await t.order(player, 'sell', 'AAPL', 100)).status, 200);
    assert.equal(await t.LedgerEntry.countDocuments({ kind: 'topup' }), 1);
    await t.assertBalanced();
  });

  it('stops trading when the accounts do not add up, until they do again', async () => {
    const player = await t.register();
    await t.User.updateOne({ _id: player.id }, { $inc: { cash: 100 } });
    const log = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await t.economy.check(), ['cash is off by 100 cents']);
    } finally {
      console.error = log;
    }
    assert.equal((await t.order(player, 'buy', 'AAPL', 1)).status, 503);
    const health = await t.request('/api/health');
    assert.equal(health.status, 503);
    assert.equal(health.body.economy, 'unbalanced');

    await t.User.updateOne({ _id: player.id }, { $inc: { cash: -100 } });
    await t.assertBalanced();
    assert.equal((await t.order(player, 'buy', 'AAPL', 1)).status, 200);
  });

  it('trades at real prices without costs or price effects', async () => {
    const player = await t.register();
    await t.order(player, 'buy', 'AAPL', 100);
    await t.setPrice('AAPL', 100);
    process.env.FINNHUB_API_KEY = 'test-key';
    const marketData = require('../services/marketDataService');
    const { getQuote } = marketData;
    let asOf = Date.now() - 10 * 60 * 1000;
    marketData.getQuote = async () => ({ price: 100, previousClose: 100, asOf });
    try {
      // An old price is not traded at
      const stale = await t.order(player, 'buy', 'AAPL', 1);
      assert.equal(stale.status, 503, JSON.stringify(stale.body));
      asOf = Date.now();
      marketData.recent.clear();
      await t.setCash(player.id, 20000000);
      const { makerShares } = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
      // More than the maker holds, and far past the position limit
      const quantity = makerShares + 10;
      const bought = await t.order(player, 'buy', 'AAPL', quantity);
      assert.equal(bought.status, 200, JSON.stringify(bought.body));
      assert.equal(bought.body.transaction.total, quantity * 100);
      assert.equal(bought.body.transaction.fee, 0);
      const stock = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
      assert.equal(stock.price, 100);
      // Returning to made-up prices starts from the same price
      assert.equal(pricing.priceOf(pricing.midOf(stock)), 100);
      await t.assertBalanced();
    } finally {
      marketData.getQuote = getQuote;
      marketData.recent.clear();
      delete process.env.FINNHUB_API_KEY;
    }
  });

  // Accounts and stocks as version 2 stored them
  const oldData = async (accounts) => {
    await Promise.all([t.Account, t.LedgerEntry].map((model) => model.deleteMany({})));
    await t.Stock.updateMany({}, { $unset: { ref: '', k: '', issued: '', makerShares: '' } });
    await t.User.collection.insertMany(accounts.map((account, i) => ({
      username: `old${i}`, email: `old${i}@example.test`, password: 'not-used', role: 'player',
      watchlist: [], achievements: [], resets: 0, createdAt: new Date(), ...account
    })));
  };
  const holding = (symbol, quantity, avgPrice) => ({ symbol, name: symbol, quantity, avgPrice });

  it('converts accounts from the old version without moving any price', async () => {
    await oldData([
      { balance: 50000.5, portfolio: [holding('AAPL', 3000, 90.123456), holding('GONE', 10, 5.5)] },
      { balance: 100000, portfolio: [] }
    ]);
    await assert.rejects(t.economy.open(), /npm run migrate/);

    const trial = await migrate({ dryRun: true });
    assert.deepEqual([trial.players, trial.stocks, trial.holdings, trial.cash], [2, 6, 1, 150055.5]);
    assert.deepEqual(trial.paidOut, [{ username: 'old0', symbol: 'GONE', amount: 55 }]);
    assert.equal(await t.LedgerEntry.countDocuments(), 0);
    assert.equal(await t.economy.needsMigration(), true);

    assert.deepEqual(await migrate(), trial);
    const first = await t.User.collection.findOne({ username: 'old0' });
    assert.equal(first.balance, undefined);
    assert.equal(first.cash, 5005550);
    assert.deepEqual(first.portfolio, [{ symbol: 'AAPL', name: 'AAPL', quantity: 3000, cost: 27037037 }]);
    const stock = await t.Stock.findOne({ symbol: 'AAPL' }).lean();
    assert.equal(stock.price, 100);
    assert.ok(Math.abs(pricing.midOf(stock) - 100) < 1e-9);
    assert.equal(stock.makerShares, ECONOMY.makerSharesValue / 100);
    assert.equal(stock.issued, stock.makerShares + 3000);
    assert.equal(await t.Snapshot.countDocuments(), 2);
    await t.assertBalanced();
    await assertLedgerExplainsBalances();

    // The converted shares can be sold, and a second run finds nothing to do
    assert.equal((await executeTrade(first._id, { symbol: 'AAPL', side: 'sell', quantity: 3000 })).replayed, false);
    await t.assertBalanced();
    assert.equal(await migrate(), null);
    assert.equal(await t.economy.open(), 0);
  });

  it('converts nothing if any account cannot be carried over', async () => {
    await oldData([{ balance: 10, portfolio: [] }, { balance: -5, portfolio: [] }]);
    await assert.rejects(migrate(), /old1 has an invalid balance.*Nothing was changed/);
    assert.equal(await t.User.collection.countDocuments({ balance: { $exists: true } }), 2);
    assert.equal(await t.LedgerEntry.countDocuments(), 0);
    assert.equal(await t.Stock.countDocuments({ ref: { $exists: true } }), 0);
  });
});
