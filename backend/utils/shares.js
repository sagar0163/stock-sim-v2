// Shares can be split into thousandths. Quantities are rounded to that after every change
// so that errors cannot build up; the ledger and the accounts check compare them exactly
// to the thousandth.
const DECIMALS = 3;
const PER_SHARE = 10 ** DECIMALS;

const roundShares = (value) => Math.round((value + Number.EPSILON) * PER_SHARE) / PER_SHARE;

// True for a finite amount that has no more than three decimals
const isShareAmount = (value) =>
  typeof value === 'number' && Number.isFinite(value) && roundShares(value) === value;

// The amount as a whole number of thousandths, for adding up exactly
const thousandths = (value) => Math.round(value * PER_SHARE);

module.exports = { DECIMALS, PER_SHARE, roundShares, isShareAmount, thousandths };
