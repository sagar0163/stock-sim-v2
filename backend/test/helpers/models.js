// The stored records, as the tests look at them (see store.js)
const db = require('../../db');
const User = require('../../models/User');
const Stock = require('../../models/Stock');
const { store, tableStore } = require('./store');

const names = ['Account', 'Bank', 'Benchmark', 'DailyBar', 'Delisting', 'GrowthState', 'LedgerEntry', 'LifecycleState',
  'MarketEvent', 'Order', 'Recharge', 'Snapshot', 'Story', 'Transaction'];
const models = Object.fromEntries(names.map((name) => [name, tableStore(require(`../../models/${name}`))]));

// A version 2 account has a `balance` in dollars and its old holdings, waiting to be converted
const fromOld = ({ balance, portfolio, ...user }) => (balance === undefined
  ? { ...user, portfolio }
  : { ...user, legacyBalance: balance, legacyPortfolio: portfolio, portfolio: [] });
const asOld = ({ legacyBalance, legacyPortfolio, ...user }) => (legacyBalance === undefined
  ? user
  : { ...user, balance: legacyBalance, portfolio: legacyPortfolio });

const players = store({
  all: async () => (await User.find()).map(asOld),
  add: (user) => User.insert(fromOld(user)),
  // Every property, including those the game only ever changes one at a time
  write: (user) => db.transaction(async () => {
    const full = fromOld(user);
    await User.save(full);
    await User.table.save(full);
  }),
  remove: (user) => User.table.delete('id = $1', [user._id])
});

const stocks = tableStore(Stock);
// The same function the market uses, so that a test can watch it
Object.defineProperty(stocks, 'bulkWrite', {
  get: () => Stock.bulkWrite,
  set: (replacement) => { Stock.bulkWrite = replacement; }
});

module.exports = {
  ...models,
  User: { ...players, collection: players },
  Stock: stocks
};
