const Stock = require('../models/Stock');
const MarketEvent = require('../models/MarketEvent');
const marketDataService = require('./marketDataService');
const newsTemplates = require('./newsTemplates');
const stories = require('./storyService');
const loans = require('./loanService');
const results = require('./resultsService');
const shorts = require('./shortService');
const pricing = require('./pricing');
const drift = require('./driftService');
const retention = require('./retentionService');
const Bank = require('../models/Bank');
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
const LIST_FIELDS = '_id symbol name price previousPrice change changePercent dayOpen dayDate volume sector k status';

// Quotes fetched per tick in live mode; the free tier allows 60 a minute
const LIVE_QUOTES_PER_TICK = 4;

const PRICE_FIELDS = ['_id', 'symbol', 'sector', 'price', 'dayOpen', 'dayDate', 'ref', 'k', 'issued', 'makerShares', 'results'];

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

// The next simulated price, unrounded: a random step on top of a small upward drift (see
// driftService), the same whatever the price has done, so that no buying rule does better than
// holding. A price that reaches the daily limit stays there
// until the next day: if it bounced back, buying at the lower limit would be close to a sure win.
const nextPrice = (price, dayOpen, shock = gaussian(), drift = 0) => {
  const { upper, lower } = pricing.limits(dayOpen);
  const shown = pricing.priceOf(price);
  if (shown >= upper || shown <= lower) return price;
  const moved = price * (1 + drift + MARKET.tickVolatility * shock);
  return Math.max(0.01, Math.min(upper, Math.max(lower, moved)));
};

// Sets a stock's price from its new middle value, keeping the market maker's figures in step
const priceUpdate = (stock, mid, dayOpen, date) => {
  const price = pricing.priceOf(mid);
  const change = roundMoney(price - dayOpen);
  return {
    _id: stock._id,
    set: {
      price,
      ...(pricing.isListed(stock) && { ref: pricing.refFor(mid, stock.k, pricing.netSold(stock)) }),
      previousPrice: stock.price,
      dayOpen,
      dayDate: date,
      change,
      changePercent: dayOpen > 0 ? roundMoney((change / dayOpen) * 100) : 0,
      lastUpdated: new Date()
    },
    point: { price, timestamp: new Date() },
    volume: Math.floor(Math.random() * 10000)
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
    this.intervalMs = intervalMs;
    this.pricedAt = Date.now();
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

  // True when a running market has not saved prices for a long time
  stalled() {
    return Boolean(this.running) && Date.now() - this.pricedAt > Math.max(60000, this.intervalMs * 6);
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
      const stocks = await Stock.find('', [], { fields: PRICE_FIELDS });
      const updates = [];
      const shockFor = shocks();
      const styles = new Map((await Bank.find('failed_at IS NULL')).map((b) => [b.symbol, b.style]));

      for (const stock of stocks) {
        if (quotes) {
          // Live mode never invents prices: a stock without a new quote keeps its price
          const quote = quotes.get(stock.symbol);
          if (quote) updates.push(priceUpdate(stock, roundMoney(quote.price), quote.previousClose, date));
        } else {
          const dayOpen = pricing.openOf(stock, date);
          const mid = pricing.isListed(stock) ? pricing.midOf(stock) : stock.price;
          const tilt = drift.perTick({ bankStyle: styles.get(stock.symbol), banks: styles.size, stock });
          updates.push(priceUpdate(stock, nextPrice(mid, dayOpen, shockFor(stock.sector), tilt), dayOpen, date));
        }
      }

      if (updates.length) await Stock.bulkWrite(updates);
      await history.record(date);
    });
    this.pricedAt = Date.now();

    // Each step stands alone, so that one that fails does not stop the ones after it
    const step = async (doing, work) => {
      try {
        await work();
      } catch (error) {
        console.error(`Error ${doing}:`, error);
      }
    };
    await step('listing and delisting companies', () => lifecycle.maybeRun());
    await step('growing the money supply', () => growth.maybeRun());
    await step('running the bot traders', () => bots.maybeRun());
    await step('telling a story', () => stories.maybeRun((news) => this.publishStory(news)));
    await step('checking loans', () => loans.maybeRun());
    await step('checking short positions', () => shorts.maybeRun());
    await step('paying dividends', () => dividends.maybeRun());
    await step('publishing results', () => results.maybeRun());
    await step('filling waiting orders', () => orders.run());
    await step('clearing old records', () => retention.maybeRun());

    await this.broadcast();
  }

  async fetchQuotes() {
    const symbols = (await Stock.find('', [], { fields: ['symbol'], order: 'symbol' })).map((s) => s.symbol);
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
    this.io.emit('market-update', (await Stock.find('', [], { fields: LIST_FIELDS.split(' ') })).map(({ _id, __v, ...stock }) => pricing.listing(stock)));
  }

  // Saves a market event and, in simulated mode, moves the prices of its sectors
  // One part of a story: each sector it touches moves by its own amount
  // Saves a story's news and moves the prices. The caller is already in the queue (see
  // storyService.advance), so this must not join it again. Returns what tells the players,
  // to be called once the change is saved.
  async publishStory({ title, description, moves }) {
    const moved = moves.filter((m) => Math.abs(m.percent) >= 0.05);
    const size = moved.reduce((most, m) => (Math.abs(m.percent) > Math.abs(most) ? m.percent : most), 0);
    const event = await this.recordEvent({
      title, description, source: 'story',
      type: 'neutral',
      sectors: moves.some((m) => m.symbol) ? ['Finance'] : moves.map((m) => m.sector),
      moves: moved.map((m) => ({ ...m, percent: Math.round(m.percent * 100) / 100 })),
      impact: Math.max(-20, Math.min(20, Math.round(size * 100) / 100)),
      durationMs: 60 * 60 * 1000
    });
    return () => this.announce(event);
  }

  async createEvent(details) {
    return this.announce(await exclusive(() => this.recordEvent(details)));
  }

  async recordEvent({ title, description, type, sectors, impact, moves, durationMs, source = 'admin' }) {
    // Without separate moves, every named sector moves by the same amount
    const percents = new Map((moves || sectors.map((sector) => ({ sector, percent: impact }))).map((m) => [m.symbol || m.sector, m.percent]));
    const news = {
      title, description, type, sectors, impact, moves, source,
      endTime: new Date(Date.now() + durationMs)
    };
    MarketEvent.validate(news);

    if (this.mode === 'simulated' && [...percents.values()].some(Boolean)) {
      const date = pricing.dayKey();
      const names = [...percents.keys()];
      const stocks = await Stock.find('sector = ANY($1) OR symbol = ANY($1)', [names], { fields: PRICE_FIELDS });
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
    return MarketEvent.insert(news);
  }

  // Tells the players, and fills any order the news carried a price past
  async announce(event) {
    await orders.run().catch((error) => console.error('Error filling waiting orders:', error));
    if (this.io) this.io.emit('market-event', event);
    await this.broadcast().catch((error) => console.error('Error sending prices:', error));
    return event;
  }

  async createRandomEvent() {
    const available = await Stock.sectors();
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
    await MarketEvent.update('active AND end_time <= $1', [new Date()], { active: false });
  }
}

module.exports = new MarketSimulator();
module.exports.nextPrice = nextPrice;
module.exports.shocks = shocks;
module.exports.LIST_FIELDS = LIST_FIELDS;
