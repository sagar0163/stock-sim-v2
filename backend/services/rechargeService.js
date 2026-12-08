// The recharge shop: real money in, game dollars out of the bank's vault. Nothing is created.
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Recharge = require('../models/Recharge');
const RechargeState = require('../models/RechargeState');
const User = require('../models/User');
const Snapshot = require('../models/Snapshot');
const ledger = require('./ledger');
const economy = require('./economyService');
const pricing = require('./pricing');
const provider = require('./paymentProvider');
const { RECHARGE } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const vaultCents = async (session) => (await Account.findById('bank').session(session || null).lean())?.cents || 0;

// The price multiplier the vault asks for: dearer as the vault empties
const rawFactor = (vault) => clamp(
  (toCents(RECHARGE.referenceVault) / Math.max(vault, 1)) ** RECHARGE.gamma,
  RECHARGE.minFactor, RECHARGE.maxFactor
);

// The multiplier when today began, kept so that the price cannot move far in one day
const openFactor = async (vault) => {
  const today = pricing.dayKey();
  const state = await RechargeState.findById('state').lean();
  if (state?.day === today) return state.openFactor;
  const factor = rawFactor(vault);
  try {
    await RechargeState.findOneAndUpdate(
      { _id: 'state', day: { $ne: today } },
      { $set: { day: today, openFactor: factor } },
      { upsert: true }
    );
  } catch (error) {
    // Another request began the day first
    if (error.code !== 11000) throw error;
  }
  return (await RechargeState.findById('state').lean()).openFactor;
};

const factorFor = async (vault) => {
  const open = await openFactor(vault);
  return clamp(
    clamp(rawFactor(vault), open * (1 - RECHARGE.dailyMove), open * (1 + RECHARGE.dailyMove)),
    RECHARGE.minFactor, RECHARGE.maxFactor
  );
};

const dayStart = () => new Date(`${pricing.dayKey()}T00:00:00.000Z`);

// Game dollars bought or waited for today, by everyone and by one player
const boughtToday = async (userId) => {
  const rows = await Recharge.aggregate([
    { $match: { createdAt: { $gte: dayStart() }, status: { $in: ['pending', 'paid', 'refund_due'] } } },
    { $group: { _id: '$userId', cents: { $sum: '$gameCents' } } }
  ]);
  const all = rows.reduce((sum, r) => sum + r.cents, 0);
  const mine = rows.find((r) => String(r._id) === String(userId))?.cents || 0;
  return { all, mine };
};

const validAmount = (amount) => {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
    throw new HttpError(400, 'Enter an amount in dollars and cents');
  }
  if (amount < RECHARGE.minOrder || amount > RECHARGE.maxOrder) {
    throw new HttpError(400, `You can buy from $${RECHARGE.minOrder.toLocaleString('en-US')} to $${RECHARGE.maxOrder.toLocaleString('en-US')} at a time`);
  }
  return toCents(amount);
};

// What an order of this size costs now, and what the price will be once it is bought.
// The order is priced halfway along the price it moves, so that splitting it gains nothing.
const quote = async (amount = RECHARGE.minOrder) => {
  const gameCents = validAmount(amount);
  const vault = await vaultCents();
  const middle = await factorFor(vault - gameCents / 2);
  const before = await factorFor(vault);
  const after = await factorFor(vault - gameCents);
  const realCents = Math.ceil(gameCents * RECHARGE.baseRate * middle);
  return {
    gameDollars: fromCents(gameCents),
    price: fromCents(realCents),
    currency: RECHARGE.currency,
    // Real money for every $100 of game money, now and after this order
    per100Now: Math.round(100 * 10000 * RECHARGE.baseRate * before) / 10000,
    per100After: Math.round(100 * 10000 * RECHARGE.baseRate * after) / 10000,
    factor: middle,
    factorBefore: before,
    factorAfter: after,
    realCents,
    gameCents
  };
};

// What the shop looks like to a visitor
const status = async () => {
  const vault = await vaultCents();
  const factor = await factorFor(vault);
  const sold = await boughtToday(null);
  const open = vault - toCents(RECHARGE.vaultFloor) >= toCents(RECHARGE.minOrder) && sold.all < toCents(RECHARGE.dailyCap);
  return {
    mode: provider.mode(),
    open,
    currency: RECHARGE.currency,
    per100: Math.round(100 * 10000 * RECHARGE.baseRate * factor) / 10000,
    limits: { min: RECHARGE.minOrder, max: RECHARGE.maxOrder, perPlayerPerDay: RECHARGE.playerDailyCap },
    canSimulate: provider.canSimulate()
  };
};

// Starts a purchase. Nothing is credited until the payment is confirmed.
const create = (userId, amount) => exclusive(async () => {
  economy.assertSound();
  const gameCents = validAmount(amount);
  const vault = await vaultCents();
  if (vault - gameCents < toCents(RECHARGE.vaultFloor)) {
    throw new HttpError(503, 'The shop is closed for now. The bank keeps a reserve and cannot sell more.');
  }
  await Recharge.updateMany({ status: 'pending', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } });
  const today = await boughtToday(userId);
  if (today.all + gameCents > toCents(RECHARGE.dailyCap)) {
    throw new HttpError(429, 'The shop has sold all it can for today. Try again tomorrow.');
  }
  if (today.mine + gameCents > toCents(RECHARGE.playerDailyCap)) {
    throw new HttpError(429, `You can buy up to $${RECHARGE.playerDailyCap.toLocaleString('en-US')} a day`);
  }

  const terms = await quote(amount);
  // A player has one open purchase at a time
  await Recharge.updateMany({ userId, status: 'pending' }, { $set: { status: 'expired' } });
  const payment = await provider.createPayment({ amountCents: terms.realCents, currency: RECHARGE.currency });
  const recharge = await Recharge.create({
    userId, gameCents, realCents: terms.realCents, currency: RECHARGE.currency, factor: terms.factor,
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
      if (vault - recharge.gameCents < toCents(RECHARGE.vaultFloor)) {
        // The bank can no longer fund it, so the real money has to be given back
        recharge.status = 'refund_due';
      } else {
        const user = await User.findById(recharge.userId).session(session);
        await ledger.grant(user, recharge.gameCents, 'recharge', session);
        await user.save({ session });
        await Snapshot.updateMany({ userId: user._id }, { $inc: { value: fromCents(recharge.gameCents) } }, { session });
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
    { status: { $in: ['paid', 'refunded'] }, paidAt: { $exists: true } },
    'userId gameCents paidAt clawedCents'
  ).lean();
  const totals = new Map();
  for (const r of rows) {
    const id = String(r.userId);
    if (r.paidAt >= (since.get(id) ?? 0)) totals.set(id, (totals.get(id) || 0) + r.gameCents - r.clawedCents);
  }
  return totals;
};

module.exports = { quote, status, create, settle, mine, deposits, validAmount };
