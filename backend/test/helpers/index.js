// Runs the real app over HTTP against a PostgreSQL server
process.env.GAME_SCALE = process.env.GAME_SCALE || '1';
process.env.JWT_SECRET = 'test-only-secret';
process.env.AUTH_RATE_LIMIT = '1000';
process.env.LOGIN_RATE_LIMIT = '1000';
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
const { Client } = require('pg');
const db = require('../../db');
const createApp = require('../../app');
const models = require('./models');
const valuation = require('../../services/valuationService');
const economy = require('../../services/economyService');
const ledger = require('../../services/ledger');
const Players = require('../../models/User');
const pricing = require('../../services/pricing');

const { Stock, User } = models;

// Emptied between tests
const TABLES = ['users', 'holdings', 'savings', 'shorts', 'loans', 'transactions', 'snapshots', 'market_events', 'stocks',
  'accounts', 'ledger_entries', 'benchmarks', 'daily_bars', 'market_index', 'orders', 'delistings', 'lifecycle_state',
  'recharges', 'stories', 'central_bank', 'banks'];

// Every test file uses its own database, which is deleted afterwards
const BASE_URL = process.env.TEST_DATABASE_URL || db.DEFAULT_URL;
let database;

// Creating and dropping a database is done from the one named in the address
const admin = async (...statements) => {
  const client = new Client({ connectionString: BASE_URL });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
};

// With `true`, nothing can be added to players' history, as if the disk had failed
const breakHistory = async (on) => {
  await db.query('DROP TRIGGER IF EXISTS refuse_history ON transactions');
  if (!on) return;
  await db.query(`CREATE OR REPLACE FUNCTION refuse_history() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'history refused by a test'; END $$`);
  await db.query('CREATE TRIGGER refuse_history BEFORE INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION refuse_history()');
};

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
  await db.query(`TRUNCATE ${TABLES.join(', ')} CASCADE`);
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
  database = `stocksim_test_${name.toLowerCase()}`;
  await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`, `CREATE DATABASE ${database}`);
  const url = new URL(BASE_URL);
  url.pathname = `/${database}`;
  await db.connect(url.toString());
  await resetData();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
};

const stop = async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await db.disconnect();
  await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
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
  await db.transaction(async () => {
    const user = await Players.findById(userId);
    await ledger.grant(user, Math.round(dollars * 100) - user.cash, 'grant');
    await Players.save(user);
  });
  valuation.clearCache();
};

const cashOf = async (userId) => (await User.findById(userId).lean()).cash / 100;

const assertBalanced = async () => assert.deepEqual(await economy.check(), []);

module.exports = {
  start, stop, resetData, request, register, order, setPrice, setCash, cashOf, assertBalanced, breakHistory,
  ...models, valuation, economy
};
