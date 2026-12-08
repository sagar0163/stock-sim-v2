const mongoose = require('mongoose');

// One purchase of game dollars with real money. Game dollars are credited only when the
// payment provider confirms the payment, and taken back if it is refunded.
const rechargeSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Game dollars bought, in cents
  gameCents: { type: Number, required: true },
  // Real money charged, in the smallest unit of the currency
  realCents: { type: Number, required: true },
  currency: { type: String, required: true },
  // Price multiplier at the time, so that the price can be shown and audited
  factor: { type: Number, required: true },
  paymentId: { type: String, required: true, unique: true },
  // pending: waiting for payment. paid: game dollars credited. failed or expired: nothing taken.
  // refund_due: paid, but the vault could not fund it, so the real money must be given back.
  // refunded: the payment was returned and the game dollars taken back.
  status: {
    type: String, required: true, default: 'pending',
    enum: ['pending', 'paid', 'failed', 'expired', 'refund_due', 'refunded']
  },
  expiresAt: { type: Date, required: true },
  paidAt: Date,
  refundedAt: Date,
  // On a refund: what could be taken back from the player's cash, and what they had already spent
  clawedCents: { type: Number, default: 0 },
  shortfallCents: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });

rechargeSchema.index({ userId: 1, createdAt: -1 });
rechargeSchema.index({ createdAt: 1 });

module.exports = mongoose.model('Recharge', rechargeSchema);
