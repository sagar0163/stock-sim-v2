const mongoose = require('mongoose');

// A company that has left the market, and why. Its symbol is not used again.
const delistingSchema = new mongoose.Schema({
  symbol: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  sector: String,
  reason: { type: String, enum: ['bankruptcy'], default: 'bankruptcy' },
  lastPrice: Number,
  // How many players lost shares, and how many shares were written off
  holders: { type: Number, default: 0 },
  sharesWrittenOff: { type: Number, default: 0 },
  at: { type: Date, default: Date.now }
}, { versionKey: false });

module.exports = mongoose.model('Delisting', delistingSchema);
