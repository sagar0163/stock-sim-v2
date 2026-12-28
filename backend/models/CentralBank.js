const mongoose = require('mongoose');

// The central bank's published rules. Its money is the 'bank' account.
const centralBankSchema = new mongoose.Schema({
  _id: { type: String, default: 'state' },
  // The policy rate, in percent a year
  rate: { type: Number, required: true },
  history: [{ _id: false, rate: Number, at: Date }]
}, { versionKey: false });

module.exports = mongoose.model('CentralBank', centralBankSchema);
