// Companies join and leave the simulated market. Once a day each company may come under a
// cloud (news, then a fall each day); after a few days it either fails, and its shares are
// written off, or it recovers with no bounce, so buying in distress has no expected gain.
// New companies list from a bundled set of invented ones.
const mongoose = require('mongoose');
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

const news = (session, { title, description, type, sector, impact = 0 }) => MarketEvent.create([{
  title, description, type, sectors: [sector], impact, source: 'auto', endTime: new Date(Date.now() + DAY_MS)
}], { session });

// Takes a fall off the price, keeping the market maker's figures in step
const fall = async (stock, share, session) => {
  const mid = pricing.midOf(stock) * (1 - share);
  await Stock.updateOne({ _id: stock._id }, {
    price: pricing.priceOf(mid),
    ref: pricing.refFor(mid, stock.k, pricing.netSold(stock)),
    previousPrice: stock.price
  }, { session });
};

const list = async (candidate, random, session) => {
  const price = roundMoney(candidate.price * (0.9 + random() * 0.2));
  const date = pricing.dayKey();
  const [stock] = await Stock.create([{
    symbol: candidate.symbol,
    name: candidate.name,
    sector: candidate.sector,
    description: `${candidate.name}, newly listed`,
    price, previousPrice: price, dayOpen: price, dayDate: date,
    priceHistory: [{ price }],
    listedAt: new Date()
  }], { session });
  await economy.listStock({ _id: stock._id, symbol: stock.symbol, price }, session);
  await news(session, {
    title: `${candidate.name} (${candidate.symbol}) lists`,
    description: `A new ${candidate.sector.toLowerCase()} company joins the market at ${price.toFixed(2)} a share.`,
    type: 'positive', sector: candidate.sector
  });
  return candidate.symbol;
};

// The company fails. Every player's shares in it are written off, and it leaves the market.
const fail = async (stock, session) => {
  const { symbol, name } = stock;
  const holders = await User.find({ 'portfolio.symbol': symbol }).session(session);
  let written = 0;
  for (const user of holders) {
    const item = user.portfolio.find((p) => p.symbol === symbol);
    await Transaction.create([{
      userId: user._id, symbol, name, type: 'writeoff', quantity: item.quantity, price: 0, fee: 0, total: 0,
      realizedPnl: -fromCents(item.cost), balanceAfter: fromCents(user.cash)
    }], { session });
    await ledger.post({
      kind: 'delist', userId: user._id,
      postings: [{ account: String(user._id), symbol, shares: -item.quantity }, { account: 'treasury', symbol, shares: item.quantity }]
    }, session);
    written += item.quantity;
    user.portfolio = user.portfolio.filter((p) => p.symbol !== symbol);
    await user.save({ session });
  }
  // Shares sold short are now worth nothing to give back, so everything locked is returned
  for (const user of await User.find({ 'shorts.symbol': symbol }).session(session)) {
    const short = user.shorts.find((s) => s.symbol === symbol);
    user.cash += short.held;
    await Transaction.create([{
      userId: user._id, symbol, name, type: 'cover', quantity: short.quantity, price: 0, fee: 0, total: 0,
      realizedPnl: fromCents(short.held - short.margin), balanceAfter: fromCents(user.cash)
    }], { session });
    await ledger.post({
      kind: 'delist', userId: user._id,
      postings: [{ account: String(user._id), symbol, shares: short.quantity }, { account: 'treasury', symbol, shares: -short.quantity }]
    }, session);
    user.shorts = user.shorts.filter((s) => s.symbol !== symbol);
    await user.save({ session });
  }
  const current = await Stock.findById(stock._id).session(session).lean();
  if (current.makerShares) {
    await ledger.post({
      kind: 'delist',
      postings: [{ account: 'maker', symbol, shares: -current.makerShares }, { account: 'treasury', symbol, shares: current.makerShares }]
    }, session);
  }
  const left = await Stock.findById(stock._id).session(session).lean();
  if (roundShares(left.issued) !== 0 || roundShares(left.makerShares) !== 0) {
    throw new Error(`Shares of ${symbol} are left over after a failure`);
  }

  await User.updateMany({ watchlist: symbol }, { $pull: { watchlist: symbol } }, { session });
  await Order.updateMany(
    { symbol, status: 'open' },
    { status: 'failed', reason: 'The company failed', closedAt: new Date() },
    { session }
  );
  await Delisting.create([{
    symbol, name, sector: stock.sector, lastPrice: stock.price, holders: holders.length, sharesWrittenOff: roundShares(written)
  }], { session });
  await Stock.deleteOne({ _id: stock._id }, { session });
  await news(session, {
    title: `${name} (${symbol}) has failed`,
    description: 'The company is bankrupt and has left the market. Shares still held are worth nothing.',
    type: 'negative', sector: stock.sector, impact: -20
  });
};

const distress = async (stock, session) => {
  await Stock.updateOne({ _id: stock._id }, { status: 'distressed', distressDays: 0 }, { session });
  await fall(stock, MARKET.lifecycle.distressDrop, session);
  await news(session, {
    title: `${stock.name} (${stock.symbol}) under a cloud`,
    description: 'Reports of heavy losses and a possible failure. The company may recover, or it may not.',
    type: 'negative', sector: stock.sector, impact: -15
  });
};

// One day: failures and recoveries, then new clouds, then a possible new company.
// `random` gives numbers from 0 up to 1, so that tests can decide what happens.
const daily = async (random = Math.random) => exclusive(async () => {
  const settings = MARKET.lifecycle;
  const report = { listed: [], distressed: [], failed: [], recovered: [] };
  const stocks = await Stock.find({ ref: { $exists: true } }, '-priceHistory').lean();

  for (const stock of stocks.filter((s) => s.status === 'distressed')) {
    await mongoose.connection.transaction(async (session) => {
      const days = stock.distressDays + 1;
      if (days < settings.distressDays) {
        await Stock.updateOne({ _id: stock._id }, { distressDays: days }, { session });
        await fall(stock, settings.distressDrop, session);
      } else if (random() < settings.failChance) {
        await fail(stock, session);
        report.failed.push(stock.symbol);
      } else {
        await Stock.updateOne({ _id: stock._id }, { status: 'active', distressDays: 0 }, { session });
        await news(session, {
          title: `${stock.name} (${stock.symbol}) recovers`,
          description: 'The company says the worst is over. Its price has not bounced back.',
          type: 'neutral', sector: stock.sector
        });
        report.recovered.push(stock.symbol);
      }
    });
  }

  // Banks fail by their losses, not by chance
  const active = stocks.filter((s) => s.status === 'active' && !s.bank);
  let count = stocks.length - report.failed.length;
  for (const stock of active) {
    if (count - report.distressed.length <= settings.minCompanies) break;
    if (random() < settings.distressChance) {
      await mongoose.connection.transaction((session) => distress(stock, session));
      report.distressed.push(stock.symbol);
    }
  }

  if (count < settings.maxCompanies && random() < settings.listChance) {
    const used = new Set([
      ...(await Stock.distinct('symbol')),
      ...(await Delisting.distinct('symbol'))
    ]);
    const open = candidates.filter((c) => !used.has(c.symbol));
    if (open.length) {
      const candidate = open[Math.floor(random() * open.length)];
      await mongoose.connection.transaction((session) => list(candidate, random, session));
      report.listed.push(candidate.symbol);
    }
  }
  return report;
});

// Runs once for each day. The first day the market is seen only starts the count.
const maybeRun = async () => {
  if (pricing.isLive() || process.env.LIFECYCLE === 'false') return null;
  const today = pricing.dayKey();
  const state = await LifecycleState.findById('state').lean();
  if (state?.day === today) return null;
  await LifecycleState.updateOne({ _id: 'state' }, { day: today }, { upsert: true });
  if (!state) return null;
  return daily();
};

module.exports = { daily, maybeRun, fail };
