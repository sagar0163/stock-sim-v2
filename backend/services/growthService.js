// The money supply grows by a public rule: each day the bank issues a share of the supply
// into its vault, at a yearly rate that follows India's real GDP growth. Every issue is a
// 'supply' entry in the ledger. Players' money is never created; it only comes out of the vault.
const db = require('../db');
const Account = require('../models/Account');
const GrowthState = require('../models/GrowthState');
const ledger = require('./ledger');
const pricing = require('./pricing');
const { GROWTH, GAME_YEAR_DAYS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');

const current = async () =>
  (await GrowthState.get('state')) || { ratePercent: GROWTH.startPercent, source: 'starting value', lastIssuedDay: '' };

// What one day's issue comes to, in whole cents, rounded down
const dailyCents = (supplyCents, ratePercent) => Math.floor((supplyCents * ratePercent) / 100 / GAME_YEAR_DAYS);

// Sets the yearly rate. It must stay within the limits and move by a small step.
const setRate = (ratePercent, source) => exclusive(async () => {
  if (typeof ratePercent !== 'number' || !Number.isFinite(ratePercent)
    || ratePercent < GROWTH.minPercent || ratePercent > GROWTH.maxPercent) {
    throw new HttpError(400, `The rate must be from ${GROWTH.minPercent} to ${GROWTH.maxPercent} percent a year`);
  }
  const { ratePercent: now, lastIssuedDay } = await current();
  if (Math.abs(ratePercent - now) > GROWTH.maxStepPercent + 1e-9) {
    throw new HttpError(400, `The rate can change by at most ${GROWTH.maxStepPercent} points at a time. It is ${now} now.`);
  }
  return GrowthState.insert({ _id: 'state', ratePercent, source, lastIssuedDay }, {
    conflict: `(id) DO UPDATE SET rate_percent = excluded.rate_percent, source = excluded.source,
      set_at = excluded.set_at, last_issued_day = excluded.last_issued_day`
  });
});

// Issues today's money, once. The first day the market is seen only starts the count.
const issueDaily = () => exclusive(async () => {
  const today = pricing.dayKey();
  if ((await current()).lastIssuedDay === today) return null;

  let issued = 0;
  await db.transaction(async () => {
    issued = 0;
    const state = await current();
    const supply = await Account.get('supply');
    if (!supply) return;
    const first = !state.lastIssuedDay;
    if (!first) {
      issued = dailyCents(-supply.cents, state.ratePercent);
      await ledger.post({
        kind: 'supply',
        postings: [{ account: 'supply', cents: -issued }, { account: 'bank', cents: issued }]
      });
    }
    await GrowthState.insert(
      { _id: 'state', ratePercent: state.ratePercent, source: state.source, lastIssuedDay: today },
      { conflict: '(id) DO UPDATE SET last_issued_day = excluded.last_issued_day' }
    );
  });
  return issued;
});

const maybeRun = async () => {
  if (pricing.isLive() || process.env.GROWTH === 'false') return null;
  return issueDaily();
};

module.exports = { current, setRate, issueDaily, maybeRun, dailyCents };
