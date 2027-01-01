const Stock = require('../models/Stock');
const MarketEvent = require('../models/MarketEvent');
const marketDataService = require('./marketDataService');
const newsTemplates = require('./newsTemplates');
const stories = require('./storyService');
const loans = require('./loanService');
const results = require('./resultsService');
const shorts = require('./shortService');
const pricing = require('./pricing');
const history = require('./historyService');
const orders = require('./orderService');
const dividends = require('./dividendService');
const lifecycle = require('./lifecycleService');
const growth = require('./growthService');
const bots = require('./botService');
const { MARKET, SECTORS } = require('../config/game');
const { roundMoney } = require('../utils/money');
const { exclusive } = require('../utils/queue');

// k, how strongly orders move the price, lets the web app show what an order will come to
const LIST_FIELDS = 'symbol name price previousPrice change changePercent dayOpen dayDate volume sector k status';

// Quotes fetched per tick in live mode; the free tier allows 60 a minute
const LIVE_QUOTES_PER_TICK = 4;

const PRICE_FIELDS = 'symbol sector price dayOpen dayDate ref k issued makerShares';

// Standard normal random number (Box-Muller)
const gaussian = () =>
  Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

// The random moves of one step. Companies move partly with the whole market and with their
// sector, so each call of the result returns a standard normal number that is related to
// the others.
const shocks = (random = gaussian) => {
  const { marketShare, sectorShare } = MARKET;
  const market = random();
  const sectors = new Map();
  return (sector) => {
    if (!sectors.has(sector)) sectors.set(sector, random());
    return Math.sqrt(marketShare) * market
      + Math.sqrt(sectorShare) * sectors.get(sector)
      + Math.sqrt(1 - marketShare - sectorShare) * random();
  };
};

// The next simulated price, unrounded: a random step with no pull in either direction, so
// that no buying rule can expect to profit. A price that reaches the daily limit stays there
// until the next day: if it bounced back, buying at the lower limit would be close to a sure win.
const nextPrice = (price, dayOpen, shock = gaussian()) => {
  const { upper, lower } = pricing.limits(dayOpen);
  const shown = pricing.priceOf(price);
  if (shown >= upper || shown <= lower) return price;
  const moved = price * (1 + MARKET.tickVolatility * shock);
  return Math.max(0.01, Math.min(upper, Math.max(lower, moved)));
};

// Sets a stock's price from its new middle value, keeping the market maker's figures in step
const priceUpdate = (stock, mid, dayOpen, date) => {
  const price = pricing.priceOf(mid);
  const change = roundMoney(price - dayOpen);
  return {
    updateOne: {
      filter: { _id: stock._id },
      update: {
        $set: {
          price,
          ...(pricing.isListed(stock) && { ref: pricing.refFor(mid, stock.k, pricing.netSold(stock)) }),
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
  }

  get mode() {
    return marketDataService.isEnabled() ? 'live' : 'simulated';
  }

  setSocketIO(io) {
    this.io = io;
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

    // Price changes share a queue with trades, so that neither overwrites the other
    await exclusive(async () => {
      const date = pricing.dayKey();
      const stocks = await Stock.find({}, PRICE_FIELDS).lean();
      const updates = [];
      const shockFor = shocks();

      for (const stock of stocks) {
        if (quotes) {
          // Live mode never invents prices: a stock without a new quote keeps its price
          const quote = quotes.get(stock.symbol);
          if (quote) updates.push(priceUpdate(stock, roundMoney(quote.price), quote.previousClose, date));
        } else {
          const dayOpen = pricing.openOf(stock, date);
          const mid = pricing.isListed(stock) ? pricing.midOf(stock) : stock.price;
          updates.push(priceUpdate(stock, nextPrice(mid, dayOpen, shockFor(stock.sector)), dayOpen, date));
        }
      }

      if (updates.length) await Stock.bulkWrite(updates, { ordered: false });
      await history.record(date);
    });

    await lifecycle.maybeRun();
    await growth.maybeRun();
    await bots.maybeRun();
    await stories.maybeRun((news) => this.publishStory(news)).catch((error) => console.error('Error telling a story:', error));
    await loans.maybeRun();
    await shorts.maybeRun().catch((error) => console.error('Error checking short positions:', error));
    await dividends.maybeRun().catch((error) => console.error('Error paying dividends:', error));
    await results.maybeRun().catch((error) => console.error('Error publishing results:', error));
    await orders.run();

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
    // Without database ids: the app knows companies by symbol, and random ids do not compress
    this.io.emit('market-update', (await Stock.find({}, `-_id ${LIST_FIELDS}`).lean()).map(pricing.listing));
  }

  // Saves a market event and, in simulated mode, moves the prices of its sectors
  // One part of a story: each sector it touches moves by its own amount
  async publishStory({ title, description, moves }) {
    const moved = moves.filter((m) => Math.abs(m.percent) >= 0.05);
    const size = moved.reduce((most, m) => (Math.abs(m.percent) > Math.abs(most) ? m.percent : most), 0);
    return this.createEvent({
      title, description, source: 'story',
      type: 'neutral',
      sectors: moves.some((m) => m.symbol) ? ['Finance'] : moves.map((m) => m.sector),
      moves: moved.map((m) => ({ ...m, percent: Math.round(m.percent * 100) / 100 })),
      impact: Math.max(-20, Math.min(20, Math.round(size * 100) / 100)),
      durationMs: 60 * 60 * 1000
    });
  }

  async createEvent({ title, description, type, sectors, impact, moves, durationMs, source = 'admin' }) {
    // Without separate moves, every named sector moves by the same amount
    const percents = new Map((moves || sectors.map((sector) => ({ sector, percent: impact }))).map((m) => [m.symbol || m.sector, m.percent]));
    const event = await exclusive(async () => {
      const news = new MarketEvent({
        title, description, type, sectors, impact, moves, source,
        endTime: new Date(Date.now() + durationMs)
      });
      await news.validate();

      if (this.mode === 'simulated' && [...percents.values()].some(Boolean)) {
        const date = pricing.dayKey();
        const names = [...percents.keys()];
        const stocks = await Stock.find({ $or: [{ sector: { $in: names } }, { symbol: { $in: names } }] }, PRICE_FIELDS).lean();
        const updates = stocks
          // News cannot move a price that has stopped for the day, or move one past the limit
          .filter((stock) => percents.has(stock.symbol) || !pricing.isHalted(stock, date))
          .map((stock) => {
            const dayOpen = pricing.openOf(stock, date);
            const { upper, lower } = pricing.limits(dayOpen);
            const mid = pricing.isListed(stock) ? pricing.midOf(stock) : stock.price;
            // News about one company is not held back by the daily limit, or the rest of it would
            // be there for the taking. Its day then counts from the new price.
            const own = percents.has(stock.symbol);
            const wanted = mid * (1 + percents.get(own ? stock.symbol : stock.sector) / 100);
            const moved = own ? wanted : Math.max(lower, Math.min(upper, wanted));
            const price = Math.max(0.01, moved);
            const beyond = own && (price >= upper || price <= lower);
            return priceUpdate(stock, price, beyond ? pricing.priceOf(price) : dayOpen, date);
          });
        if (updates.length) await Stock.bulkWrite(updates);
      }
      // Saved after the prices move, so nobody can read the news and trade at the old price
      return news.save();
    });

    // News can carry a price past waiting orders
    await orders.run();
    if (this.io) this.io.emit('market-event', event.toObject());
    await this.broadcast();
    return event;
  }

  async createRandomEvent() {
    const available = await Stock.distinct('sector');
    const sectors = SECTORS.filter((s) => available.includes(s));
    if (!sectors.length) return null;
    const sector = sectors[Math.floor(Math.random() * sectors.length)];
    const news = newsTemplates.pick(sector);
    return this.createEvent({
      ...news,
      impact: Math.round(news.impact * MARKET.autoNewsScale * 100) / 100,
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
module.exports.shocks = shocks;
module.exports.LIST_FIELDS = LIST_FIELDS;
