const Account = require('../models/Account');
const LedgerEntry = require('../models/LedgerEntry');
const Stock = require('../models/Stock');
const { HttpError } = require('../utils/errors');
const { thousandths } = require('../utils/shares');

// Accounts kept in the Account collection; a player's account is on the user document
const OWN_ACCOUNTS = new Set(['bank', 'supply', 'treasury', 'maker']);
// Commercial banks' accounts are the game's own too, and like the vault can never go negative
const isLender = (account) => account.startsWith('lender:');

const assertBalanced = (postings) => {
  const totals = new Map();
  for (const { cents, symbol, shares } of postings) {
    for (const [key, amount] of [['cents', cents], [symbol && `shares of ${symbol}`, shares]]) {
      if (amount === undefined) continue;
      // Cents are whole numbers; shares are whole thousandths. Both are added up as integers.
      const whole = key === 'cents' ? amount : thousandths(amount);
      const exact = key === 'cents' ? whole === amount : Math.abs(whole - amount * 1000) < 1e-6;
      if (!key || !Number.isSafeInteger(whole) || !exact) {
        throw new Error(`Ledger amounts must be whole cents or thousandths of a share, got ${amount}`);
      }
      totals.set(key, (totals.get(key) || 0) + whole);
    }
  }
  for (const [key, total] of totals) {
    if (total !== 0) throw new Error(`Ledger entry does not balance: ${key} is off by ${total}`);
  }
};

// Records an entry and applies it to the game's own accounts. The caller changes the
// player's account in the same database transaction.
const post = async ({ kind, postings, userId, requestId }, session) => {
  const moved = postings.filter((p) => p.cents || p.shares);
  if (!moved.length) return;
  assertBalanced(moved);

  for (const { account, cents, symbol, shares } of moved) {
    if (!OWN_ACCOUNTS.has(account) && !isLender(account)) continue;
    if (cents) {
      const updated = await Account.findOneAndUpdate(
        { _id: account }, { $inc: { cents } }, { upsert: true, returnDocument: 'after', session }
      );
      if (isLender(account) && updated.cents < 0) {
        throw new HttpError(503, 'That bank does not have the money for this right now');
      }
      if (account === 'bank' && updated.cents < 0) {
        throw new HttpError(503, 'The bank has no money left for this right now');
      }
    }
    if (shares) {
      // The treasury's share balance is the negative of the shares it has issued
      const [field, change] = account === 'maker' ? ['makerShares', shares] : ['issued', -shares];
      // Rounded to thousandths in the database, so that errors cannot build up
      await Stock.updateOne(
        { symbol },
        [{ $set: { [field]: { $round: [{ $add: [`$${field}`, change] }, 3] } } }],
        { session, updatePipeline: true }
      );
    }
  }
  await LedgerEntry.create([{ kind, postings: moved, userId, requestId }], { session });
};

// Gives a player money from the bank's vault. Changes the user document; the caller saves it.
// A negative amount takes money back into the vault.
const grant = async (user, cents, kind, session) => {
  user.cash += cents;
  await post({
    kind,
    userId: user._id,
    postings: [{ account: 'bank', cents: -cents }, { account: String(user._id), cents }]
  }, session);
};

module.exports = { post, grant, assertBalanced };
