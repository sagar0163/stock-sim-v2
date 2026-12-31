const mongoose = require('mongoose');

// One movement of money or shares. Entries are only ever added, and each one balances:
// its cents add up to zero, and so do the shares of every symbol.
const postingSchema = new mongoose.Schema({
  // 'bank', 'supply', 'treasury' (shares only), 'maker', 'lender:<bank>' or a player's id
  account: { type: String, required: true },
  cents: { type: Number },
  symbol: { type: String },
  shares: { type: Number }
}, { _id: false });

const ledgerEntrySchema = new mongoose.Schema({
  kind: { type: String, required: true, enum: ['issue', 'grant', 'trade', 'topup', 'reset', 'convert', 'supply', 'delist', 'recharge', 'capital', 'deposit', 'withdraw', 'loan', 'repay', 'interest', 'loss', 'protect', 'dividend', 'wage'] },
  postings: { type: [postingSchema], required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  requestId: { type: String },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });

ledgerEntrySchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('LedgerEntry', ledgerEntrySchema);
