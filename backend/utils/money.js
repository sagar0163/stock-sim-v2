// Amounts are kept to whole cents so that rounding errors cannot build up
const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

const percent = (part, whole) => (whole > 0 ? roundMoney((part / whole) * 100) : 0);

// Balances are stored as whole cents; the API speaks in dollars
const toCents = (dollars) => Math.round(roundMoney(dollars) * 100);
const fromCents = (cents) => cents / 100;

// A price per share, which may be a fraction of a cent
const roundPrice = (amount) => Math.round(amount * 10000) / 10000;

module.exports = { roundMoney, roundPrice, percent, toCents, fromCents };
