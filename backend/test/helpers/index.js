// Runs the real app over HTTP against a MongoDB replica set
process.env.JWT_SECRET = 'test-only-secret';
process.env.AUTH_RATE_LIMIT = '1000';
process.env.API_RATE_LIMIT = '100000';
process.env.AUTO_NEWS = 'false';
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
const valuation = require('../../services/valuationService');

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
  await Promise.all([User, Transaction, Snapshot, MarketEvent, Stock].map((model) => model.deleteMany({})));
  const today = new Date().toISOString().slice(0, 10);
  await Stock.insertMany(STOCKS.map(([symbol, name, price, sector]) => ({
    symbol, name, price, sector, previousPrice: price, dayOpen: price, dayDate: today,
    priceHistory: [{ price }, { price }]
  })));
  valuation.clearCache();
};

const start = async (name) => {
  const uri = new URL(BASE_URI);
  uri.pathname = `/stocksim_test_${name}`;
  await mongoose.connect(uri.toString(), { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User, Transaction, Snapshot, MarketEvent, Stock].map((model) => model.init()));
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

const order = (player, side, symbol, quantity, requestId) => request(`/api/portfolio/${side}`, {
  method: 'POST', token: player.token, body: { symbol, quantity, requestId }
});

const setPrice = async (symbol, price) => {
  await Stock.updateOne({ symbol }, { price });
  valuation.clearCache();
};

module.exports = {
  start, stop, resetData, request, register, order, setPrice,
  Stock, User, Transaction, Snapshot, MarketEvent, valuation
};
