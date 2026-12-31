// A swarm of bot players: ordinary accounts that play through the public API, to make the game
// feel busy and to show up problems. They get the same starting cash and limits as anyone.
//
//   npm run swarm -- --bots 25 --url http://localhost:3490
//
// The server needs REGISTER_RATE_LIMIT of at least the number of bots, and an API_RATE_LIMIT
// above --rate. Stop with Ctrl+C. Accounts are kept in backend/data/swarm.json and used again.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? process.argv[at + 1] : fallback;
};

const BASE = option('url', `http://localhost:${process.env.PORT || 3000}`);
const COUNT = Number(option('bots', 25));
// Requests a minute from the whole swarm
const RATE = Number(option('rate', 240));
const MINUTES = Number(option('minutes', 0));
const FILE = path.join(__dirname, '../data/swarm.json');

// It is a load on the game as much as a crowd in it, so it only plays on this computer
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(BASE).hostname)) {
  console.error('The swarm only runs against a game on this computer');
  process.exit(1);
}

const tally = { requests: 0, done: {}, refused: {}, errors: {} };
const count = (group, key) => { group[key] = (group[key] || 0) + 1; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const between = (low, high) => low + Math.random() * (high - low);
const shares = (n) => Math.floor(n * 1000) / 1000;

// Spaces requests out, so that the whole swarm stays at its rate
let nextSlot = 0;
const call = async (bot, method, route, body) => {
  nextSlot = Math.max(Date.now(), nextSlot + 60000 / RATE);
  await sleep(nextSlot - Date.now());
  tally.requests++;
  const what = `${method} ${route.split('?')[0].replace(/\/[A-Z0-9.-]{1,6}(?=\/|$)/, '/:symbol')}`;
  try {
    const response = await fetch(`${BASE}/api${route}`, {
      method,
      headers: {
        ...(body && { 'Content-Type': 'application/json' }),
        ...(bot?.token && { Authorization: `Bearer ${bot.token}` })
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    });
    const data = await response.json().catch(() => null);
    if (response.ok) return data;
    // A refusal the game explains is part of play; anything else is a fault
    const reason = `${what}: ${response.status} ${data?.message || ''}`.replace(/\$?\d[\d,.]*/g, 'N');
    count(response.status >= 500 && response.status !== 503 ? tally.errors : tally.refused, reason);
  } catch (error) {
    count(tally.errors, `${what}: ${error.message}`);
  }
  return null;
};

const trade = async (bot, side, symbol, quantity) => {
  if (!(quantity >= 0.001)) return;
  if (await call(bot, 'POST', `/portfolio/${side}`, { symbol, quantity, requestId: crypto.randomUUID() })) {
    count(tally.done, side);
  }
};

const stocks = async (bot) => (await call(bot, 'GET', '/stocks?limit=100'))?.stocks || [];
const holdings = async (bot) => call(bot, 'GET', '/portfolio');

const buy = async (bot, choose, part = between(0.1, 0.35)) => {
  const [list, mine] = [await stocks(bot), await holdings(bot)];
  const stock = choose(list.filter((s) => !s.halted));
  if (stock && mine) await trade(bot, 'buy', stock.symbol, shares((mine.balance * part) / stock.price));
};

const sell = async (bot, wanted = () => true) => {
  const mine = await holdings(bot);
  const held = mine?.portfolio.filter(wanted) || [];
  if (held.length) {
    const item = pick(held);
    await trade(bot, 'sell', item.symbol, Math.random() < 0.5 ? item.quantity : shares(item.quantity / 2));
  }
};

const act = (action) => async (bot, what, route, body) => {
  if (await call(bot, 'POST', route, body)) count(tally.done, action || what);
};
const bank = async (bot, action, body) => act(action)(bot, action, `/bank/${action}`, body);

// Most customers go to the best rate, and some go anywhere, so that banks have to compete
const best = (banks, worth) => (Math.random() < 0.7 ? [...banks].sort((a, b) => worth(b) - worth(a))[0] : pick(banks));

const STYLES = {
  // Buys and keeps
  holder: async (bot) => {
    const mine = await holdings(bot);
    if (mine?.balance < 20 || Math.random() < 0.15) return sell(bot);
    return buy(bot, pick, 0.15);
  },

  // Buys what is rising, drops what is falling
  momentum: async (bot) => {
    if (Math.random() < 0.6) {
      return buy(bot, (list) => pick([...list].sort((a, b) => b.changePercent - a.changePercent).slice(0, 5)));
    }
    return sell(bot, (item) => item.pnlPercent < -2 || item.dayChangePercent < 0);
  },

  // Trades on the headlines
  reader: async (bot) => {
    const news = (await call(bot, 'GET', '/market/news'))?.[0];
    if (!news) return;
    if (news.type === 'negative') return sell(bot);
    return buy(bot, (list) => pick(list.filter((s) => news.sectors.includes(s.sector))) || pick(list));
  },

  // Owns a little of everything and never sells
  index: async (bot) => {
    const mine = await holdings(bot);
    if (!mine || mine.balance < 3) return;
    const owned = new Set(mine.portfolio.map((p) => p.symbol));
    const stock = pick((await stocks(bot)).filter((s) => !s.halted && !owned.has(s.symbol)));
    if (stock) await trade(bot, 'buy', stock.symbol, shares(Math.min(5, mine.balance) / stock.price));
  },

  // Collects dividends: holds the sectors that pay most
  dividend: async (bot) => {
    const mine = await holdings(bot);
    if (!mine || mine.balance < 5) return;
    return buy(bot, (list) => pick(list.filter((s) => ['Finance', 'Energy', 'Telecom', 'Utilities'].includes(s.sector))), 0.2);
  },

  // Buys what has fallen most, and takes its gains
  contrarian: async (bot) => {
    const mine = await holdings(bot);
    if (mine?.portfolio.some((p) => p.pnlPercent > 1)) return sell(bot, (item) => item.pnlPercent > 1);
    if (mine?.balance >= 10) return buy(bot, (list) => pick([...list].sort((a, b) => a.changePercent - b.changePercent).slice(0, 5)), 0.2);
  },

  // Keeps money in the banks
  saver: async (bot) => {
    const [offers, mine] = [await call(bot, 'GET', '/bank'), await call(bot, 'GET', '/bank/me')];
    if (!offers || !mine) return;
    if (mine.savings.length && Math.random() < 0.3) {
      const held = pick(mine.savings);
      return bank(bot, 'withdraw', { bank: held.bank, amount: Math.max(0.01, Math.floor(held.amount * 50) / 100) });
    }
    if (mine.cash > 1) await bank(bot, 'deposit', { bank: best(offers.banks, (b) => b.depositRate).id, amount: Math.floor(mine.cash * 25) / 100 });
  },

  // Buys shares, then borrows against them
  borrower: async (bot) => {
    const [offers, mine, own] = [await call(bot, 'GET', '/bank'), await call(bot, 'GET', '/bank/me'), await holdings(bot)];
    if (!offers || !mine || !own) return;
    if (mine.loan) {
      return mine.cash >= 1 ? bank(bot, 'repay', { amount: Math.floor(Math.min(mine.cash, mine.loan.debt) * 100) / 100 }) : sell(bot);
    }
    const lender = best(offers.banks, (b) => -b.loanRate);
    // A bank does not lend against its own shares
    const item = pick(own.portfolio.filter((p) => p.symbol !== lender.symbol));
    if (!item || item.currentValue < 4) return buy(bot, pick, 0.5);
    const amount = Math.floor(item.currentValue * lender.lendsUpToPercent * 0.6) / 100;
    return bank(bot, 'borrow', { bank: lender.id, symbol: item.symbol, quantity: item.quantity, amount });
  },

  // Leaves limit and stop orders waiting
  planner: async (bot) => {
    const orders = await call(bot, 'GET', '/orders');
    if (!orders) return;
    if (orders.open.length > 8) {
      if (await call(bot, 'DELETE', `/orders/${orders.open[0]._id}`)) count(tally.done, 'cancel');
      return;
    }
    const mine = await holdings(bot);
    if (mine?.portfolio.length && Math.random() < 0.4) {
      const item = pick(mine.portfolio);
      return act('stop order')(bot, 'order', '/orders', {
        symbol: item.symbol, side: 'sell', type: 'stop', quantity: item.quantity,
        price: Math.round(item.currentPrice * 97) / 100
      });
    }
    const stock = pick(await stocks(bot));
    if (stock && mine && mine.balance > 1) {
      const price = Math.round(stock.price * between(99.6, 100.6)) / 100;
      return act('limit order')(bot, 'order', '/orders', {
        symbol: stock.symbol, side: 'buy', type: 'limit', quantity: shares((mine.balance * 0.2) / price), price
      });
    }
  }
};

const load = () => {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
};

// Signs in the bot accounts, creating any that are missing
const join = async () => {
  const saved = load();
  const known = saved[BASE] || (saved[BASE] = []);
  const names = Object.keys(STYLES);
  const bots = [];
  for (let i = 0; i < COUNT; i++) {
    const style = names[i % names.length];
    let account = known[i];
    let session = account && await call(null, 'POST', '/auth/login', account);
    if (!session) {
      const tag = crypto.randomBytes(3).toString('hex');
      account = { email: `swarm.${tag}@bots.invalid`, password: crypto.randomBytes(18).toString('base64url') };
      session = await call(null, 'POST', '/auth/register', { ...account, username: `swarm.${style}.${tag}`.slice(0, 20) });
      if (!session) continue;
      known[i] = account;
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(saved), { mode: 0o600 });
    }
    // The name says how this account was made to play
    const played = session.user.username.split('.')[1];
    bots.push({ token: session.token, style: names.find((n) => played && n.startsWith(played)) || style });
  }
  return bots;
};

const report = async () => {
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
  const list = (group) => Object.entries(group).sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([what, n]) => `\n    ${n} x ${what}`).join('') || ' none';
  console.log(`\n${new Date().toLocaleTimeString()}  ${tally.requests} requests, books ${health?.economy || 'unknown'}`);
  console.log(`  done:${list(tally.done)}`);
  console.log(`  refused:${list(tally.refused)}`);
  console.log(`  errors:${list(tally.errors)}`);
};

const main = async () => {
  const bots = await join();
  console.log(`${bots.length} of ${COUNT} bot players are in`);
  if (!bots.length) {
    await report();
    process.exit(1);
  }

  let running = true;
  const stop = () => { running = false; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (MINUTES) setTimeout(stop, MINUTES * 60000).unref();
  const timer = setInterval(report, 60000);

  while (running) {
    const bot = pick(bots);
    await STYLES[bot.style](bot).catch((error) => count(tally.errors, `${bot.style}: ${error.message}`));
  }
  clearInterval(timer);
  await report();
  process.exit(0);
};

main();
