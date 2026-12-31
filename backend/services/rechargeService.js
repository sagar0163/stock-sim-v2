// The recharge shop: real money in, game dollars out of the bank's vault. Nothing is created.
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Recharge = require('../models/Recharge');
const User = require('../models/User');
const Snapshot = require('../models/Snapshot');
const Benchmark = require('../models/Benchmark');
const ledger = require('./ledger');
const economy = require('./economyService');
const provider = require('./paymentProvider');
const { RECHARGE, STARTING_BALANCE } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');

const vaultCents = async (session) => (await Account.findById('bank').session(session || null).lean())?.cents || 0;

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
  await Recharge.updateMany({ status: 'pending', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } });
  // A player has one open purchase at a time
  await Recharge.updateMany({ userId, status: 'pending' }, { $set: { status: 'expired' } });
  const payment = await provider.createPayment({ amountCents: terms.realCents, currency: RECHARGE.currency });
  const recharge = await Recharge.create({
    userId, gameCents: terms.gameCents, realCents: terms.realCents, currency: RECHARGE.currency,
    factor: terms.realCents / (terms.gameCents * RECHARGE.baseRate),
    paymentId: payment.id, expiresAt: new Date(Date.now() + RECHARGE.pendingMs)
  });
  return recharge.toObject();
});

// The provider says what happened to a payment. Safe to receive more than once.
const settle = (paymentId, outcome) => exclusive(() => mongoose.connection.transaction(async (session) => {
  const recharge = await Recharge.findOne({ paymentId }).session(session);
  if (!recharge) throw new HttpError(404, 'Payment not found');

  if (outcome === 'failed') {
    if (recharge.status === 'pending') recharge.status = 'failed';
  } else if (outcome === 'succeeded') {
    // A payment that arrives after the wait is still honoured: the player has paid
    if (recharge.status === 'pending' || recharge.status === 'expired') {
      const vault = await vaultCents(session);
      if (recharge.gameCents >= vault) {
        // The bank can no longer fund it, so the real money has to be given back
        recharge.status = 'refund_due';
      } else {
        const user = await User.findById(recharge.userId).session(session);
        await ledger.grant(user, recharge.gameCents, 'recharge', session);
        await user.save({ session });
        await Snapshot.updateMany({ userId: user._id }, { $inc: { value: fromCents(recharge.gameCents) } }, { session });
        await Benchmark.updateOne({ userId: user._id }, { $inc: { value: fromCents(recharge.gameCents) } }, { session });
        recharge.status = 'paid';
        recharge.paidAt = new Date();
      }
    }
  } else if (outcome === 'refunded') {
    if (recharge.status === 'refund_due') {
      recharge.status = 'refunded';
      recharge.refundedAt = new Date();
    } else if (recharge.status === 'paid') {
      // Take back what the player still holds as cash. Anything already spent stays with them.
      const user = await User.findById(recharge.userId).session(session);
      const taken = Math.min(user.cash, recharge.gameCents);
      await ledger.grant(user, -taken, 'recharge', session);
      await user.save({ session });
      await Snapshot.updateMany({ userId: user._id }, { $inc: { value: -fromCents(taken) } }, { session });
      await Benchmark.updateOne({ userId: user._id }, { $inc: { value: -fromCents(taken) } }, { session });
      recharge.status = 'refunded';
      recharge.refundedAt = new Date();
      recharge.clawedCents = taken;
      recharge.shortfallCents = recharge.gameCents - taken;
    }
  } else {
    throw new HttpError(400, 'Unknown payment outcome');
  }
  await recharge.save({ session });
  return recharge.toObject();
}));

const mine = (userId) => Recharge.find({ userId }).sort({ createdAt: -1 }).limit(20).lean();

// What each player has put in since they last started, in cents: purchases add, and refunds
// that took cash back subtract. Returns a map from player id.
const deposits = async (users) => {
  const since = new Map(users.map((u) => [String(u._id), u.lastResetAt || 0]));
  const rows = await Recharge.find(
    // Only these players' purchases: with an index this does not read everyone's
    { userId: { $in: users.map((u) => u._id) }, status: { $in: ['paid', 'refunded'] }, paidAt: { $exists: true } },
    'userId gameCents paidAt clawedCents'
  ).lean();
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

module.exports = { quote, status, create, settle, mine, deposits, putIn, validAmount };
