// Load test: many signed-in players with a live connection each, doing what a player does.
// Makes its own accounts, so point DATABASE_URL at a database that can be thrown away, and
// run it against a server using the same database and JWT_SECRET.
//
//   node scripts/load.js --players 100,500,1000 --seconds 40 --every 20
const db = require('../db');
const User = require('../models/User');
const ledger = require('../services/ledger');
const { generateToken } = require('../middleware/auth');
const { STARTING_BALANCE } = require('../config/game');
const { toCents } = require('../utils/money');

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const URL_ = arg('url', 'http://localhost:3490');
const STAGES = String(arg('players', '100,500,1000')).split(',').map(Number);
const SECONDS = Number(arg('seconds', 40));
// How often each player does something, in seconds. 0 means without pause.
const EVERY = Number(arg('every', 20));
const ONLY = arg('only');
const SYMBOLS = ['AAPL', 'MSFT', 'JPM', 'TSLA', 'NVDA', 'AMZN', 'KO', 'XOM'];
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ACTIONS = [
  [35, 'portfolio', () => ['/api/portfolio']],
  [15, 'market', () => ['/api/stocks?limit=600']],
  [15, 'quote', () => [`/api/stocks/${pick(SYMBOLS)}/quote?side=buy&quantity=0.01`]],
  [10, 'ranks', () => ['/api/leaderboard']],
  [10, 'company', () => [`/api/stocks/${pick(SYMBOLS)}`]],
  [10, 'buy', () => ['/api/portfolio/buy', { symbol: pick(SYMBOLS), quantity: 0.005 }]],
  [5, 'history', () => ['/api/transactions']]
];
const chooseAction = () => {
  if (ONLY) return ACTIONS.find((a) => a[1] === ONLY);
  let n = Math.random() * 100;
  return ACTIONS.find(([weight]) => (n -= weight) < 0) || ACTIONS[0];
};

const prepare = async (count) => {
  // It creates money and accounts, so it refuses any database not named for load testing
  if (!/\/[^/?]*load[^/?]*(\?|$)/.test(process.env.DATABASE_URL || '')) {
    throw new Error('Set DATABASE_URL to a database with "load" in its name');
  }
  await db.connect();
  const have = await User.table.find("username LIKE 'load.%'", [], { fields: ['_id'], tail: `LIMIT ${Number(count)}` });
  const ids = have.map((u) => u._id);
  if (ids.length < count) {
    // A bigger vault than the game has, so that the server is measured and not the money supply
    const extra = toCents(STARTING_BALANCE) * (count - ids.length);
    await ledger.post({
      kind: 'supply', postings: [{ account: 'supply', cents: -extra }, { account: 'bank', cents: extra }]
    });
  }
  for (let i = ids.length; i < count; i++) {
    // Made inside the transaction, so that a repeated attempt does not add the money twice
    const user = await db.transaction(async () => {
      const added = await User.insert({ username: `load.${i}`, email: `load.${i}@example.test`, password: 'not-used-by-this-test' });
      await ledger.grant(added, toCents(STARTING_BALANCE), 'grant');
      return User.save(added);
    });
    ids.push(user._id);
  }
  await db.disconnect();
  return ids.map(generateToken);
};

// Just enough of the Socket.io protocol to receive what a browser receives
const listen = (stats) => new Promise((resolve) => {
  const socket = new WebSocket(`${URL_.replace('http', 'ws')}/socket.io/?EIO=4&transport=websocket`);
  socket.onerror = () => { stats.socketErrors++; resolve(null); };
  socket.onmessage = ({ data }) => {
    if (data[0] === '0') socket.send('40');
    else if (data === '2') socket.send('3');
    else if (data.startsWith('40')) resolve(socket);
    else if (data.startsWith('42["market-update"')) { stats.updates++; stats.bytes += data.length; }
  };
});

const request = async (stats, token) => {
  const [, name, make] = chooseAction();
  const [path, body] = make();
  const started = performance.now();
  try {
    const res = await fetch(URL_ + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    });
    await res.arrayBuffer();
    if (res.status >= 500) stats.errors++;
    else if (res.status >= 400) stats.refused++;
  } catch {
    stats.errors++;
  }
  const ms = performance.now() - started;
  stats.times.push(ms);
  (stats.by[name] ||= []).push(ms);
};

const percentile = (times, p) => {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]) : 0;
};

const main = async () => {
  const tokens = await prepare(Math.max(...STAGES));
  const sockets = [];
  const stats = {};
  const reset = () => Object.assign(stats, { times: [], by: {}, errors: 0, refused: 0, updates: 0, bytes: 0, socketErrors: stats.socketErrors || 0 });
  reset();

  for (const players of STAGES) {
    while (sockets.length < players) {
      const batch = Math.min(100, players - sockets.length);
      sockets.push(...await Promise.all(Array.from({ length: batch }, () => listen(stats))));
    }
    reset();
    const end = Date.now() + SECONDS * 1000;
    await Promise.all(tokens.slice(0, players).map(async (token) => {
      await sleep(Math.random() * EVERY * 1000);
      while (Date.now() < end) {
        await request(stats, token);
        if (EVERY) await sleep(EVERY * 1000 * (0.5 + Math.random()));
      }
    }));
    console.log(JSON.stringify({
      players,
      perSecond: Math.round(stats.times.length / SECONDS),
      p50: percentile(stats.times, 50),
      p95: percentile(stats.times, 95),
      p99: percentile(stats.times, 99),
      errors: stats.errors,
      refused: stats.refused,
      socketErrors: stats.socketErrors,
      updatesPerPlayer: Math.round((stats.updates / players) * 10) / 10,
      mbPerSecond: Math.round((stats.bytes / SECONDS / 1e6) * 10) / 10,
      p95By: Object.fromEntries(Object.entries(stats.by).map(([k, v]) => [k, percentile(v, 95)]))
    }));
  }
  for (const socket of sockets) socket?.close();
};

main().catch((error) => { console.error(error); process.exit(1); });
