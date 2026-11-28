// Amounts are kept to whole cents so that rounding errors cannot build up
const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

const percent = (part, whole) => (whole > 0 ? roundMoney((part / whole) * 100) : 0);

module.exports = { roundMoney, percent };
