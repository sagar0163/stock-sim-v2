const express = require('express');
const router = express.Router();
const Stock = require('../models/Stock');
const pricing = require('../services/pricing');
const history = require('../services/historyService');
const dividends = require('../services/dividendService');
const results = require('../services/resultsService');
const db = require('../db');
const { MARKET } = require('../config/game');
const { LIST_FIELDS } = require('../services/marketSimulator');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');
const { fromCents } = require('../utils/money');

// Companies that tie stay in the order they were listed
const SORTS = {
  symbol: 'symbol',
  price_asc: 'price, seq',
  price_desc: 'price DESC, seq',
  gainers: 'change_percent DESC, seq',
  losers: 'change_percent, seq'
};

// Recent prices only, as plain numbers, to keep list responses small
const listWithSpark = async (where, params, { order, tail }) => {
  const columns = LIST_FIELDS.split(' ').map((field) => Stock.column(field)).join(', ');
  const rows = await db.rows(
    `SELECT ${columns},
       jsonb_path_query_array(price_history, '$[last - ${MARKET.sparkPoints - 1} to last]') AS price_history
     FROM stocks${where ? ` WHERE ${where}` : ''} ORDER BY ${order} ${tail}`, params
  );
  const stocks = rows.map((row) => Stock.read(row));
  // __v is only part of a company's own page
  return stocks.map(({ priceHistory = [], __v, ...stock }) => ({ ...pricing.listing(stock), spark: priceHistory.map((p) => p.price) }));
};

// The text is looked for as it is, ignoring case: nothing in it is a pattern
const SEARCH = 'strpos(lower(symbol), lower($1)) > 0 OR strpos(lower(name COLLATE "default"), lower($1)) > 0';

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
  const filter = sector ? 'sector = $1' : '';
  const params = sector ? [sector] : [];

  const [stocks, total] = await shared(JSON.stringify([page, limit, sector, sort]), () => Promise.all([
    listWithSpark(filter, params, { order: SORTS[sort], tail: `LIMIT ${limit} OFFSET ${(page - 1) * limit}` }),
    Stock.count(filter, params)
  ]));

  res.json({ stocks, total, totalPages: Math.ceil(total / limit), currentPage: page });
}));

// Get movers (top gainers/losers)
router.get('/movers', asyncHandler(async (req, res) => {
  const [gainers, losers] = await Promise.all([
    listWithSpark('change_percent > 0', [], { order: SORTS.gainers, tail: 'LIMIT 5' }),
    listWithSpark('change_percent < 0', [], { order: SORTS.losers, tail: 'LIMIT 5' })
  ]);
  res.json({ gainers, losers });
}));

// Get sectors
router.get('/meta/sectors', asyncHandler(async (req, res) => {
  res.json((await Stock.sectors()).sort());
}));

// Get all stock prices (for portfolio calculation)
router.get('/prices/all', asyncHandler(async (req, res) => {
  const stocks = await Stock.find('', [], { fields: ['symbol', 'price'] });
  res.json(Object.fromEntries(stocks.map((s) => [s.symbol, s.price])));
}));

// Search stocks
router.get('/search/:query', asyncHandler(async (req, res) => {
  const query = validate.text(req.params.query, 'Search', { max: 50 });
  res.json(await listWithSpark(SEARCH, [query], { order: SORTS.symbol, tail: 'LIMIT 10' }));
}));

// What an order would cost or pay right now. Account limits are checked when it is placed.
router.get('/:symbol/quote', asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  const side = validate.oneOf(req.query.side, 'side', ['buy', 'sell'], 'buy');
  const quantity = validate.quantity(req.query.quantity === undefined || req.query.quantity === '' ? 1 : Number(req.query.quantity));
  const stock = await Stock.findOne('symbol = $1', [symbol], { fields: Stock.withoutHistory });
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
  if (!await Stock.exists('symbol = $1', [symbol])) {
    throw new HttpError(404, 'Stock not found');
  }
  res.json(await history.series(symbol, days));
}));

// Get stock by symbol, including its price history
router.get('/:symbol', asyncHandler(async (req, res) => {
  const hidden = ['ref', 'k', 'issued', 'makerShares', 'dividendPeriod', 'totalReturn'];
  const stock = await Stock.findOne('symbol = $1', [validate.symbol(req.params.symbol)],
    { fields: [...Stock.columns.keys()].filter((f) => !hidden.includes(f)) });
  if (!stock) {
    throw new HttpError(404, 'Stock not found');
  }
  res.json({ ...stock, dividend: dividends.describe(stock), results: results.describe(stock) });
}));

module.exports = router;
