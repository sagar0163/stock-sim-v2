// The commercial banks. The central bank capitalises each from its vault and lists its
// shares; from then on each competes on the rates it offers.
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Bank = require('../models/Bank');
const Stock = require('../models/Stock');
const ledger = require('./ledger');
const economy = require('./economyService');
const policy = require('./policyService');
const pricing = require('./pricing');
const { COMMERCIAL_BANKS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { toCents, fromCents } = require('../utils/money');

const accountOf = (id) => `lender:${id}`;

// Opens any bank that is not yet open, as long as the vault can spare its capital.
// Safe to call at any time.
const open = () => exclusive(async () => {
  if (!(await Account.exists({ _id: 'bank' }))) return 0;
  const have = new Set((await Bank.find({}, '_id').lean()).map((b) => b._id));
  let opened = 0;
  for (const { capital, price, ...bank } of COMMERCIAL_BANKS.filter((b) => !have.has(b._id))) {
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
  }
  return opened;
});

// What each bank offers at the present policy rate
const offers = async () => {
  const [banks, accounts, { rate }] = await Promise.all([
    Bank.find().sort({ name: 1 }).lean(),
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

module.exports = { open, offers, accountOf };
