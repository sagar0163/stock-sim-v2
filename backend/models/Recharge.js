const Table = require('../db/table');

// One purchase of game dollars with real money. Game dollars are credited only when the
// payment provider confirms the payment, and taken back if it is refunded.
// pending: waiting for payment. paid: game dollars credited. failed or expired: nothing taken.
// refund_due: paid, but the vault could not fund it, so the real money must be given back.
// refunded: the payment was returned and the game dollars taken back.
module.exports = new Table('recharges', {
  fields: ['_id', 'userId', 'gameCents', 'realCents', 'currency', 'factor', 'paymentId', 'status', 'expiresAt',
    'paidAt', 'refundedAt', 'clawedCents', 'shortfallCents', 'createdAt'],
  defaults: { status: 'pending', clawedCents: 0, shortfallCents: 0, createdAt: () => new Date() }
});
