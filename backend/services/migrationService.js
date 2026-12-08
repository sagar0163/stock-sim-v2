// Converts accounts from version 2, which held dollar balances and no ledger
const mongoose = require('mongoose');
const User = require('../models/User');
const Stock = require('../models/Stock');
const Snapshot = require('../models/Snapshot');
const LedgerEntry = require('../models/LedgerEntry');
const ledger = require('./ledger');
const economy = require('./economyService');
const valuation = require('./valuationService');
const { toCents, fromCents } = require('../utils/money');

// What each old account becomes. Fails on figures that cannot be carried over exactly.
const plan = (users, symbols) => users.map((user) => {
  const fail = (what) => {
    throw new Error(`Account ${user.username} has ${what}. Nothing was changed.`);
  };
  if (!(Number.isFinite(user.balance) && user.balance >= 0)) fail(`an invalid balance (${user.balance})`);

  let cash = toCents(user.balance);
  const holdings = new Map();
  const paidOut = [];
  for (const item of user.portfolio || []) {
    if (!(Number.isSafeInteger(item.quantity) && item.quantity > 0)) fail(`an invalid quantity of ${item.symbol}`);
    if (!(Number.isFinite(item.avgPrice) && item.avgPrice >= 0)) fail(`an invalid price for ${item.symbol}`);
    const cost = toCents(item.avgPrice * item.quantity);
    // Shares of a company that is no longer listed could never be sold, so they are paid out
    if (!symbols.has(item.symbol)) {
      cash += cost;
      paidOut.push({ symbol: item.symbol, cents: cost });
      continue;
    }
    const earlier = holdings.get(item.symbol) || { symbol: item.symbol, name: item.name, quantity: 0, cost: 0 };
    holdings.set(item.symbol, { ...earlier, quantity: earlier.quantity + item.quantity, cost: earlier.cost + cost });
  }
  return { _id: user._id, username: user.username, cash, portfolio: [...holdings.values()], paidOut };
});

const readOld = async (session = null) => {
  const users = await User.collection.find({ balance: { $exists: true } }, session ? { session } : {}).toArray();
  const stocks = await Stock.find({}, 'symbol price').session(session).lean();
  return { accounts: plan(users, new Set(stocks.map((s) => s.symbol))), stocks };
};

const report = ({ accounts, stocks }) => ({
  players: accounts.length,
  stocks: stocks.length,
  cash: fromCents(accounts.reduce((sum, a) => sum + a.cash, 0)),
  holdings: accounts.reduce((sum, a) => sum + a.portfolio.length, 0),
  paidOut: accounts.flatMap((a) => a.paidOut.map((p) => ({ username: a.username, symbol: p.symbol, amount: fromCents(p.cents) })))
});

// Converts everything in one database transaction, or nothing. Run with the server stopped.
// Returns a summary, or null when there is nothing to convert.
const migrate = async ({ dryRun = false } = {}) => {
  if (!(await economy.needsMigration())) return null;
  if (await LedgerEntry.exists({})) {
    throw new Error('A ledger exists beside unconverted accounts. Restore the backup and convert with the server stopped.');
  }
  if (dryRun) return report(await readOld());

  let result;
  await mongoose.connection.transaction(async (session) => {
    const old = await readOld(session);
    await economy.ensureBank(session);
    await economy.fundMaker(session);

    const held = new Map();
    for (const account of old.accounts) {
      await User.collection.updateOne(
        { _id: account._id },
        { $set: { cash: account.cash, portfolio: account.portfolio }, $unset: { balance: '' } },
        { session }
      );
      await ledger.post({
        kind: 'convert',
        userId: account._id,
        postings: [
          { account: 'bank', cents: -account.cash },
          { account: String(account._id), cents: account.cash }
        ]
      }, session);
      for (const { symbol, quantity } of account.portfolio) {
        if (!held.has(symbol)) held.set(symbol, []);
        held.get(symbol).push({ userId: account._id, shares: quantity });
      }
    }
    for (const stock of old.stocks) await economy.listStock(stock, session, held.get(stock.symbol));
    // Values are now measured differently, so the daily and weekly tables start again
    await Snapshot.deleteMany({ date: { $gte: valuation.weekStartKey() } }, { session });
    result = report(old);
  });

  const problems = await economy.check();
  if (problems.length) throw new Error(`Converted, but the check failed: ${problems.join('; ')}`);
  await valuation.recordSnapshots();
  return result;
};

module.exports = { migrate };
