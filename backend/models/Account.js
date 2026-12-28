const mongoose = require('mongoose');

// The game's own accounts. 'supply' is negative and only changes when money is created, so
// its size is all the money there is. 'bank' is the central bank's vault and can never be
// negative. 'treasury' only issues shares. Shares held by these accounts are recorded on each Stock.
const accountSchema = new mongoose.Schema({
  _id: { type: String, match: /^(treasury|maker|bank|supply|lender:[a-z]+)$/ },
  cents: { type: Number, default: 0 },
  // Fees the bank has taken back, in cents
  fees: { type: Number, default: 0 }
}, { versionKey: false });

module.exports = mongoose.model('Account', accountSchema);
