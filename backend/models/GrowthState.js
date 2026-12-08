const mongoose = require('mongoose');

// The yearly rate the money supply grows at, who set it and from what source, and the last
// day money was issued for it. The rate follows India's real GDP growth, which is published
// quarterly, so an administrator enters each new figure.
const growthStateSchema = new mongoose.Schema({
  _id: { type: String, default: 'state' },
  // Percent a year
  ratePercent: { type: Number, required: true },
  source: { type: String, default: '' },
  setAt: { type: Date, default: Date.now },
  lastIssuedDay: { type: String, default: '' }
}, { versionKey: false });

module.exports = mongoose.model('GrowthState', growthStateSchema);
