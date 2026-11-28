const axios = require('axios');

// Live quotes from Finnhub. Only used when FINNHUB_API_KEY is set.
class MarketDataService {
  isEnabled() {
    return Boolean(process.env.FINNHUB_API_KEY);
  }

  // Returns { price, previousClose } or null when there is no usable quote
  async getQuote(symbol) {
    try {
      const { data } = await axios.get('https://finnhub.io/api/v1/quote', {
        params: { symbol },
        // A header keeps the key out of URLs and therefore out of logs
        headers: { 'X-Finnhub-Token': process.env.FINNHUB_API_KEY },
        timeout: 5000
      });
      if (!(data.c > 0)) return null;
      return { price: data.c, previousClose: data.pc > 0 ? data.pc : data.c };
    } catch (error) {
      console.error(`Error fetching quote for ${symbol}: ${error.message}`);
      return null;
    }
  }
}

module.exports = new MarketDataService();
