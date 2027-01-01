const express = require('express');
const router = express.Router();
const Stock = require('../models/Stock');
const pricing = require('../services/pricing');
const history = require('../services/historyService');
const dividends = require('../services/dividendService');
const results = require('../services/resultsService');
const { MARKET } = require('../config/game');
const { LIST_FIELDS } = require('../services/marketSimulator');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');
const { fromCents } = require('../utils/money');

const SORTS = {
  symbol: { symbol: 1 },
  price_asc: { price: 1 },
  price_desc: { price: -1 },
  gainers: { changePercent: -1 },
  losers: { changePercent: 1 }
};

// Recent prices only, as plain numbers, to keep list responses small
const listWithSpark = async (query) => {
  const fields = Object.fromEntries(LIST_FIELDS.split(' ').map((field) => [field, 1]));
  const stocks = await query
    .select({ ...fields, priceHistory: { $slice: -MARKET.sparkPoints } })
    .lean();
  return stocks.map(({ priceHistory = [], ...stock }) => ({ ...pricing.listing(stock), spark: priceHistory.map((p) => p.price) }));
};

const searchFilter = (query) => {
  const pattern = validate.escapeRegex(validate.text(query, 'Search', { max: 50 }));
  return { $or: [{ symbol: { $regex: pattern, $options: 'i' } }, { name: { $regex: pattern, $options: 'i' } }] };
};

// Requests for the same list that arrive while one is being read share its answer
const reading = new Map();
const shared = (key, read) => {
  if (!reading.has(key)) reading.set(key, read().finally(() => reading.delete(key)));
  return reading.get(key);
};

// Get all stocks
router.get('/', asyncHandler(async (req, res) => {
  const page = validate.integer(req.query.page, 'page', { min: 1, max: 10000, fallback: 1 });
  const limit = validate.integer(req.query.limit, 'limit', { min: 1, max: 600, fallback: 20 });
  const sector = validate.optionalText(req.query.sector, 'sector', { max: 50 });
  const sort = validate.oneOf(req.query.sort, 'sort', Object.keys(SORTS), 'symbol');
  const filter = sector ? { sector } : {};

  const [stocks, total] = await shared(JSON.stringify([page, limit, sector, sort]), () => Promise.all([
    listWithSpark(Stock.find(filter).sort(SORTS[sort]).skip((page - 1) * limit).limit(limit)),
    Stock.countDocuments(filter)
  ]));

  res.json({ stocks, total, totalPages: Math.ceil(total / limit), currentPage: page });
}));

// Get movers (top gainers/losers)
router.get('/movers', asyncHandler(async (req, res) => {
  const [gainers, losers] = await Promise.all([
    listWithSpark(Stock.find({ changePercent: { $gt: 0 } }).sort(SORTS.gainers).limit(5)),
    listWithSpark(Stock.find({ changePercent: { $lt: 0 } }).sort(SORTS.losers).limit(5))
  ]);
  res.json({ gainers, losers });
}));

// Get sectors
router.get('/meta/sectors', asyncHandler(async (req, res) => {
  res.json((await Stock.distinct('sector')).sort());
}));

// Get all stock prices (for portfolio calculation)
router.get('/prices/all', asyncHandler(async (req, res) => {
  const stocks = await Stock.find({}, 'symbol price').lean();
  res.json(Object.fromEntries(stocks.map((s) => [s.symbol, s.price])));
}));

// Search stocks
router.get('/search/:query', asyncHandler(async (req, res) => {
  res.json(await listWithSpark(Stock.find(searchFilter(req.params.query)).sort(SORTS.symbol).limit(10)));
}));

// What an order would cost or pay right now. Account limits are checked when it is placed.
router.get('/:symbol/quote', asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  const side = validate.oneOf(req.query.side, 'side', ['buy', 'sell'], 'buy');
  const quantity = validate.quantity(req.query.quantity === undefined || req.query.quantity === '' ? 1 : Number(req.query.quantity));
  const stock = await Stock.findOne({ symbol }, '-priceHistory').lean();
  if (!stock) {
    throw new HttpError(404, 'Stock not found');
  }
  const terms = pricing.quote(stock, side, quantity);
  res.json({
    symbol,
    side,
    quantity,
    price: stock.price,
    averagePrice: fromCents(terms.gross) / quantity,
    fee: fromCents(terms.fee),
    total: fromCents(terms.total),
    priceAfter: pricing.priceOf(terms.midAfter),
    halted: pricing.isHalted(stock)
  });
}));

// Daily history, with the average of all companies on the same days
router.get('/:symbol/daily', asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  const days = validate.integer(req.query.days, 'days', { min: 2, max: 365, fallback: 365 });
  if (!await Stock.exists({ symbol })) {
    throw new HttpError(404, 'Stock not found');
  }
  res.json(await history.series(symbol, days));
}));

// Get stock by symbol, including its price history
router.get('/:symbol', asyncHandler(async (req, res) => {
  const stock = await Stock.findOne({ symbol: validate.symbol(req.params.symbol) }, '-ref -k -issued -makerShares -dividendPeriod -totalReturn').lean();
  if (!stock) {
    throw new HttpError(404, 'Stock not found');
  }
  res.json({ ...stock, dividend: dividends.describe(stock), results: results.describe(stock) });
}));

module.exports = router;
