const Account = require('../models/Account');
const LedgerEntry = require('../models/LedgerEntry');
const Stock = require('../models/Stock');

const assertBalanced = (postings) => {
  const totals = new Map();
  for (const { cents, symbol, shares } of postings) {
    for (const [key, amount] of [['cents', cents], [symbol && `shares of ${symbol}`, shares]]) {
      if (amount === undefined) continue;
      if (!key || !Number.isSafeInteger(amount)) throw new Error(`Ledger amounts must be whole numbers, got ${amount}`);
      totals.set(key, (totals.get(key) || 0) + amount);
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
    if (account !== 'treasury' && account !== 'maker') continue;
    if (cents) {
      await Account.updateOne({ _id: account }, { $inc: { cents } }, { upsert: true, session });
    }
    if (shares) {
      // The treasury's share balance is the negative of the shares it has issued
      const change = account === 'maker' ? { makerShares: shares } : { issued: -shares };
      await Stock.updateOne({ symbol }, { $inc: change }, { session });
    }
  }
  await LedgerEntry.create([{ kind, postings: moved, userId, requestId }], { session });
};

// Gives a player new money from the treasury. Changes the user document; the caller saves it.
const grant = async (user, cents, kind, session) => {
  user.cash += cents;
  await post({
    kind,
    userId: user._id,
    postings: [{ account: 'treasury', cents: -cents }, { account: String(user._id), cents }]
  }, session);
};

module.exports = { post, grant, assertBalanced };
