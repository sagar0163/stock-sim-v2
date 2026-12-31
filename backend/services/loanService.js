// Saving with and borrowing from the commercial banks.
//
// A deposit moves cash to the bank and earns interest. A loan moves the bank's cash to the
// player against shares, which cannot be sold until it is repaid. Money only ever moves
// between accounts: interest owed on a loan is added to the debt and paid when repaying.
const mongoose = require('mongoose');
const Bank = require('../models/Bank');
const Account = require('../models/Account');
const DailyBar = require('../models/DailyBar');
const Order = require('../models/Order');
const Stock = require('../models/Stock');
const User = require('../models/User');
const ledger = require('./ledger');
const banks = require('./bankService');
const economy = require('./economyService');
const policy = require('./policyService');
const pricing = require('./pricing');
const { executeTrade } = require('./tradeService');
const { BANKING, CENTRAL_BANK, GAME_YEAR_DAYS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');
const { roundShares } = require('../utils/shares');

const dollars = (cents) => `$${fromCents(cents).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

// One change to a player's money, alone and in one database transaction
const change = (userId, work) => exclusive(async () => {
  let result;
  await mongoose.connection.transaction(async (session) => {
    economy.assertSound();
    const user = await User.findById(userId).session(session);
    if (!user) throw new HttpError(404, 'User not found');
    result = await work(user, session);
    await user.save({ session });
  });
  return result;
});

const findBank = async (id, session) => {
  const bank = await Bank.findOne({ _id: id, failedAt: null }).session(session).lean();
  if (!bank) throw new HttpError(404, 'Bank not found');
  return bank;
};

// Cash from the player to the bank, or back when `cents` is negative
const move = async (user, bankId, cents, kind, session) => {
  user.cash -= cents;
  await ledger.post({
    kind,
    userId: user._id,
    postings: [{ account: String(user._id), cents: -cents }, { account: banks.accountOf(bankId), cents }]
  }, session);
};

const savedWith = (user, bankId) => user.savings.find((s) => s.bank === bankId);

const deposit = (userId, bankId, cents) => change(userId, async (user, session) => {
  await findBank(bankId, session);
  if (user.cash < cents) throw new HttpError(400, 'Insufficient funds');
  await move(user, bankId, cents, 'deposit', session);
  const held = savedWith(user, bankId);
  if (held) held.cents += cents;
  // Interest starts after a full day, so nothing has counted yet
  else user.savings.push({ bank: bankId, cents, settled: 0, day: pricing.dayKey() });
});

const withdraw = (userId, bankId, cents) => change(userId, async (user, session) => {
  const held = savedWith(user, bankId);
  if (!held || held.cents < cents) throw new HttpError(400, 'You do not have that much saved there');
  await banks.cover(bankId, cents, session);
  await move(user, bankId, -cents, 'withdraw', session);
  held.cents -= cents;
  held.settled = Math.min(held.settled, held.cents);
  if (!held.cents) user.savings.pull(held);
});

// The price a loan is judged on: the lowest of now, lately and the last close, so that a
// price pushed up for a moment does not raise what can be borrowed
const collateralPrice = async (symbol, session) => {
  const stock = await Stock.findOne({ symbol }, 'price priceHistory').session(session).lean();
  const recent = stock.priceHistory.map((p) => p.price);
  const close = (await DailyBar.findOne({ symbol, date: { $lt: pricing.dayKey() } }, 'close')
    .sort({ date: -1 }).session(session).lean())?.close;
  const average = recent.length ? recent.reduce((sum, p) => sum + p, 0) / recent.length : stock.price;
  return Math.min(stock.price, average, close || stock.price);
};

const borrow = (userId, { bank: bankId, symbol, quantity, cents }) => change(userId, async (user, session) => {
  const bank = await findBank(bankId, session);
  if (user.loan?.bank) throw new HttpError(400, 'Repay your present loan first');
  if (symbol === bank.symbol) throw new HttpError(400, 'A bank does not lend against its own shares');
  const stock = await Stock.findOne({ symbol }, 'ref status listedAt').session(session).lean();
  if (!stock?.ref) throw new HttpError(404, 'Stock not found');
  if (stock.status === 'distressed') throw new HttpError(400, `${symbol} is in trouble, and no bank lends against it`);
  if (bank.style === 'picky' && stock.listedAt) throw new HttpError(400, `${bank.name} only lends against long-standing companies`);

  const held = user.portfolio.find((p) => p.symbol === symbol)?.quantity || 0;
  const waiting = (await Order.find({ userId: user._id, symbol, side: 'sell', status: 'open' }, 'quantity')
    .session(session).lean()).reduce((sum, o) => sum + o.quantity, 0);
  if (quantity > roundShares(held - waiting)) throw new HttpError(400, 'You do not have that many shares free to pledge');

  if (cents < toCents(BANKING.minLoan)) throw new HttpError(400, `The smallest loan is ${dollars(toCents(BANKING.minLoan))}`);
  const value = toCents(await collateralPrice(symbol, session) * quantity);
  const most = Math.min(Math.floor(value * bank.lendsUpTo), toCents(BANKING.maxLoan));
  if (cents > most) throw new HttpError(400, `${bank.name} will lend at most ${dollars(most)} against these shares`);

  // All loans against one company together stay small, so that borrowed money cannot lift
  // its price far enough to matter
  const owed = (await User.aggregate([
    { $match: { 'loan.symbol': symbol } }, { $group: { _id: null, cents: { $sum: '$loan.cents' } } }
  ]).session(session))[0]?.cents || 0;
  if (owed + cents > toCents(BANKING.maxPerCompany)) {
    throw new HttpError(400, `The banks have lent all they will against ${symbol} for now`);
  }

  // The bank keeps a share of what is saved with it
  const saved = (await User.aggregate([
    { $unwind: '$savings' }, { $match: { 'savings.bank': bankId } }, { $group: { _id: null, cents: { $sum: '$savings.cents' } } }
  ]).session(session))[0]?.cents || 0;
  const vault = (await Account.findById(banks.accountOf(bankId)).session(session).lean())?.cents || 0;
  if (vault - cents < Math.ceil((saved * CENTRAL_BANK.reservePercent) / 100)) {
    throw new HttpError(503, `${bank.name} has nothing left to lend just now`);
  }

  await move(user, bankId, -cents, 'loan', session);
  // The first day's interest is charged at once, so that a loan cannot be had for free
  const { rate } = await policy.current();
  const interest = Math.ceil((cents * (rate + bank.loanMargin)) / (100 * GAME_YEAR_DAYS));
  user.loan = { bank: bankId, symbol, quantity, cents: cents + interest, day: pricing.dayKey() };
});

// Pays `cents` of the debt from the player's cash, and ends the loan when nothing is owed
const payOff = async (user, cents, session) => {
  const bankId = user.loan.bank;
  await move(user, bankId, cents, 'repay', session);
  user.loan.cents -= cents;
  if (user.loan.cents <= 0) user.loan = undefined;
};

const repay = (userId, cents) => change(userId, async (user, session) => {
  if (!user.loan?.bank) throw new HttpError(400, 'You have no loan');
  const amount = Math.min(cents, user.loan.cents);
  if (user.cash < amount) throw new HttpError(400, 'Insufficient funds');
  await payOff(user, amount, session);
});

// Called when a player starts again: savings come back as cash and the debt is written off
const close = async (user, session) => {
  for (const held of [...user.savings]) {
    const vault = (await Account.findById(banks.accountOf(held.bank)).session(session).lean())?.cents || 0;
    const back = Math.min(held.cents, vault);
    if (back) await move(user, held.bank, -back, 'withdraw', session);
  }
  user.savings = [];
  user.loan = undefined;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const daysSince = (day, today) => Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS);

// A day's interest, or several if the game was not running. Deposit interest is paid on what
// was already there a day ago; fractions of a cent are carried to the next day.
const accrue = (userId, today = pricing.dayKey()) => change(userId, async (user, session) => {
  const { rate } = await policy.current();
  for (const held of user.savings) {
    const days = daysSince(held.day, today);
    if (days <= 0) continue;
    const { depositMargin } = await Bank.findById(held.bank).session(session).lean();
    const due = (Math.min(held.cents, held.settled) * Math.max(0, rate - depositMargin) * days) / (100 * GAME_YEAR_DAYS) + held.carry;
    const whole = Math.floor(due);
    const vault = (await Account.findById(banks.accountOf(held.bank)).session(session).lean())?.cents || 0;
    const paid = Math.min(whole, vault);
    if (paid) await move(user, held.bank, -paid, 'interest', session);
    held.carry = due - paid;
    held.settled = held.cents;
    held.day = today;
  }
  const { loan } = user;
  if (loan?.bank) {
    const days = daysSince(loan.day, today);
    if (days > 0) {
      const { loanMargin } = await Bank.findById(loan.bank).session(session).lean();
      const due = (loan.cents * (rate + loanMargin) * days) / (100 * GAME_YEAR_DAYS) + loan.carry;
      loan.cents += Math.floor(due);
      loan.carry = due - Math.floor(due);
      loan.day = today;
    }
  }
});

// What the pledged shares are worth at the present price, in cents
const pledgedValue = async (user) => {
  const stock = await Stock.findOne({ symbol: user.loan.symbol }, 'price').lean();
  const held = user.portfolio.find((p) => p.symbol === user.loan.symbol)?.quantity || 0;
  const quantity = Math.min(held, user.loan.quantity);
  return { quantity, price: stock?.price || 0, cents: toCents((stock?.price || 0) * quantity) };
};

// Warns a borrower whose shares have fallen too far, and after the grace time sells enough
// of them to bring the loan back to a safe size
const checkMargin = async (userId, now = new Date()) => {
  const user = await User.findById(userId).lean();
  if (!user?.loan?.bank) return null;
  const { cents: debt, warnedAt } = user.loan;
  const value = await pledgedValue(user);

  // Nothing left to sell: the debt is collected from cash, and from savings if that is short
  if (!value.cents) {
    await change(userId, async (u, session) => {
      for (const held of [...u.savings]) {
        const short = Math.max(0, u.loan.cents - u.cash);
        const vault = (await Account.findById(banks.accountOf(held.bank)).session(session).lean())?.cents || 0;
        const taken = Math.min(short, held.cents, vault);
        if (!taken) continue;
        await move(u, held.bank, -taken, 'withdraw', session);
        held.cents -= taken;
        held.settled = Math.min(held.settled, held.cents);
        if (!held.cents) u.savings.pull(held);
      }
      const amount = Math.min(u.cash, u.loan.cents);
      if (amount > 0) await payOff(u, amount, session);
    });
    return 'collected';
  }
  if (debt <= value.cents * BANKING.warnAt) {
    if (warnedAt) await User.updateOne({ _id: userId, 'loan.bank': { $exists: true } }, { $unset: { 'loan.warnedAt': 1 } });
    return 'safe';
  }
  if (!warnedAt) {
    await User.updateOne({ _id: userId, 'loan.bank': { $exists: true } }, { 'loan.warnedAt': now });
    return 'warned';
  }
  if (now - warnedAt < BANKING.graceMs) return 'warned';

  const target = BANKING.restoreTo;
  const wanted = (fromCents(debt) - target * fromCents(value.cents)) / (value.price * (1 - target));
  const quantity = Math.min(value.quantity, roundShares(Math.ceil(wanted * 1000) / 1000));
  try {
    await executeTrade(userId, {
      symbol: user.loan.symbol,
      side: 'sell',
      quantity,
      forced: true,
      // The proceeds go to the bank in the same database transaction as the sale
      onFill: async (session, transaction) => {
        const seller = await User.findById(userId).session(session);
        seller.loan.quantity = Math.max(0, roundShares(seller.loan.quantity - quantity));
        seller.loan.warnedAt = undefined;
        await payOff(seller, Math.min(toCents(transaction.total), seller.loan.cents, seller.cash), session);
        await seller.save({ session });
      }
    });
  } catch (error) {
    // A stopped price passes, so the sale is tried again later
    if (!error.status) throw error;
    return 'waiting';
  }
  return 'sold';
};

// Called for every tick of the market
const maybeRun = async () => {
  await banks.settle().catch((error) => console.error('Error settling the banks:', error.message));
  await banks.reprice().catch((error) => console.error('Error setting bank rates:', error.message));
  const users = await User.find(
    { $or: [{ 'loan.bank': { $exists: true } }, { 'savings.0': { $exists: true } }] },
    'loan.bank loan.day savings.day'
  ).lean();
  const today = pricing.dayKey();
  for (const user of users) {
    // One account that cannot be dealt with must not stop the others, or the market
    try {
      if ([user.loan?.day, ...(user.savings || []).map((s) => s.day)].some((day) => day && day !== today)) {
        await accrue(user._id, today);
      }
      if (user.loan?.bank) await checkMargin(user._id);
    } catch (error) {
      console.error(`Error on the bank account of ${user._id}:`, error.message);
    }
  }
};

// What one player has saved and owes
const mine = async (userId) => {
  const user = await User.findById(userId, 'cash savings loan portfolio').lean();
  const loan = user.loan?.bank ? user.loan : null;
  const value = loan ? await pledgedValue(user) : null;
  return {
    cash: fromCents(user.cash),
    savings: (user.savings || []).map((s) => ({ bank: s.bank, amount: fromCents(s.cents) })),
    loan: loan && {
      bank: loan.bank,
      symbol: loan.symbol,
      quantity: loan.quantity,
      debt: fromCents(loan.cents),
      pledgedValue: fromCents(value.cents),
      usedPercent: value.cents ? Math.round((loan.cents / value.cents) * 100) : null,
      warnedAt: loan.warnedAt || null
    }
  };
};

module.exports = { deposit, withdraw, borrow, repay, close, accrue, checkMargin, maybeRun, mine };
