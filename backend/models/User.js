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
  // Money saved with commercial banks. `settled` is what was there a day ago and earns interest.
  savings: [{ _id: false, bank: String, cents: Number, settled: Number, carry: { type: Number, default: 0 }, day: String }],
  // Shares borrowed and sold. `margin` is the player's own money put up, `held` is that plus what
  // the sale fetched, less charges, all in cents. It is the player's money, locked until bought back.
  shorts: [{ _id: false, symbol: String, name: String, quantity: Number, margin: Number, held: Number, carry: { type: Number, default: 0 }, day: String }],
  // Set at sign-up until the player has traded enough for their money to be added to the supply
  moneyDue: Boolean,
  // At most one loan: what is owed, and the shares pledged against it
  loan: {
    type: new mongoose.Schema({
      bank: String, symbol: String, quantity: Number, cents: Number,
      carry: { type: Number, default: 0 }, day: String, warnedAt: Date
    }, { _id: false })
  },
  // Paid lessons answered rightly, the last day one was tried, and what they have paid since
  // the player last started
  lessonsDone: [{ type: String }],
  lessonDay: String,
  lessonCents: { type: Number, default: 0 },
  watchlist: [{
    type: String
  }],
  achievements: [{
    _id: false,
    id: { type: String, required: true },
    earnedAt: { type: Date, default: Date.now }
  }],
  // Weekly challenges done; `period` is the Monday of the week
  challenges: [{ _id: false, id: String, period: String }],
  // Times the player has started again
  resets: {
    type: Number,
    default: 0
  },
  lastResetAt: Date,
  // Bots only: when one went bust, and when it had sold everything and stopped for good
  bustAt: Date,
  goneAt: Date,
  createdAt: {
    type: Date,
    default: Date.now
  }
}, { optimisticConcurrency: true });

// Hash password before saving
userSchema.methods.hashPassword = async function() {
  this.password = await bcrypt.hash(this.password, 10);
  this.$locals.hashed = this.password;
};

userSchema.pre('save', async function() {
  if (!this.isModified('password') || this.$locals.hashed === this.password) return;
  await this.hashPassword();
});

// Compare password method
userSchema.methods.comparePassword = async function(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
