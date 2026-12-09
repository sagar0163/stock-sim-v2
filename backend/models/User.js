const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const portfolioItemSchema = new mongoose.Schema({
  symbol: { type: String, required: true },
  name: { type: String, required: true },
  quantity: { type: Number, required: true },
  // What these shares cost in total, fees included, in cents
  cost: { type: Number, required: true }
}, { _id: false });

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    minlength: 3
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true
  },
  password: {
    type: String,
    required: true,
    minlength: 6
  },
  role: {
    type: String,
    enum: ['player', 'admin', 'bot'],
    default: 'player'
  },
  // Whole cents. Only changes together with a ledger entry.
  cash: {
    type: Number,
    default: 0
  },
  portfolio: [portfolioItemSchema],
  watchlist: [{
    type: String
  }],
  achievements: [{
    _id: false,
    id: { type: String, required: true },
    earnedAt: { type: Date, default: Date.now }
  }],
  // Times the player has started again
  resets: {
    type: Number,
    default: 0
  },
  lastResetAt: Date,
  createdAt: {
    type: Date,
    default: Date.now
  }
}, { optimisticConcurrency: true });

// Hash password before saving
userSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

// Compare password method
userSchema.methods.comparePassword = async function(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
