// Companies join and leave the simulated market. Once a day each company may come under a
// cloud (news, then a fall each day); after a few days it either fails, and its shares are
// written off, or it recovers with no bounce, so buying in distress has no expected gain.
// New companies list from a bundled set of invented ones.
const db = require('../db');
const Stock = require('../models/Stock');
const User = require('../models/User');
const Order = require('../models/Order');
const Transaction = require('../models/Transaction');
const MarketEvent = require('../models/MarketEvent');
const Delisting = require('../models/Delisting');
const LifecycleState = require('../models/LifecycleState');
const ledger = require('./ledger');
const pricing = require('./pricing');
const economy = require('./economyService');
const candidates = require('../seed-data/new-companies.json');
const { MARKET } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { roundMoney, fromCents } = require('../utils/money');
const { roundShares } = require('../utils/shares');

const DAY_MS = 24 * 60 * 60 * 1000;

const news = ({ title, description, type, sector, impact = 0 }) => MarketEvent.insert({
  title, description, type, sectors: [sector], impact, source: 'auto', endTime: new Date(Date.now() + DAY_MS)
});

// Takes a fall off the price, keeping the market maker's figures in step
const fall = async (stock, share) => {
  const mid = pricing.midOf(stock) * (1 - share);
  await Stock.updateById(stock._id, {
    price: pricing.priceOf(mid),
    ref: pricing.refFor(mid, stock.k, pricing.netSold(stock)),
    previousPrice: stock.price
  });
};

const list = async (candidate, random) => {
  const price = roundMoney(candidate.price * (0.9 + random() * 0.2));
  const date = pricing.dayKey();
  const stock = await Stock.insert({
    symbol: candidate.symbol,
    name: candidate.name,
    sector: candidate.sector,
    description: `${candidate.name}, newly listed`,
    price, previousPrice: price, dayOpen: price, dayDate: date,
    priceHistory: [{ price }],
    listedAt: new Date()
  });
  await economy.listStock({ _id: stock._id, symbol: stock.symbol, price });
  await news({
    title: `${candidate.name} (${candidate.symbol}) lists`,
    description: `A new ${candidate.sector.toLowerCase()} company joins the market at ${price.toFixed(2)} a share.`,
    type: 'positive', sector: candidate.sector
  });
  return candidate.symbol;
};

// The company fails. Every player's shares in it are written off, and it leaves the market.
const fail = async (stock) => {
  const { symbol, name } = stock;
  const holders = await User.find('id IN (SELECT user_id FROM holdings WHERE symbol = $1)', [symbol]);
  let written = 0;
  for (const user of holders) {
    const item = user.portfolio.find((p) => p.symbol === symbol);
    await Transaction.insert({
      userId: user._id, symbol, name, type: 'writeoff', quantity: item.quantity, price: 0, fee: 0, total: 0,
      realizedPnl: -fromCents(item.cost), balanceAfter: fromCents(user.cash)
    });
    await ledger.post({
      kind: 'delist', userId: user._id,
      postings: [{ account: String(user._id), symbol, shares: -item.quantity }, { account: 'treasury', symbol, shares: item.quantity }]
    });
    written += item.quantity;
    user.portfolio = user.portfolio.filter((p) => p.symbol !== symbol);
    await User.save(user);
  }
  // Shares sold short are now worth nothing to give back, so everything locked is returned
  for (const user of await User.find('id IN (SELECT user_id FROM shorts WHERE symbol = $1)', [symbol])) {
    const short = user.shorts.find((s) => s.symbol === symbol);
    user.cash += short.held;
    await Transaction.insert({
      userId: user._id, symbol, name, type: 'cover', quantity: short.quantity, price: 0, fee: 0, total: 0,
      realizedPnl: fromCents(short.held - short.margin), balanceAfter: fromCents(user.cash)
    });
    await ledger.post({
      kind: 'delist', userId: user._id,
      postings: [{ account: String(user._id), symbol, shares: short.quantity }, { account: 'treasury', symbol, shares: -short.quantity }]
    });
    user.shorts = user.shorts.filter((s) => s.symbol !== symbol);
    await User.save(user);
  }
  const current = await Stock.get(stock._id);
  if (current.makerShares) {
    await ledger.post({
      kind: 'delist',
      postings: [{ account: 'maker', symbol, shares: -current.makerShares }, { account: 'treasury', symbol, shares: current.makerShares }]
    });
  }
  const left = await Stock.get(stock._id);
  if (roundShares(left.issued) !== 0 || roundShares(left.makerShares) !== 0) {
    throw new Error(`Shares of ${symbol} are left over after a failure`);
  }

  await db.query('UPDATE users SET watchlist = array_remove(watchlist, $1) WHERE $1 = ANY(watchlist)', [symbol]);
  await Order.update("symbol = $1 AND status = 'open'", [symbol],
    { status: 'failed', reason: 'The company failed', closedAt: new Date() });
  await Delisting.insert({
    symbol, name, sector: stock.sector, lastPrice: stock.price, holders: holders.length, sharesWrittenOff: roundShares(written)
  });
  await Stock.delete('id = $1', [stock._id]);
  await news({
    title: `${name} (${symbol}) has failed`,
    description: 'The company is bankrupt and has left the market. Shares still held are worth nothing.',
    type: 'negative', sector: stock.sector, impact: -20
  });
};

const distress = async (stock) => {
  await Stock.updateById(stock._id, { status: 'distressed', distressDays: 0 });
  await fall(stock, MARKET.lifecycle.distressDrop);
  await news({
    title: `${stock.name} (${stock.symbol}) under a cloud`,
    description: 'Reports of heavy losses and a possible failure. The company may recover, or it may not.',
    type: 'negative', sector: stock.sector, impact: -15
  });
};

// One day: failures and recoveries, then new clouds, then a possible new company.
// `random` gives numbers from 0 up to 1, so that tests can decide what happens.
const runDay = async (random) => {
  const settings = MARKET.lifecycle;
  const report = { listed: [], distressed: [], failed: [], recovered: [] };
  const stocks = await Stock.find('ref IS NOT NULL', [], { fields: Stock.withoutHistory });

  for (const stock of stocks.filter((s) => s.status === 'distressed')) {
    // The report is filled in only once the change is saved, as an attempt may be repeated
    const outcome = await db.transaction(async () => {
      const days = stock.distressDays + 1;
      if (days < settings.distressDays) {
        await Stock.updateById(stock._id, { distressDays: days });
        await fall(stock, settings.distressDrop);
        return null;
      }
      if (random() < settings.failChance) {
        await fail(stock);
        return 'failed';
      }
      await Stock.updateById(stock._id, { status: 'active', distressDays: 0 });
      await news({
        title: `${stock.name} (${stock.symbol}) recovers`,
        description: 'The company says the worst is over. Its price has not bounced back.',
        type: 'neutral', sector: stock.sector
      });
      return 'recovered';
    });
    if (outcome) report[outcome].push(stock.symbol);
  }

  // Banks fail by their losses, not by chance
  const active = stocks.filter((s) => s.status === 'active' && !s.bank);
  let count = stocks.length - report.failed.length;
  for (const stock of active) {
    if (count - report.distressed.length <= settings.minCompanies) break;
    if (random() < settings.distressChance) {
      await db.transaction(() => distress(stock));
      report.distressed.push(stock.symbol);
    }
  }

  if (count < settings.maxCompanies && random() < settings.listChance) {
    const used = new Set((await db.rows('SELECT symbol FROM stocks UNION SELECT symbol FROM delistings')).map((r) => r.symbol));
    const open = candidates.filter((c) => !used.has(c.symbol));
    if (open.length) {
      const candidate = open[Math.floor(random() * open.length)];
      await db.transaction(() => list(candidate, random));
      report.listed.push(candidate.symbol);
    }
  }
  return report;
};

// All of a day is saved, or none of it
const daily = async (random = Math.random) => exclusive(() => db.transaction(() => runDay(random)));

// Runs once for each day. The first day the market is seen only starts the count.
// The day is marked as done in the same transaction as its work, so a failure is tried again
const maybeRun = async () => {
  if (pricing.isLive() || process.env.LIFECYCLE === 'false') return null;
  const today = pricing.dayKey();
  if ((await LifecycleState.get('state'))?.day === today) return null;
  return exclusive(() => db.transaction(async () => {
    const state = await LifecycleState.get('state');
    if (state?.day === today) return null;
    await LifecycleState.insert({ _id: 'state', day: today }, { conflict: '(id) DO UPDATE SET day = excluded.day' });
    return state ? runDay(Math.random) : null;
  }));
};

module.exports = { daily, maybeRun, fail };
