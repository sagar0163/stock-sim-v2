// The policy rate: what the central bank sets and everything else follows. It changes only
// when its committee decides, at the end of a rates story, one small step at a time.
const CentralBank = require('../models/CentralBank');
const { CENTRAL_BANK } = require('../config/game');

const KEPT = 50;
const clamp = (rate) => Math.min(CENTRAL_BANK.maxRate, Math.max(CENTRAL_BANK.minRate, rate));

const current = async () => (await CentralBank.get('state'))
  || { rate: CENTRAL_BANK.startRate, history: [] };

// Moves the rate up (1), down (-1) or not at all, and remembers when
const step = async (direction) => {
  const state = await current();
  const rate = clamp(state.rate + Math.sign(direction) * CENTRAL_BANK.step);
  if (rate === state.rate) return state.rate;
  await CentralBank.insert(
    { _id: 'state', rate, history: [...state.history, { rate, at: new Date() }].slice(-KEPT) },
    { conflict: '(id) DO UPDATE SET rate = excluded.rate, history = excluded.history' }
  );
  return rate;
};

const status = async () => {
  const { rate, history } = await current();
  return {
    policyRate: rate,
    // What commercial banks pay to borrow from the central bank
    lendingRate: rate + CENTRAL_BANK.lendingMargin,
    reservePercent: CENTRAL_BANK.reservePercent,
    step: CENTRAL_BANK.step,
    minRate: CENTRAL_BANK.minRate,
    maxRate: CENTRAL_BANK.maxRate,
    history
  };
};

module.exports = { current, step, status };
