const mongoose = require('mongoose');

// A commercial bank. Its money is the ledger account 'lender:<id>', and its shares are the
// stock with the same `symbol`.
const bankSchema = new mongoose.Schema({
  _id: { type: String },
  name: { type: String, required: true },
  symbol: { type: String, required: true, unique: true },
  style: { type: String, required: true },
  // How far its deposit rate is below, and its loan rate above, the policy rate
  depositMargin: { type: Number, required: true },
  loanMargin: { type: Number, required: true },
  // The most it lends, as a share of the value of the shares pledged
  lendsUpTo: { type: Number, required: true },
  openedAt: { type: Date, default: Date.now },
  failedAt: Date,
  // What it has borrowed from the central bank to pay savers, in cents, and the day interest was last added
  owed: { type: Number, default: 0 },
  owedDay: String,
  // The day its margins were last set
  repricedDay: String
}, { versionKey: false });

module.exports = mongoose.model('Bank', bankSchema);
