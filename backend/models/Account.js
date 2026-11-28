const mongoose = require('mongoose');

// The game's own accounts. The treasury's balance is negative: its size is all the money
// in circulation. Shares held by these accounts are recorded on each Stock.
const accountSchema = new mongoose.Schema({
  _id: { type: String, enum: ['treasury', 'maker'] },
  cents: { type: Number, default: 0 },
  // Fees the treasury has taken back, in cents
  fees: { type: Number, default: 0 }
}, { versionKey: false });

module.exports = mongoose.model('Account', accountSchema);
