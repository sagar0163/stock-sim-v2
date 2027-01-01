const mongoose = require('mongoose');
const { SECTORS } = require('../config/game');

const pricePointSchema = new mongoose.Schema({
  price: Number,
  timestamp: { type: Date, default: Date.now }
}, { _id: false });

const stockSchema = new mongoose.Schema({
  symbol: {
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true
  },
  name: {
    type: String,
    required: true
  },
  price: {
    type: Number,
    required: true,
    min: 0
  },
  // The market maker's pricing (see services/pricing.js). Missing until the stock is listed.
  ref: Number,
  k: Number,
  // Shares in existence, and how many of them the market maker holds
  issued: Number,
  makerShares: Number,
  // A company can come under a cloud before it fails: see services/lifecycleService.js
  status: { type: String, enum: ['active', 'distressed'], default: 'active' },
  distressDays: { type: Number, default: 0 },
  listedAt: Date,
  // Set for a commercial bank's own shares
  bank: { type: String },
  previousPrice: {
    type: Number,
    default: 0
  },
  change: {
    type: Number,
    default: 0
  },
  changePercent: {
    type: Number,
    default: 0
  },
  // Change is measured from the first price of the current day (UTC)
  dayOpen: {
    type: Number,
    default: 0
  },
  // The last quarter a dividend was dealt with, and what reinvesting them all would have added
  dividendPeriod: Number,
  // Quarterly results: what is expected next, and what was reported before
  results: {
    type: new mongoose.Schema({
      period: Number, expected: Number, margin: Number,
      past: [{ _id: false, date: String, sales: Number, profit: Number, expected: Number, movePercent: Number }]
    }, { _id: false })
  },
  totalReturn: { type: Number, default: 1 },
  dayDate: {
    type: String,
    default: ''
  },
  volume: {
    type: Number,
    default: 0
  },
  sector: {
    type: String,
    required: true,
    enum: SECTORS
  },
  marketCap: {
    type: String,
    default: "N/A"
  },
  description: {
    type: String,
    default: ""
  },
  priceHistory: [pricePointSchema],
  lastUpdated: {
    type: Date,
    default: Date.now
  }
});

// Index for search
stockSchema.index({ name: 'text', symbol: 'text' });

module.exports = mongoose.model('Stock', stockSchema);
