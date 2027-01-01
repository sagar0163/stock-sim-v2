// Short selling: a player borrows shares from the market maker, sells them back to it at once,
// and later buys them again to return them. The player gains if the price has fallen.
//
// The sale's proceeds and half as much again of the player's own money stay locked until then.
// If the price rises too far the shares are bought back for the player. A rise can cost more
// than was put up: the rest is taken from cash, and what cash cannot cover the bank bears.
const mongoose = require('mongoose');
const Stock = require('../models/Stock');
const User = require('../models/User');
const Account = require('../models/Account');
const Transaction = require('../models/Transaction');
const ledger = require('./ledger');
const pricing = require('./pricing');
const economy = require('./economyService');
const { loadStock, supplyMaker, movePrice } = require('./tradeService');
const { SHORT, BANKING, ECONOMY, GAME_YEAR_DAYS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { roundMoney, toCents, fromCents } = require('../utils/money');

const DAY_MS = 24 * 60 * 60 * 1000;
const dollars = (cents) => `$${fromCents(cents).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

const tradesMade = (userId, session) =>
  Transaction.countDocuments({ userId, type: { $in: ['buy', 'sell'] } }).session(session || null);

// Refuses an order that cannot go through at today's prices
const checkPrice = (stock, side, terms) => {
  if (!pricing.isListed(stock)) throw new HttpError(503, 'This stock is not open for trading yet');
  if (pricing.isHalted(stock)) {
    throw new HttpError(409, `${stock.symbol} reached today's price limit, so trading in it stops until tomorrow`);
  }
  if (terms.gross < 1) throw new HttpError(400, 'This order is worth less than one cent. Try more shares.');
  const { upper, lower } = pricing.limits(pricing.openOf(stock));
  const after = pricing.priceOf(terms.midAfter);
  if (side === 'buy' ? after > upper : after < lower) {
    throw new HttpError(409, `This order would move ${stock.symbol} past today's price limit. Try fewer shares.`);
  }
};

// The shares and money of one side of a short, as the ledger records them
const post = (user, stock, side, quantity, terms, requestId, session) => {
  const direction = side === 'buy' ? 1 : -1;
  return ledger.post({
    kind: 'trade',
    userId: user._id,
    requestId,
    postings: [
      { account: String(user._id), cents: -direction * terms.total, symbol: stock.symbol, shares: direction * quantity },
      { account: 'maker', cents: direction * terms.gross, symbol: stock.symbol, shares: -direction * quantity },
      { account: 'bank', cents: terms.fee }
    ]
  }, session);
};

const record = (user, stock, type, quantity, terms, extra) => new Transaction({
  userId: user._id,
  symbol: stock.symbol,
  name: stock.name,
  type,
  quantity,
  price: roundMoney(fromCents(terms.gross) / quantity),
  fee: fromCents(terms.fee),
  total: fromCents(terms.total),
  balanceAfter: fromCents(user.cash),
  ...extra
});

// Sells borrowed shares. Changes the user document; the caller saves it.
const openShort = async ({ user, symbol, quantity, requestId, session }) => {
  const made = await tradesMade(user._id, session);
  if (made < SHORT.unlockTrades) {
    throw new HttpError(403, `Short selling opens after ${SHORT.unlockTrades} trades. You have made ${made}.`);
  }
  if (user.portfolio.some((p) => p.symbol === symbol)) {
    throw new HttpError(400, `Sell your ${symbol} shares before selling it short`);
  }
  if (user.loan?.bank && !user.portfolio.some((p) => p.symbol === user.loan.symbol)) {
    throw new HttpError(400, 'Repay your loan first: the shares behind it are gone');
  }
  const stock = await loadStock(symbol, session);
  // A company in trouble falls every day, so selling it short would be a sure gain
  if (stock.status === 'distressed') throw new HttpError(400, `${symbol} is in trouble, and its shares cannot be borrowed`);

  const terms = pricing.quote(stock, 'sell', quantity);
  checkPrice(stock, 'sell', terms);
  const margin = Math.ceil(terms.total * SHORT.margin);
  if (user.cash < margin) throw new HttpError(400, `You need ${dollars(margin)} in cash to put up for this`);

  // The same ceiling as on loans: too little to move a price by more than a round trip costs
  const others = (await User.aggregate([
    { $unwind: '$shorts' }, { $match: { 'shorts.symbol': symbol } },
    { $group: { _id: null, cents: { $sum: { $subtract: ['$shorts.held', '$shorts.margin'] } } } }
  ]).session(session))[0]?.cents || 0;
  const mine = user.shorts.find((s) => s.symbol === symbol);
  if ((mine ? mine.held - mine.margin : 0) + terms.total > toCents(ECONOMY.positionLimit)) {
    throw new HttpError(400, `You can short at most ${dollars(toCents(ECONOMY.positionLimit))} of one company`);
  }
  if (others + terms.total > toCents(BANKING.maxPerCompany)) {
    throw new HttpError(400, `No more ${symbol} shares can be borrowed for now`);
  }

  await supplyMaker(stock, 'sell', quantity, terms, session);
  user.cash -= margin;
  if (mine) {
    mine.quantity = Math.round((mine.quantity + quantity) * 1000) / 1000;
    mine.margin += margin;
    mine.held += margin + terms.total;
  } else {
    user.shorts.push({ symbol, name: stock.name, quantity, margin, held: margin + terms.total, day: pricing.dayKey() });
  }
  await post(user, stock, 'sell', quantity, terms, requestId, session);
  if (terms.fee) await Account.updateOne({ _id: 'bank' }, { $inc: { fees: terms.fee } }, { session });
  await movePrice(stock, 'sell', quantity, terms, session);
  return record(user, stock, 'short', quantity, terms, { requestId });
};

// Buys back the whole of one short. Changes the user document; the caller saves it.
const closeShort = async ({ user, symbol, requestId, session }) => {
  const short = user.shorts.find((s) => s.symbol === symbol);
  if (!short) throw new HttpError(400, `You are not short of ${symbol}`);
  const stock = await loadStock(symbol, session);
  const { quantity, margin, held } = short;
  const terms = pricing.quote(stock, 'buy', quantity);
  checkPrice(stock, 'buy', terms);

  await supplyMaker(stock, 'buy', quantity, terms, session);
  await post(user, stock, 'buy', quantity, terms, requestId, session);
  if (terms.fee) await Account.updateOne({ _id: 'bank' }, { $inc: { fees: terms.fee } }, { session });
  user.cash += held - terms.total;
  user.shorts = user.shorts.filter((s) => s.symbol !== symbol);
  // The loss was more than the locked money and the cash together
  if (user.cash < 0) await ledger.grant(user, -user.cash, 'loss', session);
  await movePrice(stock, 'buy', quantity, terms, session);
  return record(user, stock, 'cover', quantity, terms, { requestId, realizedPnl: fromCents(held - margin - terms.total) });
};

// One request: everything is saved together or not at all, and a repeat does nothing new
const run = (userId, order, work) => exclusive(async () => {
  const { symbol, requestId } = order;
  if (pricing.isLive()) throw new HttpError(503, 'Short selling is only available in the simulated market');
  let result;
  await mongoose.connection.transaction(async (session) => {
    if (requestId) {
      const earlier = await Transaction.findOne({ userId, requestId }).session(session);
      if (earlier) {
        if (earlier.symbol !== symbol || earlier.type !== order.type) {
          throw new HttpError(409, 'This request id was already used for a different order');
        }
        result = { transaction: earlier, balance: earlier.balanceAfter, replayed: true };
        return;
      }
    }
    economy.assertSound();
    const user = await User.findById(userId).session(session);
    if (!user) throw new HttpError(404, 'User not found');
    const transaction = await work({ user, symbol, quantity: order.quantity, requestId, session });
    await user.save({ session });
    await transaction.save({ session });
    result = { transaction, balance: fromCents(user.cash), replayed: false };
  });
  return result;
});

const open = (userId, { symbol, quantity, requestId }) => run(userId, { symbol, quantity, requestId, type: 'short' }, openShort);
const cover = (userId, { symbol, requestId }) => run(userId, { symbol, requestId, type: 'cover' }, closeShort);

// The charge for the days since it was last taken, out of the locked money
const accrue = (userId, today = pricing.dayKey()) => exclusive(() => mongoose.connection.transaction(async (session) => {
  economy.assertSound();
  const user = await User.findById(userId).session(session);
  for (const short of user.shorts) {
    const days = Math.round((Date.parse(today) - Date.parse(short.day)) / DAY_MS);
    if (days <= 0) continue;
    const stock = await Stock.findOne({ symbol: short.symbol }, 'price').session(session).lean();
    const due = (toCents(stock.price * short.quantity) * SHORT.feePercent * days) / (100 * GAME_YEAR_DAYS) + short.carry;
    const cents = Math.floor(due);
    short.held -= cents;
    short.carry = due - cents;
    short.day = today;
    await ledger.post({
      kind: 'interest',
      userId: user._id,
      postings: [{ account: String(user._id), cents: -cents }, { account: 'bank', cents }]
    }, session);
  }
  await user.save({ session });
}));

// Called for every tick of the market
const maybeRun = async (today = pricing.dayKey()) => {
  if (pricing.isLive()) return;
  const users = await User.find({ 'shorts.0': { $exists: true } }, 'shorts').lean();
  if (!users.length) return;
  const stocks = await Stock.find({ symbol: { $in: users.flatMap((u) => u.shorts.map((s) => s.symbol)) } }, '-priceHistory').lean();
  const bySymbol = new Map(stocks.map((s) => [s.symbol, s]));

  for (const user of users) {
    // One account that cannot be dealt with must not stop the others
    try {
      if (user.shorts.some((s) => s.day !== today)) await accrue(user._id, today);
      for (const short of user.shorts) {
        const stock = bySymbol.get(short.symbol);
        if (!stock || pricing.quote(stock, 'buy', short.quantity).total * SHORT.callAt <= short.held) continue;
        // A stopped price passes, so this is tried again on a later tick
        if (!pricing.isHalted(stock)) await cover(user._id, { symbol: short.symbol });
      }
    } catch (error) {
      if (!error.status) console.error(`Error on the short positions of ${user._id}:`, error.message);
    }
  }
};

module.exports = { open, cover, closeShort, accrue, maybeRun, tradesMade };
