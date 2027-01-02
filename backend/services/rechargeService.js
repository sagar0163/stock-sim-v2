// The recharge shop: real money in, game dollars out of the bank's vault. Nothing is created.
const db = require('../db');
const Account = require('../models/Account');
const Recharge = require('../models/Recharge');
const User = require('../models/User');
const ledger = require('./ledger');
const economy = require('./economyService');
const provider = require('./paymentProvider');
const { RECHARGE, STARTING_BALANCE } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');

const vaultCents = async () => (await Account.get('bank'))?.cents || 0;

// Money put in (or taken back) moves where the player's tables and comparison started from,
// so that it is never shown as a gain or a loss
const addPutIn = async (userId, cents) => {
  await db.query('UPDATE snapshots SET value = value + $2 WHERE user_id = $1', [userId, cents]);
  await db.query('UPDATE benchmarks SET value = value + $2 WHERE user_id = $1', [userId, cents]);
};

// The price is set by the vault alone, like a market with one seller: the fewer game dollars
// left in it, the dearer each one. A game dollar costs baseRate x (reference vault / vault).
// There is no cap on an order or on a day. An order pays for the whole stretch of price it
// moves through, so splitting it gains nothing, and the vault can never be emptied because the
// price grows without limit as it nears empty. Money returning to the vault brings the price down.
const unitPrice = (vault) => RECHARGE.baseRate * (toCents(RECHARGE.referenceVault) / vault);

const validAmount = (amount) => {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
    throw new HttpError(400, 'Enter an amount in dollars and cents');
  }
  if (amount < RECHARGE.minOrder) {
    throw new HttpError(400, `The smallest purchase is $${RECHARGE.minOrder.toLocaleString('en-US')}`);
  }
  return toCents(amount);
};

// What an order costs now, and what the price will be once it is bought
const quote = async (amount = RECHARGE.minOrder) => {
  const gameCents = validAmount(amount);
  const vault = await vaultCents();
  if (gameCents >= vault) throw new HttpError(400, 'The bank does not have that much to sell');
  // The area under the price: base x reference x ln(vault / (vault - bought))
  const realCents = Math.ceil(RECHARGE.baseRate * toCents(RECHARGE.referenceVault) * Math.log(vault / (vault - gameCents)));
  const per100 = (v) => Math.round(100 * 10000 * unitPrice(v)) / 10000;
  return {
    gameDollars: fromCents(gameCents),
    price: fromCents(realCents),
    currency: RECHARGE.currency,
    // Real money for every $100 of game money, now and after this order
    per100Now: per100(vault),
    per100After: per100(vault - gameCents),
    realCents,
    gameCents
  };
};

// What the shop looks like to a visitor
const status = async () => {
  const vault = await vaultCents();
  return {
    mode: provider.mode(),
    open: vault > toCents(RECHARGE.minOrder),
    currency: RECHARGE.currency,
    per100: Math.round(100 * 10000 * unitPrice(vault)) / 10000,
    limits: { min: RECHARGE.minOrder },
    canSimulate: provider.canSimulate()
  };
};

// Starts a purchase. Nothing is credited until the payment is confirmed.
const create = (userId, amount) => exclusive(async () => {
  economy.assertSound();
  const terms = await quote(amount);
  await Recharge.update("status = 'pending' AND expires_at <= $1", [new Date()], { status: 'expired' });
  // A player has one open purchase at a time
  await Recharge.update("user_id = $1 AND status = 'pending'", [userId], { status: 'expired' });
  const payment = await provider.createPayment({ amountCents: terms.realCents, currency: RECHARGE.currency });
  return Recharge.insert({
    userId, gameCents: terms.gameCents, realCents: terms.realCents, currency: RECHARGE.currency,
    factor: terms.realCents / (terms.gameCents * RECHARGE.baseRate),
    paymentId: payment.id, expiresAt: new Date(Date.now() + RECHARGE.pendingMs)
  });
});

// The provider says what happened to a payment. Safe to receive more than once.
const settle = (paymentId, outcome) => exclusive(() => db.transaction(async () => {
  const recharge = await Recharge.findOne('payment_id = $1', [paymentId]);
  if (!recharge) throw new HttpError(404, 'Payment not found');

  const refund = (status = 'refunded') => {
    recharge.status = status;
    recharge.refundedAt = new Date();
  };

  if (outcome === 'failed') {
    if (recharge.status === 'pending') recharge.status = 'failed';
  } else if (outcome === 'succeeded') {
    // A failed payment can be tried again and go through. One that arrives after the wait is
    // honoured if the price has not risen since: otherwise orders could be kept to pay later.
    if (['pending', 'failed', 'expired'].includes(recharge.status)) {
      const vault = await vaultCents();
      const late = recharge.status === 'expired' || recharge.expiresAt <= new Date();
      if (recharge.gameCents >= vault || (late && (await quote(fromCents(recharge.gameCents))).realCents > recharge.realCents)) {
        // The bank can no longer fund it at that price, so the real money has to be given back
        recharge.status = 'refund_due';
      } else {
        const user = await User.findById(recharge.userId);
        await ledger.grant(user, recharge.gameCents, 'recharge');
        await User.save(user);
        await addPutIn(user._id, recharge.gameCents);
        recharge.status = 'paid';
        recharge.paidAt = new Date();
      }
    }
  } else if (outcome === 'refunded') {
    if (['refund_due', 'pending', 'failed', 'expired'].includes(recharge.status)) {
      // Nothing was credited, and a success heard about afterwards must not credit it
      refund();
    } else if (recharge.status === 'paid') {
      // Take back what the player still has in cash and savings. Anything spent stays with them.
      const user = await User.findById(recharge.userId);
      if (user.cash < recharge.gameCents) {
        await require('./loanService').takeFromSavings(user, recharge.gameCents - user.cash);
      }
      const taken = Math.min(user.cash, recharge.gameCents);
      await ledger.grant(user, -taken, 'recharge');
      await User.save(user);
      await addPutIn(user._id, -taken);
      refund();
      recharge.clawedCents = taken;
      recharge.shortfallCents = recharge.gameCents - taken;
    }
  } else {
    throw new HttpError(400, 'Unknown payment outcome');
  }
  return Recharge.save(recharge);
}));

const mine = (userId) => Recharge.find('user_id = $1', [userId], { order: 'created_at DESC', tail: 'LIMIT 20' });

// What each player has put in since they last started, in cents: purchases add, and refunds
// that took cash back subtract. Returns a map from player id.
const deposits = async (users) => {
  const since = new Map(users.map((u) => [String(u._id), u.lastResetAt || 0]));
  // Only these players' purchases: with an index this does not read everyone's
  const rows = await Recharge.find(
    "user_id = ANY($1) AND status IN ('paid', 'refunded') AND paid_at IS NOT NULL", [users.map((u) => u._id)]
  );
  const totals = new Map();
  for (const r of rows) {
    const id = String(r.userId);
    if (r.paidAt >= (since.get(id) ?? 0)) totals.set(id, (totals.get(id) || 0) + r.gameCents - r.clawedCents);
  }
  // Lesson pay is money put in as well
  for (const u of users) {
    if (u.lessonCents) totals.set(String(u._id), (totals.get(String(u._id)) || 0) + u.lessonCents);
  }
  return totals;
};

// The money one player has put in since they last started: the starting money and any bought
const putIn = async (user) => STARTING_BALANCE + fromCents((await deposits([user])).get(String(user._id)) || 0);

module.exports = { quote, status, create, settle, mine, deposits, putIn, validAmount, addPutIn };
