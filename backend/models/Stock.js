const db = require('../db');
const Table = require('../db/table');
const { SECTORS, MARKET } = require('../config/game');

const withDates = (points) => points.map((p) => (p.timestamp ? { ...p, timestamp: new Date(p.timestamp) } : p));

// A company's shares. `ref` and `k` are the market maker's pricing (services/pricing.js), missing
// until the stock is listed; `issued` is the shares in existence and `makerShares` those the
// market maker holds. Change is measured from the first price of the current day (UTC).
const Stock = new Table('stocks', {
  fields: ['_id', 'symbol', 'name', 'price', 'ref', 'k', 'issued', 'makerShares', 'status', 'distressDays',
    'listedAt', 'bank', 'previousPrice', 'change', 'changePercent', 'dayOpen', 'dividendPeriod', 'results',
    'totalReturn', 'dayDate', 'volume', 'sector', 'marketCap', 'description', 'priceHistory', 'lastUpdated'],
  types: { results: 'json', priceHistory: 'json' },
  defaults: {
    status: 'active', distressDays: 0, previousPrice: 0, change: 0, changePercent: 0, dayOpen: 0, dayDate: '',
    totalReturn: 1, volume: 0, marketCap: 'N/A', description: '', priceHistory: () => [], lastUpdated: () => new Date()
  },
  fixed: { __v: 0 },
  order: 'seq',
  revive: (stock) => (stock.priceHistory ? { ...stock, priceHistory: withDates(stock.priceHistory) } : stock)
});

// Every field but the price history, which is long and rarely wanted
Stock.withoutHistory = [...Stock.columns.keys()].filter((f) => f !== 'priceHistory');

const insert = Stock.insert.bind(Stock);

// The stock as it will be saved. Throws if it cannot be.
Stock.check = (data) => {
  const stock = {
    ...data,
    symbol: String(data.symbol || '').trim().toUpperCase(),
    priceHistory: (data.priceHistory || []).map((p) => ({ price: p.price, timestamp: p.timestamp || new Date() }))
  };
  if (!stock.symbol || !stock.name || !(stock.price >= 0) || !SECTORS.includes(stock.sector)) {
    throw new Error(`Stock ${stock.symbol || data.name} is not valid`);
  }
  return stock;
};
Stock.insert = (data, options) => insert(Stock.check(data), options);

Stock.sectors = async () => (await db.rows('SELECT DISTINCT sector FROM stocks ORDER BY sector')).map((r) => r.sector);

// New prices for many stocks in one statement. Each item is { _id, set, point, volume,
// clearHistory }: properties to set, a price to add to the history, and shares traded.
// A `ref` or `k` that is not given is left as it is.
Stock.bulkWrite = async (updates) => {
  await db.query(
    `UPDATE stocks s SET
       price = u.price,
       ref = coalesce(u.ref, s.ref),
       k = coalesce(u.k, s.k),
       previous_price = u."previousPrice",
       day_open = u."dayOpen",
       day_date = coalesce(u."dayDate", s.day_date),
       change = u.change,
       change_percent = u."changePercent",
       last_updated = coalesce(u."lastUpdated", s.last_updated),
       volume = s.volume + coalesce(u.volume, 0),
       price_history = CASE
         WHEN u."clearHistory" THEN '[]'::jsonb
         WHEN u.point IS NULL THEN s.price_history
         ELSE jsonb_path_query_array(s.price_history || jsonb_build_array(u.point),
           '$[last - $keep to last]', jsonb_build_object('keep', $2::int - 1))
       END
     FROM jsonb_to_recordset($1) AS u(id text, price float8, ref float8, k float8, "previousPrice" float8,
       "dayOpen" float8, "dayDate" text, change float8, "changePercent" float8, "lastUpdated" timestamptz,
       volume bigint, "clearHistory" boolean, point jsonb)
     WHERE s.id = u.id`,
    [JSON.stringify(updates.map(({ _id, set, ...rest }) => ({ id: _id, ...set, ...rest }))), MARKET.historyPoints]
  );
};

module.exports = Stock;
