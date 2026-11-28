// Opening the market, checking that nothing has been created or lost, and reporting
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Stock = require('../models/Stock');
const User = require('../models/User');
const ledger = require('./ledger');
const pricing = require('./pricing');
const { ECONOMY } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');

// Set when a check fails. Trading stays stopped until a later check passes.
let problem = null;

// Accounts written by version 2 still carry a dollar balance
const needsMigration = async () =>
  Boolean(await User.collection.findOne({ balance: { $exists: true } }, { projection: { _id: 1 } }));

const fundMaker = async (session) => {
  if (await Account.exists({ _id: 'maker' }).session(session)) return;
  const cents = toCents(ECONOMY.makerCash);
  await ledger.post({
    kind: 'issue',
    postings: [{ account: 'treasury', cents: -cents }, { account: 'maker', cents }]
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
  if (!(await Stock.exists(unlisted))) return 0;
  let listed = 0;
  await mongoose.connection.transaction(async (session) => {
    const stocks = await Stock.find(unlisted, 'symbol price').session(session).lean();
    await fundMaker(session);
    for (const stock of stocks) await listStock(stock, session);
    listed = stocks.length;
  });
  return listed;
});

const sum = async (model, pipeline) => (await model.aggregate(pipeline))[0] || {};

const findProblems = async () => {
  const problems = [];
  const [players, accounts, held, stocks] = await Promise.all([
    sum(User, [{ $group: { _id: null, cash: { $sum: '$cash' }, lowest: { $min: '$cash' } } }]),
    Account.find().lean(),
    User.aggregate([
      { $unwind: '$portfolio' },
      { $group: { _id: '$portfolio.symbol', shares: { $sum: '$portfolio.quantity' }, lowest: { $min: '$portfolio.quantity' } } }
    ]),
    Stock.find({ ref: { $exists: true } }, 'symbol issued makerShares').lean()
  ]);

  const cash = accounts.reduce((total, a) => total + a.cents, players.cash || 0);
  if (cash !== 0) problems.push(`cash is off by ${cash} cents`);
  if (players.lowest < 0) problems.push('a player has negative cash');
  const maker = accounts.find((a) => a._id === 'maker');
  if (maker && maker.cents < 0) problems.push('the market maker has negative cash');

  const holdings = new Map(held.map((h) => [h._id, h]));
  for (const stock of stocks) {
    const players = holdings.get(stock.symbol);
    const off = (players?.shares || 0) + stock.makerShares - stock.issued;
    if (off !== 0) problems.push(`shares of ${stock.symbol} are off by ${off}`);
    if (stock.makerShares < 0 || players?.lowest < 0) problems.push(`negative shares of ${stock.symbol}`);
    holdings.delete(stock.symbol);
  }
  for (const symbol of holdings.keys()) problems.push(`players hold ${symbol}, which is not listed`);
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
  const [players, accounts] = await Promise.all([
    sum(User, [{ $group: { _id: null, cash: { $sum: '$cash' }, count: { $sum: 1 } } }]),
    Account.find().lean()
  ]);
  const account = (id) => accounts.find((a) => a._id === id) || { cents: 0, fees: 0 };
  return {
    moneyInCirculation: fromCents(-account('treasury').cents),
    heldByPlayers: fromCents(players.cash || 0),
    heldByMarketMaker: fromCents(account('maker').cents),
    feesCollected: fromCents(account('treasury').fees),
    players: players.count || 0
  };
};

module.exports = {
  needsMigration, fundMaker, listStock, open, check, assertSound, summary,
  get problem() { return problem; }
};
