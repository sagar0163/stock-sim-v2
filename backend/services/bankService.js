// The commercial banks. The central bank capitalises each from its vault and lists its
// shares; from then on each competes on the rates it offers.
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Bank = require('../models/Bank');
const Stock = require('../models/Stock');
const ledger = require('./ledger');
const economy = require('./economyService');
const lifecycle = require('./lifecycleService');
const User = require('../models/User');
const policy = require('./policyService');
const pricing = require('./pricing');
const { COMMERCIAL_BANKS, BANKING, CENTRAL_BANK, GAME_YEAR_DAYS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { toCents, fromCents } = require('../utils/money');

const accountOf = (id) => `lender:${id}`;

// Opens any bank that is not yet open, as long as the vault can spare its capital.
// Safe to call at any time.
const open = () => exclusive(async () => {
  if (!(await Account.exists({ _id: 'bank' }))) return 0;
  const all = await Bank.find({}, '_id failedAt').lean();
  const have = new Set(all.map((b) => b._id));
  let trading = all.filter((b) => !b.failedAt).length;
  let opened = 0;
  for (const { capital, price, reserve, ...bank } of COMMERCIAL_BANKS.filter((b) => !have.has(b._id))) {
    if (reserve && trading >= COMMERCIAL_BANKS.fewest) continue;
    // A company already using the symbol keeps it
    if (await Stock.exists({ symbol: bank.symbol })) continue;
    const vault = (await Account.findById('bank').lean()).cents;
    if (vault - toCents(capital) < toCents(COMMERCIAL_BANKS.vaultKeeps)) break;
    await mongoose.connection.transaction(async (session) => {
      const date = pricing.dayKey();
      const [stock] = await Stock.create([{
        symbol: bank.symbol, name: bank.name, sector: 'Finance', bank: bank._id,
        description: `A ${bank.style} commercial bank`,
        price, previousPrice: price, dayOpen: price, dayDate: date, priceHistory: [{ price }]
      }], { session });
      await economy.listStock({ _id: stock._id, symbol: bank.symbol, price }, session);
      await ledger.post({
        kind: 'capital',
        postings: [{ account: 'bank', cents: -toCents(capital) }, { account: accountOf(bank._id), cents: toCents(capital) }]
      }, session);
      await Bank.create([bank], { session });
    });
    opened++;
    trading++;
  }
  return opened;
});

const cashOf = async (id, session) => (await Account.findById(accountOf(id)).session(session).lean())?.cents || 0;

// What players have saved with a bank, one entry each
const savers = (id, session) => User.find({ 'savings.bank': id }).session(session);
const savedIn = (user, id) => user.savings.find((s) => s.bank === id).cents;

// Money lost to bad loans leaves the bank for the vault, as money does that is written off
const writeOff = (id, cents, session) => ledger.post({
  kind: 'loss',
  postings: [{ account: accountOf(id), cents: -cents }, { account: 'bank', cents }]
}, session);

// A bad year: the bank loses some of its own money, but keeps the reserve behind savings
const lose = (id) => exclusive(() => mongoose.connection.transaction(async (session) => {
  const cash = await cashOf(id, session);
  const saved = (await savers(id, session)).reduce((sum, u) => sum + savedIn(u, id), 0);
  const keep = Math.ceil((saved * CENTRAL_BANK.reservePercent) / 100);
  const lost = Math.min(Math.floor(cash * 0.3), Math.max(0, cash - keep));
  if (lost) await writeOff(id, lost, session);
}));

// The bank fails. The central bank pays savings up to its limit; what is left in the bank
// is shared over the rest; loans pass to another bank; and its shares are written off.
const fail = (id) => exclusive(() => mongoose.connection.transaction(async (session) => {
  const bank = await Bank.findById(id).session(session);
  if (!bank || bank.failedAt) return;
  const cash = await cashOf(id, session);
  if (cash) await writeOff(id, cash - Math.floor(cash * BANKING.recovery), session);

  const users = await savers(id, session);
  const limit = toCents(BANKING.protected);
  const over = users.reduce((sum, u) => sum + Math.max(0, savedIn(u, id) - limit), 0);
  const left = await cashOf(id, session);
  for (const user of users) {
    const saved = savedIn(user, id);
    const vault = (await Account.findById('bank').session(session).lean())?.cents || 0;
    const guaranteed = Math.min(saved, limit, vault);
    if (guaranteed) await ledger.grant(user, guaranteed, 'protect', session);
    const share = over ? Math.floor((Math.max(0, saved - limit) * Math.min(over, left)) / over) : 0;
    if (share) {
      user.cash += share;
      await ledger.post({
        kind: 'withdraw', userId: user._id,
        postings: [{ account: accountOf(id), cents: -share }, { account: String(user._id), cents: share }]
      }, session);
    }
    user.savings = user.savings.filter((s) => s.bank !== id);
    await user.save({ session });
  }
  const spare = await cashOf(id, session);
  if (spare) await writeOff(id, spare, session);

  // Loans carry on, on the same terms, with another bank
  const others = await Bank.find({ _id: { $ne: id }, failedAt: null }).sort({ _id: 1 }).session(session).lean();
  for (const user of await User.find({ 'loan.bank': id }).session(session)) {
    const taker = others.find((o) => o.symbol !== user.loan.symbol) || others[0];
    if (!taker) break;
    user.loan.bank = taker._id;
    await user.save({ session });
  }

  bank.failedAt = new Date();
  await bank.save({ session });
  const stock = await Stock.findOne({ symbol: bank.symbol }).session(session).lean();
  if (stock) await lifecycle.fail(stock, session);
}));

// The central bank lends a bank that is short of cash what it needs to pay its savers
const cover = async (id, cents, session) => {
  const short = cents - await cashOf(id, session);
  if (short <= 0) return;
  await ledger.post({
    kind: 'loan',
    postings: [{ account: 'bank', cents: -short }, { account: accountOf(id), cents: short }]
  }, session);
  await Bank.updateOne({ _id: id }, { $inc: { owed: short }, $set: { owedDay: pricing.dayKey() } }, { session });
};

// Once a day a bank in debt to the central bank is charged the lending rate, and pays back
// what it can spare above the reserve behind its savings
const settle = (today = pricing.dayKey()) => exclusive(() => mongoose.connection.transaction(async (session) => {
  const { rate } = await policy.current();
  for (const bank of await Bank.find({ failedAt: null, owed: { $gt: 0 }, owedDay: { $ne: today } }).session(session)) {
    bank.owed += Math.ceil((bank.owed * (rate + CENTRAL_BANK.lendingMargin)) / (100 * GAME_YEAR_DAYS));
    bank.owedDay = today;
    const saved = (await savers(bank._id, session)).reduce((sum, u) => sum + savedIn(u, bank._id), 0);
    const spare = await cashOf(bank._id, session) - Math.ceil((saved * CENTRAL_BANK.reservePercent) / 100);
    const paid = Math.max(0, Math.min(bank.owed, spare));
    if (paid) {
      await ledger.post({
        kind: 'repay',
        postings: [{ account: accountOf(bank._id), cents: -paid }, { account: 'bank', cents: paid }]
      }, session);
      bank.owed -= paid;
    }
    await bank.save({ session });
  }
}));

// How far a bank may move a margin from where it started, and by how much in a day
const REPRICE = { step: 0.25, range: 1 };

// Once a day the banks compete. One with less than an average share of customers' money
// (saved and lent) offers better rates to win it; one with more takes a little more profit.
// One that has lent out most of what it has asks more of borrowers and pays more for savings.
const reprice = (today = pricing.dayKey()) => exclusive(async () => {
  const banks = await Bank.find({ failedAt: null });
  if (!banks.some((b) => b.repricedDay !== today)) return 0;
  const users = await User.find({ $or: [{ 'savings.0': { $exists: true } }, { 'loan.bank': { $exists: true } }] }, 'savings loan').lean();
  const books = new Map(banks.map((b) => [b._id, { saved: 0, lent: 0 }]));
  for (const user of users) {
    for (const s of user.savings || []) if (books.has(s.bank)) books.get(s.bank).saved += s.cents;
    if (user.loan && books.has(user.loan.bank)) books.get(user.loan.bank).lent += user.loan.cents;
  }
  const business = (b) => books.get(b._id).saved + books.get(b._id).lent;
  const average = banks.reduce((sum, b) => sum + business(b), 0) / banks.length;

  let moved = 0;
  for (const bank of banks) {
    if (bank.repricedDay === today) continue;
    const base = COMMERCIAL_BANKS.find((c) => c._id === bank._id);
    const { lent } = books.get(bank._id);
    const stretched = lent > 0 && lent > await cashOf(bank._id);
    // A margin going down means a higher savings rate, or a cheaper loan
    const lean = business(bank) < average ? -1 : business(bank) > average ? 1 : 0;
    const shift = (margin, start, way) => Math.max(0.25, start - REPRICE.range,
      Math.min(start + REPRICE.range, margin + way * REPRICE.step));
    if (base) {
      bank.loanMargin = shift(bank.loanMargin, base.loanMargin, stretched ? 1 : lean);
      bank.depositMargin = shift(bank.depositMargin, base.depositMargin, stretched ? -1 : lean);
    }
    bank.repricedDay = today;
    await bank.save();
    moved++;
  }
  return moved;
});

// What each bank offers at the present policy rate
const offers = async () => {
  const [banks, accounts, { rate }] = await Promise.all([
    Bank.find({ failedAt: null }).sort({ name: 1 }).lean(),
    Account.find({ _id: /^lender:/ }).lean(),
    policy.current()
  ]);
  const cash = new Map(accounts.map((a) => [a._id, a.cents]));
  return banks.map((b) => ({
    id: b._id,
    name: b.name,
    symbol: b.symbol,
    style: b.style,
    depositRate: Math.max(0, rate - b.depositMargin),
    loanRate: rate + b.loanMargin,
    lendsUpToPercent: Math.round(b.lendsUpTo * 100),
    cash: fromCents(cash.get(accountOf(b._id)) || 0)
  }));
};

module.exports = { open, offers, accountOf, lose, fail, cover, settle, reprice };
