// Opening the market, checking that nothing has been created or lost, and reporting
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Stock = require('../models/Stock');
const User = require('../models/User');
const ledger = require('./ledger');
const pricing = require('./pricing');
const GrowthState = require('../models/GrowthState');
const { ECONOMY, GROWTH } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');
const { roundShares } = require('../utils/shares');

// Set when a check fails. Trading stays stopped until a later check passes.
let problem = null;

// Accounts written by version 2 still carry a dollar balance
const needsMigration = async () =>
  Boolean(await User.collection.findOne({ balance: { $exists: true } }, { projection: { _id: 1 } }));

// Creates the central bank's vault. This is the only place money is created. A new market
// gets the whole supply; a market that had a treasury keeps its money in circulation and
// gets a reserve added to the vault.
const ensureBank = async (session) => {
  if (await Account.exists({ _id: 'bank' }).session(session)) return;
  const treasury = await Account.findById('treasury').session(session).lean();
  if (!treasury?.cents) {
    const cents = toCents(ECONOMY.supply);
    await ledger.post({
      kind: 'supply',
      postings: [{ account: 'supply', cents: -cents }, { account: 'bank', cents }]
    }, session);
    return;
  }
  // The treasury's negative balance becomes the supply, and its fees move to the bank
  const reserve = toCents(ECONOMY.bankReserve);
  await ledger.post({
    kind: 'supply',
    postings: [
      { account: 'treasury', cents: -treasury.cents },
      { account: 'supply', cents: treasury.cents - reserve },
      { account: 'bank', cents: reserve }
    ]
  }, session);
  await Account.updateOne({ _id: 'bank' }, { $set: { fees: treasury.fees || 0 } }, { session });
};

const fundMaker = async (session) => {
  if (await Account.exists({ _id: 'maker' }).session(session)) return;
  const cents = toCents(ECONOMY.makerCash);
  await ledger.post({
    kind: 'issue',
    postings: [{ account: 'bank', cents: -cents }, { account: 'maker', cents }]
  }, session);
};

// Gives a stock its reference price and the market maker its shares. `held` is the number
// of shares players already own, which only happens when old accounts are converted.
const listStock = async (stock, session, held = []) => {
  const makerShares = pricing.sharesToList(stock.price);
  const k = pricing.impactFor(stock.price);
  const sold = held.reduce((sum, h) => sum + h.shares, 0);
  // The price stays as it is, with the players' shares counted as already sold
  await Stock.updateOne(
    { _id: stock._id },
    { $set: { k, ref: pricing.refFor(stock.price, k, sold), makerShares: 0, issued: 0 } },
    { session }
  );
  await ledger.post({
    kind: held.length ? 'convert' : 'issue',
    postings: [
      { account: 'treasury', symbol: stock.symbol, shares: -(makerShares + sold) },
      { account: 'maker', symbol: stock.symbol, shares: makerShares },
      ...held.map((h) => ({ account: String(h.userId), symbol: stock.symbol, shares: h.shares }))
    ]
  }, session);
};

const unlisted = { ref: { $exists: false } };

// Lists every stock that is not yet tradable. Safe to call at any time.
const open = () => exclusive(async () => {
  if (await needsMigration()) {
    throw new Error('Accounts from an older version need converting. Stop the server, back up the database and run "npm run migrate".');
  }
  // An empty database is left alone, so that it can still be seeded. An older market with a
  // treasury is upgraded even when it has nothing new to list.
  const upgrade = !(await Account.exists({ _id: 'bank' })) && Boolean(await Account.exists({ _id: 'treasury' }));
  if (!upgrade && !(await Stock.exists(unlisted))) return 0;
  let listed = 0;
  await mongoose.connection.transaction(async (session) => {
    const stocks = await Stock.find(unlisted, 'symbol price').session(session).lean();
    await ensureBank(session);
    await fundMaker(session);
    for (const stock of stocks) await listStock(stock, session);
    listed = stocks.length;
  });
  return listed;
});

const sum = async (model, pipeline) => (await model.aggregate(pipeline))[0] || {};

const findProblems = async () => {
  const problems = [];
  const [players, accounts, held, stocks, shorts] = await Promise.all([
    sum(User, [{ $group: { _id: null, cash: { $sum: '$cash' }, lowest: { $min: '$cash' } } }]),
    Account.find().lean(),
    User.aggregate([
      { $unwind: '$portfolio' },
      { $group: { _id: '$portfolio.symbol', shares: { $sum: '$portfolio.quantity' }, lowest: { $min: '$portfolio.quantity' } } }
    ]),
    Stock.find({ ref: { $exists: true } }, 'symbol issued makerShares').lean(),
    User.aggregate([
      { $unwind: '$shorts' },
      { $group: { _id: '$shorts.symbol', shares: { $sum: '$shorts.quantity' }, cents: { $sum: '$shorts.held' } } }
    ])
  ]);

  const cash = accounts.reduce((total, a) => total + a.cents, (players.cash || 0) + shorts.reduce((total, s) => total + s.cents, 0));
  if (cash !== 0) problems.push(`cash is off by ${cash} cents`);
  if (players.lowest < 0) problems.push('a player has negative cash');
  const maker = accounts.find((a) => a._id === 'maker');
  if (maker && maker.cents < 0) problems.push('the market maker has negative cash');
  const bank = accounts.find((a) => a._id === 'bank');
  if (bank && bank.cents < 0) problems.push('the bank has negative cash');
  for (const a of accounts.filter((x) => x._id.startsWith('lender:') && x.cents < 0)) problems.push(`${a._id} has negative cash`);
  if (accounts.find((a) => a._id === 'treasury')?.cents) problems.push('the share treasury holds cash');

  const holdings = new Map(held.map((h) => [h._id, h]));
  const borrowed = new Map(shorts.map((s) => [s._id, s.shares]));
  for (const stock of stocks) {
    const players = holdings.get(stock.symbol);
    // Shares are kept to thousandths, so sums are compared to half of one
    const off = roundShares((players?.shares || 0) - (borrowed.get(stock.symbol) || 0) + stock.makerShares - stock.issued);
    if (off !== 0) problems.push(`shares of ${stock.symbol} are off by ${off}`);
    if (stock.makerShares < -0.0005 || players?.lowest < -0.0005) problems.push(`negative shares of ${stock.symbol}`);
    holdings.delete(stock.symbol);
    borrowed.delete(stock.symbol);
  }
  for (const symbol of holdings.keys()) problems.push(`players hold ${symbol}, which is not listed`);
  for (const symbol of borrowed.keys()) problems.push(`players are short of ${symbol}, which is not listed`);
  return problems;
};

// Run between trades, so that the figures belong to the same moment
const check = () => exclusive(async () => {
  const problems = await findProblems();
  problem = problems.length ? problems.join('; ') : null;
  if (problem) console.error(`ECONOMY CHECK FAILED, trading stopped: ${problem}`);
  return problems;
});

const assertSound = () => {
  if (problem) throw new HttpError(503, 'Trading is stopped while the accounts are checked');
};

const summary = async () => {
  const [players, accounts, growth, bots] = await Promise.all([
    sum(User, [{ $match: { role: { $ne: 'bot' } } }, { $group: { _id: null, cash: { $sum: '$cash' }, count: { $sum: 1 } } }]),
    Account.find().lean(),
    GrowthState.findById('state').lean(),
    sum(User, [{ $match: { role: 'bot', goneAt: null } }, { $group: { _id: null, cash: { $sum: '$cash' }, count: { $sum: 1 } } }])
  ]);
  const locked = (await sum(User, [{ $match: { role: { $ne: 'bot' } } }, { $unwind: '$shorts' }, { $group: { _id: null, cents: { $sum: '$shorts.held' } } }])).cents || 0;
  const account = (id) => accounts.find((a) => a._id === id) || { cents: 0, fees: 0 };
  return {
    totalSupply: fromCents(-account('supply').cents),
    growthPercent: growth?.ratePercent ?? GROWTH.startPercent,
    moneyInCirculation: fromCents(-account('supply').cents - account('bank').cents),
    heldByBank: fromCents(account('bank').cents),
    heldByPlayers: fromCents((players.cash || 0) + locked),
    heldByCommercialBanks: fromCents(accounts.filter((a) => a._id.startsWith('lender:')).reduce((sum, a) => sum + a.cents, 0)),
    heldByMarketMaker: fromCents(account('maker').cents),
    feesCollected: fromCents(account('bank').fees),
    players: players.count || 0,
    heldByBots: fromCents(bots.cash || 0),
    bots: bots.count || 0
  };
};

module.exports = {
  needsMigration, ensureBank, fundMaker, listStock, open, check, assertSound, summary,
  get problem() { return problem; }
};
