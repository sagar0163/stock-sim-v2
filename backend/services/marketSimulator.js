const Stock = require('../models/Stock');
const MarketEvent = require('../models/MarketEvent');
const marketDataService = require('./marketDataService');
const newsTemplates = require('./newsTemplates');
const { MARKET, SECTORS } = require('../config/game');
const { roundMoney } = require('../utils/money');

const LIST_FIELDS = 'symbol name price previousPrice change changePercent dayOpen volume sector';

// Quotes fetched per tick in live mode; the free tier allows 60 a minute
const LIVE_QUOTES_PER_TICK = 4;

const today = () => new Date().toISOString().slice(0, 10);

// Standard normal random number (Box-Muller)
const gaussian = () =>
  Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

// The next simulated price: a random step with no pull in either direction, so that no
// buying rule can expect to profit. A price that reaches the daily limit stays there until
// the next day: if it bounced back, buying at the lower limit would be close to a sure win.
const nextPrice = (price, dayOpen, shock = gaussian()) => {
  const upper = roundMoney(dayOpen * (1 + MARKET.dailyLimit));
  const lower = roundMoney(dayOpen * (1 - MARKET.dailyLimit));
  if (price >= upper || price <= lower) return price;
  const moved = roundMoney(price * (1 + MARKET.tickVolatility * shock));
  return Math.max(0.01, Math.min(upper, Math.max(lower, moved)));
};

const priceUpdate = (stock, price, dayOpen, date) => {
  const change = roundMoney(price - dayOpen);
  return {
    updateOne: {
      filter: { _id: stock._id },
      update: {
        $set: {
          price,
          previousPrice: stock.price,
          dayOpen,
          dayDate: date,
          change,
          changePercent: dayOpen > 0 ? roundMoney((change / dayOpen) * 100) : 0,
          lastUpdated: new Date()
        },
        $push: {
          priceHistory: { $each: [{ price, timestamp: new Date() }], $slice: -MARKET.historyPoints }
        },
        $inc: { volume: Math.floor(Math.random() * 10000) }
      }
    }
  };
};

class MarketSimulator {
  constructor() {
    this.io = null;
    this.timer = null;
    this.newsTimer = null;
    this.running = false;
    this.liveIndex = 0;
    this.queue = Promise.resolve();
  }

  get mode() {
    return marketDataService.isEnabled() ? 'live' : 'simulated';
  }

  setSocketIO(io) {
    this.io = io;
  }

  // Price changes run one at a time so that a tick cannot overwrite an event
  exclusive(task) {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  start(intervalMs = MARKET.tickMs) {
    if (this.running) return;
    this.running = true;
    console.log(`Starting market in ${this.mode} mode (every ${intervalMs} ms)`);

    // The next tick is scheduled only after this one finishes, so ticks never overlap
    const loop = async () => {
      try {
        await this.tick();
      } catch (error) {
        console.error('Error updating prices:', error);
      }
      if (this.running) this.timer = setTimeout(loop, intervalMs);
    };
    this.timer = setTimeout(loop, intervalMs);

    if (this.mode === 'simulated' && process.env.AUTO_NEWS !== 'false') {
      this.newsTimer = setInterval(() => {
        this.createRandomEvent().catch((error) => console.error('Error creating news:', error));
      }, MARKET.autoNewsMs);
    }
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    clearInterval(this.newsTimer);
  }

  async tick() {
    await this.expireEvents();
    // Quotes are fetched outside the lock because the network can be slow
    const quotes = this.mode === 'live' ? await this.fetchQuotes() : null;

    await this.exclusive(async () => {
      const date = today();
      const stocks = await Stock.find({}, 'symbol price dayOpen dayDate').lean();
      const updates = [];

      for (const stock of stocks) {
        if (quotes) {
          // Live mode never invents prices: a stock without a new quote keeps its price
          const quote = quotes.get(stock.symbol);
          if (quote) updates.push(priceUpdate(stock, roundMoney(quote.price), quote.previousClose, date));
        } else {
          const dayOpen = stock.dayDate === date && stock.dayOpen > 0 ? stock.dayOpen : stock.price;
          updates.push(priceUpdate(stock, nextPrice(stock.price, dayOpen), dayOpen, date));
        }
      }

      if (updates.length) await Stock.bulkWrite(updates, { ordered: false });
    });

    await this.broadcast();
  }

  async fetchQuotes() {
    const symbols = (await Stock.find({}, 'symbol').sort({ symbol: 1 }).lean()).map((s) => s.symbol);
    const quotes = new Map();
    const batch = Math.min(LIVE_QUOTES_PER_TICK, symbols.length);
    for (let i = 0; i < batch; i++) {
      const symbol = symbols[this.liveIndex % symbols.length];
      this.liveIndex = (this.liveIndex + 1) % symbols.length;
      const quote = await marketDataService.getQuote(symbol);
      if (quote) quotes.set(symbol, quote);
    }
    return quotes;
  }

  async broadcast() {
    if (!this.io) return;
    this.io.emit('market-update', await Stock.find({}, LIST_FIELDS).lean());
  }

  // Saves a market event and, in simulated mode, moves the prices of its sectors
  async createEvent({ title, description, type, sectors, impact, durationMs, source = 'admin' }) {
    const event = await this.exclusive(async () => {
      const news = new MarketEvent({
        title, description, type, sectors, impact, source,
        endTime: new Date(Date.now() + durationMs)
      });
      await news.validate();

      if (this.mode === 'simulated' && sectors.length && impact) {
        const date = today();
        const stocks = await Stock.find({ sector: { $in: sectors } }, 'price dayOpen dayDate').lean();
        const updates = stocks.map((stock) => {
          const dayOpen = stock.dayDate === date && stock.dayOpen > 0 ? stock.dayOpen : stock.price;
          const price = Math.max(0.01, roundMoney(stock.price * (1 + impact / 100)));
          return priceUpdate(stock, price, dayOpen, date);
        });
        if (updates.length) await Stock.bulkWrite(updates);
      }
      // Saved after the prices move, so nobody can read the news and trade at the old price
      return news.save();
    });

    if (this.io) this.io.emit('market-event', event.toObject());
    await this.broadcast();
    return event;
  }

  async createRandomEvent() {
    const available = await Stock.distinct('sector');
    const sectors = SECTORS.filter((s) => available.includes(s));
    if (!sectors.length) return null;
    const sector = sectors[Math.floor(Math.random() * sectors.length)];
    return this.createEvent({
      ...newsTemplates.pick(sector),
      sectors: [sector],
      durationMs: 15 * 60 * 1000,
      source: 'auto'
    });
  }

  async expireEvents() {
    await MarketEvent.updateMany({ active: true, endTime: { $lte: new Date() } }, { active: false });
  }
}

module.exports = new MarketSimulator();
module.exports.nextPrice = nextPrice;
module.exports.LIST_FIELDS = LIST_FIELDS;
