// Bots: other traders, so that a quiet market has some life in it. Each is an ordinary
// account with the role 'bot', funded from the bank's vault, and trades through the same
// rules and costs as a player.
//
// They must not be a source of free money. All bots together can only ever hold so little of
// one company that their whole effect on its price is smaller than what a player pays to buy
// and sell straight back. So knowing exactly what the bots hold, or will do, is worth nothing.
//
// That is also why they may react to news and results. Those move the price in full as they are
// published; all a player can get ahead of is the bots' own buying, which comes to less than
// the player's costs even if every bot fills up on the same company. Shares on order count
// towards the cap, so waiting orders cannot get round it.
//
// A bot that loses most of its money goes bust: it sells what it has, gives the rest back to
// the vault and is replaced some days later. It keeps its place among BOTS.count until its last
// share is sold, so the cap above holds all the while. The news of it comes only after that.
//
// Bots see only what a player is shown: prices, daily history, published results and news.
const crypto = require('crypto');
const db = require('../db');
const Account = require('../models/Account');
const DailyBar = require('../models/DailyBar');
const MarketEvent = require('../models/MarketEvent');
const Order = require('../models/Order');
const Stock = require('../models/Stock');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const ledger = require('./ledger');
const orders = require('./orderService');
const pricing = require('./pricing');
const results = require('./resultsService');
const { executeTrade } = require('./tradeService');
const { BOTS, ECONOMY, MARKET } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { roundMoney, toCents, fromCents } = require('../utils/money');
const { PER_SHARE, roundShares } = require('../utils/shares');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// How each kind trades. It looks at the market `looks` times a day on average, at random
// moments (more often while it holds nothing), and places at most one order each time. It buys companies it `wants` until it has
// `companies` of them, and sells what it `drops`, or what has gained more than `takes` on
// what it paid. One that holds all the companies it means to now and then (`swaps`, a chance on
// each look) sells its weakest, to make room for another. It does not buy back what it sold within a
// day, and all but the traders without a plan sell a company that is in trouble. See `survey` for what it knows of a company.
// `name` and `lesson` are for the news when one goes bust.
const STYLES = {
  // Follows prices that have been rising for days, with a stop-loss under each holding that
  // follows the price up. It takes no gain of its own accord: the stop ends a run.
  trend: {
    looks: 20, companies: 9, stops: true, swaps: 0.05,
    wants: (c) => c.trend > 0.03,
    drops: (c) => c.trend < -0.03,
    name: 'trend follower',
    lesson: 'A price that has been rising can turn at any time, and many small losses add up.'
  },
  // Wants a low price for the profit and no bad results, and often waits for a better price
  bargain: {
    looks: 10, companies: 10, limits: 0.7, takes: 0.08, swaps: 0.1,
    wants: (c) => c.dearness < 0.35 && c.surprise > -0.02,
    drops: (c) => c.dearness > 0.8 || c.surprise < -0.1,
    name: 'bargain hunter',
    lesson: 'A share that looks cheap can still fall a long way.'
  },
  // Buys sound companies and keeps them, whatever the price does
  holder: {
    looks: 5, companies: 12, takes: 0.5,
    wants: (c) => c.surprise > -0.02,
    drops: (c) => c.distressed || c.surprise < -0.15,
    name: 'long-term investor',
    lesson: 'Waiting does not bring every loss back. Spreading money out limits what one company can do to you.'
  },
  // Trades on a whim
  random: {
    looks: 15, companies: 10, limits: 0.3, takes: 0.06, swaps: 0.05,
    wants: () => true,
    drops: (c, random) => random() < 0.01,
    name: 'trader without a plan',
    lesson: 'Every trade costs a little, so trading without a reason loses money over time.'
  },
  // Acts on a headline, hours late and sometimes the wrong way
  news: {
    looks: 25, companies: 9, takes: 0.05, swaps: 0.04,
    wants: (c) => c.news > 0,
    drops: (c) => c.news < 0,
    name: 'news trader',
    lesson: 'By the time you read a headline, the price has already moved.'
  }
};
const styleOf = (bot) => STYLES[bot.username.split('.')[1]?.replace(/\d+$/, '')] || STYLES.random;
const names = () => Array.from({ length: BOTS.count }, (_, i) => {
  const styles = Object.keys(STYLES);
  return `bot.${styles[i % styles.length]}${Math.floor(i / styles.length) + 1}`;
});
const pick = (list, random) => list[Math.floor(random() * list.length)];

// Opens a bot's account with money from the vault, unless that would leave the vault short
const open = async (username) => {
  // Nobody signs in as a bot. Hashed before the queue that all trades wait in.
  const password = await User.hashPassword(crypto.randomBytes(32).toString('hex'));
  await exclusive(() => db.transaction(async () => {
    const cents = toCents(BOTS.cash);
    const vault = (await Account.get('bank'))?.cents || 0;
    if (vault - cents < toCents(BOTS.vaultKeeps)) return;
    // Built anew in each attempt, as the money is added to it
    const bot = await User.insert({ username, email: `${username}@bots.invalid`, role: 'bot', password });
    await ledger.grant(bot, cents, 'grant');
    await User.save(bot);
  }));
};

// Creates any bot that is missing. The place of one that went bust stays empty for a while,
// then goes to a new bot of any kind, under a name that was never used.
const ensure = async (random = Math.random) => {
  const taken = new Set((await User.table.find("username LIKE 'bot.%'", [], { fields: ['username'] })).map((b) => b.username));
  const since = new Date(Date.now() - BOTS.replaceAfterMs);
  const filled = await User.table.count("role = 'bot' AND (gone_at IS NULL OR gone_at > $1)", [since]);
  for (let i = filled; i < BOTS.count; i++) {
    let username = names().find((n) => !taken.has(n));
    const style = pick(Object.keys(STYLES), random);
    for (let n = 1; !username; n++) if (!taken.has(`bot.${style}${n}`)) username = `bot.${style}${n}`;
    taken.add(username);
    try {
      await open(username);
    } catch (error) {
      if (error.code !== '23505') throw error;
    }
  }
};

// One headline a bot has noticed, as the percent it takes it to mean for a company. It is
// between a quarter of an hour and half a day old, and one in five is misread.
const readNews = async (random, now) => {
  const events = await MarketEvent.find('start_time > $1 AND start_time <= $2',
    [new Date(now - 12 * HOUR_MS), new Date(now - (0.25 + random() * 6) * HOUR_MS)],
    { fields: ['title', 'sectors', 'impact', 'moves'], order: 'start_time' });
  const event = pick(events.filter((e) => Math.abs(e.impact) >= 0.5), random);
  const sign = random() < 0.2 ? -1 : 1;
  // A headline that names a company is about that one only
  const named = event?.title.match(/\(([A-Z0-9.-]+)\)/)?.[1];
  return ({ symbol, sector }) => {
    if (!event) return 0;
    const moved = event.moves?.find((m) => (m.symbol ? m.symbol === symbol : m.sector === sector));
    if (event.moves?.length) return sign * (moved?.percent || 0);
    return (named ? named === symbol : event.sectors.includes(sector)) ? sign * event.impact : 0;
  };
};

// What a bot knows of each company, all of it on show to players
const survey = async (random, now = Date.now()) => {
  const stocks = await Stock.find('k > 0', [], { fields: ['symbol', 'sector', 'price', 'k', 'status', 'results'] });
  const [bars, news] = await Promise.all([
    DailyBar.find('date >= $1', [pricing.dayKey(new Date(now - 5 * DAY_MS))], { fields: ['symbol', 'open'], order: 'date DESC' }),
    readNews(random, now)
  ]);
  // Newest first, so the oldest day is the one that stays
  const before = new Map(bars.map((b) => [b.symbol, b.open]));
  const reports = new Map(stocks.map((s) => [s.symbol, results.describe(s, now)]));
  const ratios = [...reports.values()].map((r) => r?.priceToEarnings).filter((ratio) => ratio > 0);

  return stocks.map((stock) => {
    const { priceToEarnings: ratio, past = [] } = reports.get(stock.symbol) || {};
    return {
      ...stock,
      distressed: stock.status === 'distressed',
      // The change over the last few days, as a share of the price
      trend: before.get(stock.symbol) > 0 ? stock.price / before.get(stock.symbol) - 1 : 0,
      // The share of companies that cost less for their profit
      dearness: ratio > 0 ? ratios.filter((r) => r < ratio).length / ratios.length : 0.5,
      // How far the latest profit was from what was expected
      surprise: past.length ? past[0].profit / past[0].expected - 1 : 0,
      news: news(stock)
    };
  });
};

// How many more shares of a company a bot may buy. The cap is on shares, as what a bot's shares
// have moved the price (k x shares), so that it holds even after the price has fallen a long
// way from where the company listed.
const roomFor = ({ k }, held) => (BOTS.maxHolding * ECONOMY.impactPerDollar) / k - held;

const waitingOf = (userId) => Order.find("user_id = $1 AND status = 'open'", [userId], { order: 'created_at, id' });

const cancelOrders = async (bot, { symbol, side } = {}) => {
  for (const order of await waitingOf(bot._id)) {
    if ((!symbol || order.symbol === symbol) && (!side || order.side === side)) await orders.cancel(bot._id, order._id);
  }
};

const sell = async (bot, { symbol }) => {
  const { quantity } = bot.portfolio.find((p) => p.symbol === symbol);
  await executeTrade(bot._id, { symbol, side: 'sell', quantity });
  await cancelOrders(bot, { symbol, side: 'sell' });
  return { symbol, side: 'sell', quantity };
};

const buy = async (bot, companies, waiting, { keep, caution }, random) => {
  // Buying straight back what was just sold would only pay the fees twice
  const sold = new Set((await Transaction.find(`user_id = $1 AND type = 'sell' AND "timestamp" > $2`,
    [bot._id, new Date(Date.now() - DAY_MS)], { fields: ['symbol'] })).map((t) => t.symbol));
  const { limits = 0, companies: most, wants } = styleOf(bot);
  const owned = new Map(bot.portfolio.map((p) => [p.symbol, p.quantity]));
  for (const { symbol, quantity } of waiting) owned.set(symbol, (owned.get(symbol) || 0) + quantity);

  const spare = fromCents(bot.cash) - keep - waiting.reduce((sum, o) => sum + o.price * o.quantity, 0);
  const room = (c) => roomFor(c, owned.get(c.symbol) || 0) * c.price;
  const company = pick(companies.filter((c) => !c.distressed && !sold.has(c.symbol) && (owned.has(c.symbol) || owned.size < most)
    && room(c) >= BOTS.minTrade && wants(c, random)), random);
  const size = Math.min(BOTS.minTrade + random() * (1 - caution) * (BOTS.maxTrade - BOTS.minTrade), spare);
  if (!company || size < BOTS.minTrade) return null;

  const { symbol, price } = company;
  // Rounded down, so that the cap is never passed
  const quantity = Math.floor((Math.min(size, room(company)) / price) * PER_SHARE) / PER_SHARE;
  if (!(quantity >= 0.001)) return null;
  const order = { symbol, side: 'buy', quantity };
  if (random() < limits) {
    await orders.place(bot._id, { ...order, type: 'limit', price: roundMoney(price * (0.995 - random() * 0.015)) });
    return { ...order, type: 'limit' };
  }
  await executeTrade(bot._id, order);
  return order;
};

// Puts a stop-loss under shares that have none, a random distance down and closer with caution,
// and moves one up once the price has left it well behind
const protect = async (botId, companies, caution, random) => {
  const [bot, waiting] = await Promise.all([User.findById(botId), waitingOf(botId)]);
  const stops = waiting.filter((o) => o.side === 'sell');
  const below = (price, distance) => roundMoney(price * (1 - distance * (1 - caution / 2)));
  for (const { symbol, quantity } of bot.portfolio) {
    const price = companies.find((c) => c.symbol === symbol)?.price;
    if (!price) continue;
    const mine = stops.filter((o) => o.symbol === symbol);
    const behind = mine.some((o) => o.price < below(price, 0.09) * 0.98);
    if (behind) await cancelOrders(bot, { symbol, side: 'sell' });
    const covered = behind ? 0 : mine.reduce((sum, o) => sum + o.quantity, 0);
    const bare = roundShares(quantity - covered);
    if (bare < 0.001) continue;
    await orders.place(botId, {
      symbol, side: 'sell', type: 'stop', quantity: bare, price: below(price, behind ? 0.09 : 0.06 + random() * 0.06)
    });
  }
};

// Takes what a bust bot has left back into the vault and ends its account, which stays on
// record. The news names no company and moves no price, and there is nothing left to sell.
const close = (bot) => exclusive(() => db.transaction(async () => {
  const user = await User.findById(bot._id);
  await ledger.grant(user, -user.cash, 'grant');
  user.goneAt = new Date();
  await User.save(user);
  const { name, lesson } = styleOf(bot);
  await MarketEvent.insert({
    title: `A ${name} has gone bust`,
    description: `One of the market's bot traders started with $${BOTS.cash} and lost more than ${Math.round((1 - BOTS.bustBelow) * 100)}% of it. ${lesson}`,
    source: 'auto', endTime: new Date(Date.now() + DAY_MS)
  });
}));

// A bust bot sells one holding each time it looks, and closes once it has none. A company that
// has stopped trading is tried again later.
const windUp = async (bot, held, random) => {
  if (!bot.bustAt) await User.table.updateById(bot._id, { bustAt: new Date() });
  await cancelOrders(bot);
  if (held.length) return sell(bot, pick(held, random));
  await close(bot);
  return null;
};

// One bot looks at the market. Returns the order it placed, or null.
const act = async (bot, random = Math.random) => {
  const style = styleOf(bot);
  const companies = await survey(random);
  // What its shares would sell for now, by company. Less than a cent's worth cannot be sold.
  const values = new Map(companies.map((c) => [
    c.symbol, (bot.portfolio.find((p) => p.symbol === c.symbol)?.quantity || 0) * c.price * (1 - ECONOMY.spread / 2 - ECONOMY.feeRate)
  ]));
  const held = companies.filter((c) => values.get(c.symbol) >= 0.02);
  const worth = fromCents(bot.cash) + [...values.values()].reduce((sum, value) => sum + value, 0);

  // From 0 with all its money to 1 when it is about to go bust. A worried bot buys less at a
  // time, keeps more cash, and gives up sooner on shares that have lost money.
  const caution = Math.max(0, Math.min(1, (1 - worth / BOTS.cash) / (1 - BOTS.bustBelow)));
  const keep = worth * (BOTS.keepCash + caution * (BOTS.keepCashWorried - BOTS.keepCash));
  // What a holding would fetch now, as a multiple of what was paid for it
  const worthOfCost = ({ symbol }) => values.get(symbol) / fromCents(bot.portfolio.find((p) => p.symbol === symbol).cost);
  const hurts = (c) => worthOfCost(c) < 0.5 + 0.4 * caution;
  const pays = (c) => worthOfCost(c) > 1 + style.takes;

  // One with more companies than it should have sells one at a time, and buys nothing meanwhile
  const tooMany = held.length > style.companies;
  const dropped = held.filter((c) => hurts(c) || pays(c) || (c.distressed && style !== STYLES.random) || style.drops(c, random));
  const unwanted = tooMany ? held.filter((c) => !style.wants(c, random)) : [];
  let leaving = pick([dropped, unwanted, tooMany ? held : []].find((list) => list.length) || [], random);
  if (!leaving && held.length === style.companies && random() < (style.swaps || 0)) {
    leaving = held.reduce((weakest, c) => (worthOfCost(c) < worthOfCost(weakest) ? c : weakest));
  }

  try {
    if (bot.bustAt || worth < BOTS.cash * BOTS.bustBelow) return await windUp(bot, held, random);
    // A limit order that has waited two days is given up
    const waiting = [];
    for (const order of (await waitingOf(bot._id)).filter((o) => o.side === 'buy')) {
      if (Date.now() - order.createdAt > 2 * DAY_MS) await orders.cancel(bot._id, order._id);
      else waiting.push(order);
    }
    let placed = null;
    if (leaving) placed = await sell(bot, leaving);
    else if (!tooMany) placed = await buy(bot, companies, waiting, { keep, caution }, random);
    // Not before it is down to its usual number, or one bad day would sell everything at once
    if (style.stops && !tooMany) await protect(bot._id, companies, caution, random);
    return placed;
  } catch (error) {
    // A halted company or too little cash just means no trade this time
    if (!error.status) throw error;
    return null;
  }
};

// Called once for every tick of the market
const maybeRun = async (random = Math.random) => {
  if (pricing.isLive() || process.env.BOTS === 'false') return null;
  const active = "role = 'bot' AND gone_at IS NULL";
  if (await User.table.count(active) < BOTS.count) await ensure(random);
  const bots = await User.table.find(active, [], { fields: ['_id', 'username', 'bustAt'] });
  const chosen = pick(bots, random);
  if (!chosen) return null;
  // One with no shares yet looks more often, so that a new market is not left without trades
  const empty = !(await db.rows('SELECT 1 FROM holdings WHERE user_id = $1 LIMIT 1', [chosen._id])).length;
  const looks = chosen.bustAt ? BOTS.bustLooks : Math.max(styleOf(chosen).looks, empty ? BOTS.emptyLooks : 0);
  if (random() >= (looks * bots.length * MARKET.tickMs) / DAY_MS) return null;
  return act(await User.findById(chosen._id), random);
};

module.exports = { ensure, act, maybeRun, survey, STYLES };
