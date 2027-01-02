// Saving with and borrowing from the commercial banks.
//
// A deposit moves cash to the bank and earns interest. A loan moves the bank's cash to the
// player against shares, which cannot be sold until it is repaid. Money only ever moves
// between accounts: interest owed on a loan is added to the debt and paid when repaying.
const db = require('../db');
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
  await db.transaction(async () => {
    economy.assertSound();
    const user = await User.findById(userId);
    if (!user) throw new HttpError(404, 'User not found');
    result = await work(user);
    await User.save(user);
  });
  return result;
});

// What is in a bank's account
const vaultOf = async (bankId) => (await Account.get(banks.accountOf(bankId)))?.cents || 0;

const findBank = async (id) => {
  const bank = await Bank.findOne('id = $1 AND failed_at IS NULL', [id]);
  if (!bank) throw new HttpError(404, 'Bank not found');
  return bank;
};

// Cash from the player to the bank, or back when `cents` is negative
const move = async (user, bankId, cents, kind) => {
  user.cash -= cents;
  await ledger.post({
    kind,
    userId: user._id,
    postings: [{ account: String(user._id), cents: -cents }, { account: banks.accountOf(bankId), cents }]
  });
};

const savedWith = (user, bankId) => user.savings.find((s) => s.bank === bankId);
const drop = (user, held) => { user.savings = user.savings.filter((s) => s !== held); };

const deposit = (userId, bankId, cents) => change(userId, async (user) => {
  await findBank(bankId);
  if (user.cash < cents) throw new HttpError(400, 'Insufficient funds');
  await move(user, bankId, cents, 'deposit');
  const held = savedWith(user, bankId);
  if (held) held.cents += cents;
  // Interest starts after a full day, so nothing has counted yet
  else user.savings.push({ bank: bankId, cents, settled: 0, day: pricing.dayKey() });
});

const withdraw = (userId, bankId, cents) => change(userId, async (user) => {
  const held = savedWith(user, bankId);
  if (!held || held.cents < cents) throw new HttpError(400, 'You do not have that much saved there');
  await banks.cover(bankId, cents);
  await move(user, bankId, -cents, 'withdraw');
  held.cents -= cents;
  held.settled = Math.min(held.settled, held.cents);
  if (!held.cents) drop(user, held);
});

// The price a loan is judged on: the lowest of now, lately and the last close, so that a
// price pushed up for a moment does not raise what can be borrowed
const collateralPrice = async (symbol) => {
  const stock = await Stock.findOne('symbol = $1', [symbol], { fields: ['price', 'priceHistory'] });
  const recent = stock.priceHistory.map((p) => p.price);
  const close = (await DailyBar.findOne('symbol = $1 AND date < $2', [symbol, pricing.dayKey()], { order: 'date DESC' }))?.close;
  const average = recent.length ? recent.reduce((sum, p) => sum + p, 0) / recent.length : stock.price;
  return Math.min(stock.price, average, close || stock.price);
};

const borrow = (userId, { bank: bankId, symbol, quantity, cents }) => change(userId, async (user) => {
  const bank = await findBank(bankId);
  if (user.loan?.bank) throw new HttpError(400, 'Repay your present loan first');
  if (symbol === bank.symbol) throw new HttpError(400, 'A bank does not lend against its own shares');
  const stock = await Stock.findOne('symbol = $1', [symbol], { fields: ['ref', 'status', 'listedAt'] });
  if (!stock?.ref) throw new HttpError(404, 'Stock not found');
  if (stock.status === 'distressed') throw new HttpError(400, `${symbol} is in trouble, and no bank lends against it`);
  if (bank.style === 'picky' && stock.listedAt) throw new HttpError(400, `${bank.name} only lends against long-standing companies`);

  const held = user.portfolio.find((p) => p.symbol === symbol)?.quantity || 0;
  const waiting = (await Order.find("user_id = $1 AND symbol = $2 AND side = 'sell' AND status = 'open'", [user._id, symbol]))
    .reduce((sum, o) => sum + o.quantity, 0);
  if (quantity > roundShares(held - waiting)) {
    throw new HttpError(400, waiting && quantity <= held
      ? 'Your waiting sell orders cover those shares. Cancel one before pledging them'
      : 'You do not have that many shares free to pledge');
  }

  if (cents < toCents(BANKING.minLoan)) throw new HttpError(400, `The smallest loan is ${dollars(toCents(BANKING.minLoan))}`);
  const value = toCents(await collateralPrice(symbol) * quantity);
  const most = Math.min(Math.floor(value * bank.lendsUpTo), toCents(BANKING.maxLoan));
  if (cents > most) throw new HttpError(400, `${bank.name} will lend at most ${dollars(most)} against these shares`);

  // All loans against one company together stay small, so that borrowed money cannot lift
  // its price far enough to matter
  const [{ cents: owed }] = await db.rows('SELECT coalesce(sum(cents), 0) AS cents FROM loans WHERE symbol = $1', [symbol]);
  if (owed + cents > toCents(BANKING.maxPerCompany)) {
    const left = Math.max(0, toCents(BANKING.maxPerCompany) - owed);
    throw new HttpError(400, `The banks have lent most of what they will against ${symbol}. ${dollars(left)} is left`);
  }

  // The bank keeps a share of what is saved with it
  const [{ cents: saved }] = await db.rows('SELECT coalesce(sum(cents), 0) AS cents FROM savings WHERE bank = $1', [bankId]);
  const vault = await vaultOf(bankId);
  if (vault - cents < Math.ceil((saved * CENTRAL_BANK.reservePercent) / 100)) {
    throw new HttpError(503, `${bank.name} has nothing left to lend just now`);
  }

  await move(user, bankId, -cents, 'loan');
  // The first day's interest is charged at once, so that a loan cannot be had for free
  const { rate } = await policy.current();
  const interest = Math.ceil((cents * (rate + bank.loanMargin)) / (100 * GAME_YEAR_DAYS));
  user.loan = { bank: bankId, symbol, quantity, cents: cents + interest, day: pricing.dayKey() };
});

// Pays `cents` of the debt from the player's cash, and ends the loan when nothing is owed
const payOff = async (user, cents) => {
  const bankId = user.loan.bank;
  await move(user, bankId, cents, 'repay');
  user.loan.cents -= cents;
  if (user.loan.cents <= 0) user.loan = undefined;
};

const repay = (userId, cents) => change(userId, async (user) => {
  if (!user.loan?.bank) throw new HttpError(400, 'You have no loan');
  const amount = Math.min(cents, user.loan.cents);
  if (user.cash < amount) throw new HttpError(400, 'Insufficient funds');
  await payOff(user, amount);
});

// Moves up to `cents` of a player's savings back to cash, as far as the banks can pay.
// Changes the user object; the caller saves it.
const takeFromSavings = async (user, cents) => {
  let wanted = cents;
  for (const held of [...user.savings]) {
    const taken = Math.min(wanted, held.cents, await vaultOf(held.bank));
    if (taken <= 0) continue;
    await move(user, held.bank, -taken, 'withdraw');
    held.cents -= taken;
    held.settled = Math.min(held.settled, held.cents);
    if (!held.cents) drop(user, held);
    wanted -= taken;
  }
};

// Called when a player starts again: savings come back as cash and the debt is written off
const close = async (user) => {
  for (const held of [...user.savings]) {
    const back = Math.min(held.cents, await vaultOf(held.bank));
    if (back) await move(user, held.bank, -back, 'withdraw');
  }
  user.savings = [];
  user.loan = undefined;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const daysSince = (day, today) => Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS);

// A day's interest, or several if the game was not running. Deposit interest is paid on what
// was already there a day ago; fractions of a cent are carried to the next day.
const accrue = (userId, today = pricing.dayKey()) => change(userId, async (user) => {
  const { rate } = await policy.current();
  for (const held of user.savings) {
    const days = daysSince(held.day, today);
    if (days <= 0) continue;
    const { depositMargin } = await Bank.get(held.bank);
    const due = (Math.min(held.cents, held.settled) * Math.max(0, rate - depositMargin) * days) / (100 * GAME_YEAR_DAYS) + held.carry;
    const whole = Math.floor(due);
    const paid = Math.min(whole, await vaultOf(held.bank));
    if (paid) await move(user, held.bank, -paid, 'interest');
    held.carry = due - paid;
    held.settled = held.cents;
    held.day = today;
  }
  const { loan } = user;
  if (loan?.bank) {
    const days = daysSince(loan.day, today);
    if (days > 0) {
      const { loanMargin } = await Bank.get(loan.bank);
      const due = (loan.cents * (rate + loanMargin) * days) / (100 * GAME_YEAR_DAYS) + loan.carry;
      loan.cents += Math.floor(due);
      loan.carry = due - Math.floor(due);
      loan.day = today;
    }
  }
});

// What the pledged shares are worth at the present price, in cents
const pledgedValue = async (user) => {
  const stock = await Stock.findOne('symbol = $1', [user.loan.symbol], { fields: ['price'] });
  const held = user.portfolio.find((p) => p.symbol === user.loan.symbol)?.quantity || 0;
  const quantity = Math.min(held, user.loan.quantity);
  return { quantity, price: stock?.price || 0, cents: toCents((stock?.price || 0) * quantity) };
};

// Warns a borrower whose shares have fallen too far, and after the grace time sells enough
// of them to bring the loan back to a safe size
const checkMargin = async (userId, now = new Date()) => {
  const user = await User.findById(userId);
  if (!user?.loan?.bank) return null;
  const { cents: debt, warnedAt } = user.loan;
  const value = await pledgedValue(user);

  // Nothing left to sell: the debt is collected from cash, and from savings if that is short
  if (!value.cents) {
    await change(userId, async (u) => {
      for (const held of [...u.savings]) {
        const short = Math.max(0, u.loan.cents - u.cash);
        const taken = Math.min(short, held.cents, await vaultOf(held.bank));
        if (!taken) continue;
        await move(u, held.bank, -taken, 'withdraw');
        held.cents -= taken;
        held.settled = Math.min(held.settled, held.cents);
        if (!held.cents) drop(u, held);
      }
      const amount = Math.min(u.cash, u.loan.cents);
      if (amount > 0) await payOff(u, amount);
    });
    return 'collected';
  }
  if (debt <= value.cents * BANKING.warnAt) {
    if (warnedAt) await db.query('UPDATE loans SET warned_at = NULL WHERE user_id = $1', [userId]);
    return 'safe';
  }
  if (!warnedAt) {
    await db.query('UPDATE loans SET warned_at = $2 WHERE user_id = $1', [userId, now]);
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
      onFill: async (transaction) => {
        const seller = await User.findById(userId);
        seller.loan.quantity = Math.max(0, roundShares(seller.loan.quantity - quantity));
        seller.loan.warnedAt = undefined;
        await payOff(seller, Math.min(toCents(transaction.total), seller.loan.cents, seller.cash));
        await User.save(seller);
      }
    });
  } catch (error) {
    // A stopped price passes, so the sale is tried again later
    if (!error.status) throw error;
    return 'waiting';
  }
  return 'sold';
};

// The players something may be due for: a new day's interest, or a loan that has passed the
// warning level, has been warned about or has nothing behind it. One query, so that a tick
// does not load every borrower to find that nothing is to be done.
const needingWork = (today) => db.rows(
  `SELECT user_id FROM savings WHERE day <> $1
   UNION
   SELECT l.user_id FROM loans l
     LEFT JOIN holdings h ON h.user_id = l.user_id AND h.symbol = l.symbol
     LEFT JOIN stocks s ON s.symbol = l.symbol
   WHERE l.day <> $1 OR l.warned_at IS NOT NULL
     OR l.cents > round(coalesce(s.price, 0) * least(coalesce(h.quantity, 0), l.quantity) * 100) * $2`,
  [today, BANKING.warnAt]
);

// Called for every tick of the market
const maybeRun = async () => {
  await banks.settle().catch((error) => console.error('Error settling the banks:', error.message));
  await banks.reprice().catch((error) => console.error('Error setting bank rates:', error.message));
  const today = pricing.dayKey();
  const due = await needingWork(today);
  if (!due.length) return;
  const users = await User.find('id = ANY($1)', [due.map((r) => r.user_id)]);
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
  const user = await User.findById(userId);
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

module.exports = { takeFromSavings, deposit, withdraw, borrow, repay, close, accrue, checkMargin, maybeRun, mine };
