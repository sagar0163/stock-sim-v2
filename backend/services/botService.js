// Bots: other traders, so that a quiet market has some life in it. Each is an ordinary
// account with the role 'bot', funded from the bank's vault, and trades through the same
// rules and costs as a player.
//
// They must not be a source of free money. All bots together can only ever hold so little of
// one company that their whole effect on its price is smaller than what a player pays to buy
// and sell straight back. So knowing exactly what the bots hold, or will do, is worth nothing.
const crypto = require('crypto');
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Stock = require('../models/Stock');
const User = require('../models/User');
const ledger = require('./ledger');
const pricing = require('./pricing');
const { executeTrade } = require('./tradeService');
const { BOTS, ECONOMY } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { toCents, fromCents } = require('../utils/money');
const { roundShares } = require('../utils/shares');

// How each kind leans. `buy` is the chance a trade is a purchase when the company is up or
// down on the day. The leanings are weak on purpose: most of what a bot does is chance.
const STYLES = {
  trend: { up: 0.65, down: 0.35 },
  bargain: { up: 0.35, down: 0.65 },
  holder: { up: 0.7, down: 0.7 },
  random: { up: 0.5, down: 0.5 }
};
const styleOf = (username) => username.split('.')[1]?.replace(/\d+$/, '');
const names = () => Array.from({ length: BOTS.count }, (_, i) => {
  const styles = Object.keys(STYLES);
  return `bot.${styles[i % styles.length]}${Math.floor(i / styles.length) + 1}`;
});

// Gives a bot money from the vault, unless that would leave the vault short
const fund = (bot, cents) => exclusive(() => mongoose.connection.transaction(async (session) => {
  const vault = (await Account.findById('bank').session(session).lean())?.cents || 0;
  if (cents <= 0 || vault - cents < toCents(BOTS.vaultKeeps)) return;
  const user = await User.findById(bot._id).session(session);
  await ledger.grant(user, cents, 'grant', session);
  await user.save({ session });
}));

// Creates any bot that is missing
const ensure = async () => {
  const have = new Set((await User.find({ role: 'bot' }, 'username').lean()).map((b) => b.username));
  for (const username of names().filter((n) => !have.has(n))) {
    try {
      const bot = await User.create({
        username, email: `${username}@bots.invalid`, role: 'bot',
        // Nobody signs in as a bot
        password: crypto.randomBytes(32).toString('hex')
      });
      await fund(bot, toCents(BOTS.cash));
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
};

// One bot makes up its mind about one company. Returns the order it placed, or null.
const act = async (bot, random = Math.random) => {
  const stocks = await Stock.find({ ref: { $exists: true } }, 'symbol price changePercent k').lean();
  if (!stocks.length) return null;
  const stock = stocks[Math.floor(random() * stocks.length)];
  const style = STYLES[styleOf(bot.username)] || STYLES.random;
  const holding = bot.portfolio.find((p) => p.symbol === stock.symbol);
  const held = holding?.quantity || 0;

  const size = BOTS.minTrade + random() * (BOTS.maxTrade - BOTS.minTrade);
  let side = random() < (stock.changePercent >= 0 ? style.up : style.down) ? 'buy' : 'sell';
  // The cap is on shares, as what a bot's shares have moved the price (k x shares), so that
  // it holds even after the price has fallen a long way from where the company listed
  const room = ((BOTS.maxHolding * ECONOMY.impactPerDollar) / stock.k - held) * stock.price;
  if (side === 'buy' && room < BOTS.minTrade) side = 'sell';
  if (side === 'sell' && !held) side = 'buy';

  const quantity = side === 'buy'
    ? roundShares(Math.min(size, room, fromCents(bot.cash)) / stock.price)
    : roundShares(Math.min(size / stock.price, held));
  if (!(quantity >= 0.001)) return null;

  try {
    await executeTrade(bot._id, { symbol: stock.symbol, side, quantity });
  } catch (error) {
    // A halted company or too little cash just means no trade this time
    if (!error.status) throw error;
    return null;
  }
  return { symbol: stock.symbol, side, quantity };
};

// A bot that has lost half its money is brought back to where it began
const topUp = async (bot) => {
  const worth = fromCents(bot.cash + bot.portfolio.reduce((sum, p) => sum + p.cost, 0));
  if (worth < BOTS.cash / 2) await fund(bot, toCents(BOTS.cash - worth));
};

// Called once for every tick of the market
const maybeRun = async (random = Math.random) => {
  if (pricing.isLive() || process.env.BOTS === 'false') return null;
  if (await User.countDocuments({ role: 'bot' }) < BOTS.count) await ensure();
  if (random() >= BOTS.actChance) return null;
  const bots = await User.find({ role: 'bot' }).lean();
  if (!bots.length) return null;
  const bot = bots[Math.floor(random() * bots.length)];
  await topUp(bot);
  return act(await User.findById(bot._id).lean(), random);
};

module.exports = { ensure, act, maybeRun, STYLES };
