// Runs the real app over HTTP against a MongoDB replica set
process.env.GAME_SCALE = process.env.GAME_SCALE || '1';
process.env.JWT_SECRET = 'test-only-secret';
process.env.AUTH_RATE_LIMIT = '1000';
process.env.REGISTER_RATE_LIMIT = '1000';
process.env.ALLOW_TEST_PAYMENTS = 'true';
process.env.API_RATE_LIMIT = '100000';
process.env.AUTO_NEWS = 'false';
process.env.LIFECYCLE = 'false';
process.env.GROWTH = 'false';
process.env.BOTS = 'false';
process.env.STORIES = 'false';
process.env.DIVIDENDS = 'false';
process.env.RESULTS = 'false';
// Yearly rates are checked against a plain year
process.env.GAME_YEAR_DAYS = '365';
delete process.env.FINNHUB_API_KEY;
delete process.env.CORS_ORIGINS;

const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const createApp = require('../../app');
const Stock = require('../../models/Stock');
const User = require('../../models/User');
const Transaction = require('../../models/Transaction');
const Snapshot = require('../../models/Snapshot');
const MarketEvent = require('../../models/MarketEvent');
const Account = require('../../models/Account');
const LedgerEntry = require('../../models/LedgerEntry');
const Benchmark = require('../../models/Benchmark');
const DailyBar = require('../../models/DailyBar');
const Order = require('../../models/Order');
const Delisting = require('../../models/Delisting');
const LifecycleState = require('../../models/LifecycleState');
const MarketIndex = require('../../models/MarketIndex');
const Recharge = require('../../models/Recharge');
const Story = require('../../models/Story');
const CentralBank = require('../../models/CentralBank');
const Bank = require('../../models/Bank');
const valuation = require('../../services/valuationService');
const economy = require('../../services/economyService');
const ledger = require('../../services/ledger');
const pricing = require('../../services/pricing');

const MODELS = [User, Transaction, Snapshot, MarketEvent, Stock, Account, LedgerEntry, Benchmark, DailyBar, MarketIndex, Order, Delisting, LifecycleState, Recharge, Story, CentralBank, Bank];

// Every test file uses its own database, which is deleted afterwards
const BASE_URI = process.env.MONGODB_TEST_URI || 'mongodb://localhost:27017/?directConnection=true';

const STOCKS = [
  ['AAPL', 'Apple Inc.', 100, 'Technology'],
  ['MSFT', 'Microsoft (Test)', 200, 'Technology'],
  ['JPM', 'JPMorgan Chase', 50, 'Finance'],
  ['XOM', 'Exxon Mobil', 80, 'Energy'],
  ['PFE', 'Pfizer', 25.55, 'Healthcare'],
  ['VZ', 'Verizon', 40, 'Telecom']
];

let server;
let base;
let counter = 0;

const resetData = async () => {
  await Promise.all(MODELS.map((model) => model.deleteMany({})));
  const today = new Date().toISOString().slice(0, 10);
  await Stock.insertMany(STOCKS.map(([symbol, name, price, sector]) => ({
    symbol, name, price, sector, previousPrice: price, dayOpen: price, dayDate: today,
    priceHistory: [{ price }, { price }]
  })));
  await economy.open();
  await economy.check();
  valuation.clearCache();
};

const start = async (name) => {
  const uri = new URL(BASE_URI);
  uri.pathname = `/stocksim_test_${name}`;
  await mongoose.connect(uri.toString(), { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all(MODELS.map((model) => model.init()));
  await resetData();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
};

const stop = async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
};

const request = async (path, { method = 'GET', body, token, headers, raw } = {}) => {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...((body !== undefined || raw !== undefined) && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
      ...headers
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
  });
  const text = await response.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: data, headers: response.headers };
};

const register = async (overrides = {}) => {
  counter += 1;
  const body = {
    username: `player${counter}`, email: `player${counter}@example.test`,
    password: 'test-password-1', ...overrides
  };
  const response = await request('/api/auth/register', { method: 'POST', body });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return { ...response.body, credentials: body, id: response.body.user.id };
};

const order = (player, side, symbol, quantity, requestId, worstTotal) => request(`/api/portfolio/${side}`, {
  method: 'POST', token: player.token, body: { symbol, quantity, requestId, worstTotal }
});

// Moves a stock to a price, as if its day had opened there unless another opening is given
const setPrice = async (symbol, price, { dayOpen = price } = {}) => {
  const stock = await Stock.findOne({ symbol }).lean();
  const ref = pricing.refFor(price, stock.k, pricing.netSold(stock));
  await Stock.updateOne({ symbol }, { price, ref, dayOpen });
  valuation.clearCache();
};

// Gives or takes cash through the ledger, so that the accounts still balance
const setCash = async (userId, dollars) => {
  await mongoose.connection.transaction(async (session) => {
    const user = await User.findById(userId).session(session);
    await ledger.grant(user, Math.round(dollars * 100) - user.cash, 'grant', session);
    await user.save({ session });
  });
  valuation.clearCache();
};

const cashOf = async (userId) => (await User.findById(userId).lean()).cash / 100;

const assertBalanced = async () => assert.deepEqual(await economy.check(), []);

module.exports = {
  start, stop, resetData, request, register, order, setPrice, setCash, cashOf, assertBalanced,
  Stock, User, Transaction, Snapshot, MarketEvent, Account, LedgerEntry, Order, Delisting, LifecycleState, Recharge, valuation, economy
};
