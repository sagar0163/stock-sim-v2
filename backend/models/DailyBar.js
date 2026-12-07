const mongoose = require('mongoose');

// One company's prices over one day (UTC). The symbol "*" is the average of all companies.
const dailyBarSchema = new mongoose.Schema({
  symbol: { type: String, required: true },
  date: { type: String, required: true },
  open: Number,
  high: Number,
  low: Number,
  close: Number
}, { versionKey: false });

dailyBarSchema.index({ symbol: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('DailyBar', dailyBarSchema);
