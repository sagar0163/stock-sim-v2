const db = require('../db');
const LedgerEntry = require('../models/LedgerEntry');
const { HttpError } = require('../utils/errors');
const { thousandths } = require('../utils/shares');

// Accounts kept in the `accounts` table; a player's account is on the user's row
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

const noMoney = (account) => new HttpError(503, isLender(account)
  ? 'That bank does not have the money for this right now'
  : 'The bank has no money left for this right now');

// Adds to one of the game's own accounts, making it if it is new. The database refuses to let
// any but 'supply' and 'treasury' go below zero.
const addCents = async (account, cents) => {
  try {
    const { rowCount } = await db.query('UPDATE accounts SET cents = cents + $2 WHERE id = $1', [account, cents]);
    if (!rowCount) await db.query('INSERT INTO accounts (id, cents) VALUES ($1, $2)', [account, cents]);
  } catch (error) {
    if (error.constraint === 'accounts_not_negative' && (account === 'bank' || isLender(account))) throw noMoney(account);
    throw error;
  }
};

// Records an entry and applies it to the game's own accounts, all in one transaction. The
// caller changes the player's account in the same one.
const post = async ({ kind, postings, userId, requestId }) => {
  const moved = postings.filter((p) => p.cents || p.shares);
  if (!moved.length) return;
  assertBalanced(moved);

  await db.transaction(async () => {
    for (const { account, cents, symbol, shares } of moved) {
      if (!OWN_ACCOUNTS.has(account) && !isLender(account)) continue;
      if (cents) await addCents(account, cents);
      if (shares) {
        // The treasury's share balance is the negative of the shares it has issued
        const [column, change] = account === 'maker' ? ['maker_shares', shares] : ['issued', -shares];
        // The column holds exact thousandths, so errors cannot build up
        await db.query(`UPDATE stocks SET ${column} = ${column} + $2::numeric(20,3) WHERE symbol = $1`, [symbol, change]);
      }
    }
    await LedgerEntry.insert({ kind, postings: moved, userId, requestId });
  });
};

// Gives a player money from the bank's vault. Changes the user object, which the caller saves in
// the same transaction: it must have been read (or built) inside that transaction, or a
// repeated attempt would add the money twice. A negative amount takes money back.
const grant = async (user, cents, kind) => {
  user.cash += cents;
  await post({
    kind,
    userId: user._id,
    postings: [{ account: 'bank', cents: -cents }, { account: String(user._id), cents }]
  });
};

module.exports = { post, grant, assertBalanced };
