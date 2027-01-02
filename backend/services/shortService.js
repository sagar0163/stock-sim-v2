// Short selling: a player borrows shares from the market maker, sells them back to it at once,
// and later buys them again to return them. The player gains if the price has fallen.
//
// The sale's proceeds and half as much again of the player's own money stay locked until then.
// If the price rises too far the shares are bought back for the player. A rise can cost more
// than was put up: the rest is taken from cash, and what cash cannot cover the bank bears.
const db = require('../db');
const Stock = require('../models/Stock');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const ledger = require('./ledger');
const pricing = require('./pricing');
const economy = require('./economyService');
const { loadStock, supplyMaker, movePrice, addFees, tradesMade, findRequest } = require('./tradeService');
const { SHORT, BANKING, GAME_YEAR_DAYS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { roundMoney, toCents, fromCents } = require('../utils/money');

const DAY_MS = 24 * 60 * 60 * 1000;
const dollars = (cents) => `$${fromCents(cents).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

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
const post = (user, stock, side, quantity, terms, requestId) => {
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
  });
};

const record = (user, stock, type, quantity, terms, extra) => ({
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

// Sells borrowed shares. Changes the user object; the caller saves it.
const openShort = async ({ user, symbol, quantity, requestId }) => {
  const made = await tradesMade(user._id);
  if (made < SHORT.unlockTrades) {
    throw new HttpError(403, `Short selling opens after ${SHORT.unlockTrades} trades. You have made ${made}.`);
  }
  if (user.portfolio.some((p) => p.symbol === symbol)) {
    throw new HttpError(400, `Sell your ${symbol} shares before selling it short`);
  }
  if (user.loan?.bank && !user.portfolio.some((p) => p.symbol === user.loan.symbol)) {
    throw new HttpError(400, 'Repay your loan first: the shares behind it are gone');
  }
  const stock = await loadStock(symbol);
  // A company in trouble falls every day, so selling it short would be a sure gain
  if (stock.status === 'distressed') throw new HttpError(400, `${symbol} is in trouble, and its shares cannot be borrowed`);

  const terms = pricing.quote(stock, 'sell', quantity);
  checkPrice(stock, 'sell', terms);
  const margin = Math.ceil(terms.total * SHORT.margin);
  if (user.cash < margin) throw new HttpError(400, `You need ${dollars(margin)} in cash to put up for this`);

  // The same ceiling as on loans: too little to move a price by more than a round trip costs
  const [{ cents: others }] = await db.rows(
    'SELECT coalesce(sum(held - margin), 0) AS cents FROM shorts WHERE symbol = $1', [symbol]
  );
  const mine = user.shorts.find((s) => s.symbol === symbol);
  if ((mine ? mine.held - mine.margin : 0) + terms.total > toCents(BANKING.maxLoan)) {
    throw new HttpError(400, `You can short at most ${dollars(toCents(BANKING.maxLoan))} of one company`);
  }
  if (others + terms.total > toCents(BANKING.maxPerCompany)) {
    const left = Math.max(0, toCents(BANKING.maxPerCompany) - others);
    throw new HttpError(400, `Others have borrowed most of the ${symbol} shares. ${dollars(left)} worth is left`);
  }

  await supplyMaker(stock, 'sell', quantity, terms);
  user.cash -= margin;
  if (mine) {
    mine.quantity = Math.round((mine.quantity + quantity) * 1000) / 1000;
    mine.margin += margin;
    mine.held += margin + terms.total;
  } else {
    user.shorts.push({ symbol, name: stock.name, quantity, margin, held: margin + terms.total, day: pricing.dayKey() });
  }
  await post(user, stock, 'sell', quantity, terms, requestId);
  if (terms.fee) await addFees(terms.fee);
  await movePrice(stock, 'sell', quantity, terms);
  return record(user, stock, 'short', quantity, terms, { requestId });
};

// Buys back the whole of one short. Changes the user object; the caller saves it.
const closeShort = async ({ user, symbol, requestId }) => {
  const short = user.shorts.find((s) => s.symbol === symbol);
  if (!short) throw new HttpError(400, `You are not short of ${symbol}`);
  const stock = await loadStock(symbol);
  const { quantity, margin, held } = short;
  const terms = pricing.quote(stock, 'buy', quantity);
  checkPrice(stock, 'buy', terms);

  await supplyMaker(stock, 'buy', quantity, terms);
  await post(user, stock, 'buy', quantity, terms, requestId);
  if (terms.fee) await addFees(terms.fee);
  user.cash += held - terms.total;
  user.shorts = user.shorts.filter((s) => s.symbol !== symbol);
  // The loss was more than the locked money and the cash together
  if (user.cash < 0) await ledger.grant(user, -user.cash, 'loss');
  await movePrice(stock, 'buy', quantity, terms);
  return record(user, stock, 'cover', quantity, terms, { requestId, realizedPnl: fromCents(held - margin - terms.total) });
};

// One request: everything is saved together or not at all, and a repeat does nothing new
const run = (userId, order, work) => exclusive(async () => {
  const { symbol, requestId } = order;
  if (pricing.isLive()) throw new HttpError(503, 'Short selling is only available in the simulated market');
  let result;
  await db.transaction(async () => {
    if (requestId) {
      const earlier = await findRequest(userId, requestId);
      if (earlier) {
        if (earlier.symbol !== symbol || earlier.type !== order.type) {
          throw new HttpError(409, 'This request id was already used for a different order');
        }
        result = { transaction: earlier, balance: earlier.balanceAfter, replayed: true };
        return;
      }
    }
    economy.assertSound();
    const user = await User.findById(userId);
    if (!user) throw new HttpError(404, 'User not found');
    const done = await work({ user, symbol, quantity: order.quantity, requestId });
    await User.save(user);
    const transaction = await Transaction.insert(done);
    result = { transaction, balance: fromCents(user.cash), replayed: false };
  });
  return result;
});

const open = (userId, { symbol, quantity, requestId }) => run(userId, { symbol, quantity, requestId, type: 'short' }, openShort);
const cover = (userId, { symbol, requestId }) => run(userId, { symbol, requestId, type: 'cover' }, closeShort);

// The charge for the days since it was last taken, out of the locked money
const accrue = (userId, today = pricing.dayKey()) => exclusive(() => db.transaction(async () => {
  economy.assertSound();
  const user = await User.findById(userId);
  for (const short of user.shorts) {
    const days = Math.round((Date.parse(today) - Date.parse(short.day)) / DAY_MS);
    if (days <= 0) continue;
    const stock = await Stock.findOne('symbol = $1', [short.symbol], { fields: ['price'] });
    const due = (toCents(stock.price * short.quantity) * SHORT.feePercent * days) / (100 * GAME_YEAR_DAYS) + short.carry;
    const cents = Math.floor(due);
    short.held -= cents;
    short.carry = due - cents;
    short.day = today;
    await ledger.post({
      kind: 'interest',
      userId: user._id,
      postings: [{ account: String(user._id), cents: -cents }, { account: 'bank', cents }]
    });
  }
  await User.save(user);
}));

// Called for every tick of the market
const maybeRun = async (today = pricing.dayKey()) => {
  if (pricing.isLive()) return;
  // Only those with a day's charge due, or close to being bought back. The margin of 2% covers
  // the spread, fee and price effect that the exact sum below includes.
  const due = await db.rows(
    `SELECT DISTINCT sh.user_id FROM shorts sh LEFT JOIN stocks s ON s.symbol = sh.symbol
     WHERE sh.day <> $1 OR coalesce(s.price, 0) * sh.quantity * 100 * $2 * 1.02 > sh.held`,
    [today, SHORT.callAt]
  );
  if (!due.length) return;
  const users = await User.find('id = ANY($1)', [due.map((r) => r.user_id)]);
  const stocks = await Stock.find('symbol = ANY($1)', [users.flatMap((u) => u.shorts.map((s) => s.symbol))],
    { fields: Stock.withoutHistory });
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
