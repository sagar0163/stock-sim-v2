// Dividends: every quarter of a game year each company pays its holders a share of what their
// shares are worth, out of the central bank's vault, so no money is made. The price drops by
// the same share as it is paid: buying just before and selling after gains nothing.
const db = require('../db');
const Account = require('../models/Account');
const Stock = require('../models/Stock');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const ledger = require('./ledger');
const pricing = require('./pricing');
const { DIVIDENDS, GAME_YEAR_DAYS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { toCents, fromCents } = require('../utils/money');

const DAY_MS = 24 * 60 * 60 * 1000;
const everyDays = () => Math.max(1, Math.round(GAME_YEAR_DAYS / 4));
// Companies pay on different days of the quarter
const offsetOf = (symbol) => [...symbol].reduce((sum, c) => sum + c.charCodeAt(0), 0) % everyDays();
const periodOf = (symbol, now) => Math.floor((Math.floor(now / DAY_MS) + offsetOf(symbol)) / everyDays());

const yearlyPercent = (stock) => DIVIDENDS.bySector[stock.sector] ?? DIVIDENDS.percent;

// What the order window says about a company's dividend
const describe = (stock, now = Date.now()) => ({
  yearlyPercent: yearlyPercent(stock),
  nextDate: pricing.dayKey(new Date(((periodOf(stock.symbol, now) + 1) * everyDays() - offsetOf(stock.symbol)) * DAY_MS)),
  everyDays: everyDays()
});

const pay = (symbol, period, now) => exclusive(() => db.transaction(async () => {
  const stock = await Stock.findOne('symbol = $1', [symbol], { fields: Stock.withoutHistory });
  if (!stock || !pricing.isListed(stock) || stock.dividendPeriod >= period) return 0;
  // A company seen for the first time only starts its count
  if (stock.dividendPeriod === undefined) {
    await Stock.updateById(stock._id, { dividendPeriod: period });
    return 0;
  }

  const rate = yearlyPercent(stock) / 4 / 100;
  const perShare = stock.price * rate;
  const holders = await User.find('id IN (SELECT user_id FROM holdings WHERE symbol = $1)', [symbol]);
  const due = holders.map((user) => {
    const { quantity } = user.portfolio.find((p) => p.symbol === symbol);
    return { user, quantity, cents: Math.floor(quantity * perShare * 100) };
  }).filter((d) => d.cents > 0);

  // All or nobody: a vault that cannot cover it skips the payment, and the price stays
  const vault = (await Account.get('bank'))?.cents || 0;
  if (due.reduce((sum, d) => sum + d.cents, 0) > vault) {
    await Stock.updateById(stock._id, { dividendPeriod: period });
    return 0;
  }

  // Whoever sold borrowed shares owes their dividend, or the price drop would be a free gain.
  // Holders are loaded above, and nobody both holds and is short of one company.
  for (const user of await User.find('id IN (SELECT user_id FROM shorts WHERE symbol = $1)', [symbol])) {
    const short = user.shorts.find((s) => s.symbol === symbol);
    const cents = Math.ceil(short.quantity * perShare * 100);
    short.held -= cents;
    await ledger.post({
      kind: 'dividend',
      userId: user._id,
      postings: [{ account: String(user._id), cents: -cents }, { account: 'bank', cents }]
    });
    await User.save(user);
    await Transaction.insert({
      userId: user._id, symbol, name: stock.name, type: 'dividend', quantity: short.quantity,
      price: perShare, total: -fromCents(cents), balanceAfter: fromCents(user.cash), timestamp: new Date(now)
    });
  }

  for (const { user, quantity, cents } of due) {
    user.cash += cents;
    await ledger.post({
      kind: 'dividend',
      userId: user._id,
      postings: [{ account: 'bank', cents: -cents }, { account: String(user._id), cents }]
    });
    await User.save(user);
    await Transaction.insert({
      userId: user._id, symbol, name: stock.name, type: 'dividend', quantity,
      price: perShare, total: fromCents(cents), balanceAfter: fromCents(user.cash), timestamp: new Date(now)
    });
  }

  // The day is measured from a price lowered by the same share, so the drop is not a fall
  const date = pricing.dayKey();
  const mid = pricing.midOf(stock) * (1 - rate);
  const price = pricing.priceOf(mid);
  const dayOpen = pricing.priceOf(pricing.openOf(stock, date) * (1 - rate));
  const change = fromCents(toCents(price) - toCents(dayOpen));
  await Stock.updateById(stock._id, {
    dividendPeriod: period,
    totalReturn: (stock.totalReturn || 1) / (1 - rate),
    price,
    previousPrice: stock.price,
    ref: pricing.refFor(mid, stock.k, pricing.netSold(stock)),
    dayOpen,
    dayDate: date,
    change,
    changePercent: Math.round((change / dayOpen) * 10000) / 100
  });
  return due.length;
}));

// Pays whatever has fallen due. After days off, a company pays once, not for each one missed.
const maybeRun = async (now = Date.now()) => {
  if (pricing.isLive() || process.env.DIVIDENDS === 'false') return 0;
  const stocks = await Stock.find('ref > 0', [], { fields: ['symbol', 'dividendPeriod'] });
  let paid = 0;
  for (const { symbol, dividendPeriod } of stocks) {
    const period = periodOf(symbol, now);
    if (dividendPeriod === undefined || dividendPeriod < period) paid += await pay(symbol, period, now);
  }
  return paid;
};

module.exports = { maybeRun, describe, periodOf };
