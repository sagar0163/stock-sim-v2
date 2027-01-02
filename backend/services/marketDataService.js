const axios = require('axios');

// Live quotes from Finnhub. Only used when FINNHUB_API_KEY is set.
// A trade is made only at a price this new. An older one may be far from the real market, and
// trading at it would be free money for anyone who can see the real one.
const MAX_AGE_MS = 2 * 60 * 1000;
// A quote is asked for again after this long, which keeps within the provider's limits
const REUSE_MS = 10 * 1000;

class MarketDataService {
  recent = new Map();

  isEnabled() {
    return Boolean(process.env.FINNHUB_API_KEY);
  }

  // The price to trade at, or null when there is no current one, as when the exchange is closed
  async freshQuote(symbol, now = Date.now()) {
    let held = this.recent.get(symbol);
    if (!held || now - held.at > REUSE_MS) {
      held = { at: now, quote: await this.getQuote(symbol) };
      this.recent.set(symbol, held);
    }
    return held.quote && now - held.quote.asOf <= MAX_AGE_MS ? held.quote : null;
  }

  // Returns { price, previousClose, asOf } or null when there is no usable quote
  async getQuote(symbol) {
    try {
      const { data } = await axios.get('https://finnhub.io/api/v1/quote', {
        params: { symbol },
        // A header keeps the key out of URLs and therefore out of logs
        headers: { 'X-Finnhub-Token': process.env.FINNHUB_API_KEY },
        timeout: 5000
      });
      if (!(data.c > 0)) return null;
      return { price: data.c, previousClose: data.pc > 0 ? data.pc : data.c, asOf: data.t * 1000 };
    } catch (error) {
      console.error(`Error fetching quote for ${symbol}: ${error.message}`);
      return null;
    }
  }
}

module.exports = new MarketDataService();
