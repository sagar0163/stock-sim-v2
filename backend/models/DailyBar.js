const db = require('../db');
const Table = require('../db/table');

// One company's prices over one day (UTC). The symbol "*" is the average of all companies.
const DailyBar = new Table('daily_bars', { fields: ['symbol', 'date', 'open', 'high', 'low', 'close'], key: ['symbol', 'date'] });

const COLUMNS = 'symbol text, date text, open float8, high float8, low float8, close float8';

// Many new bars at once
DailyBar.insertMany = async (bars) => {
  await db.query(
    `INSERT INTO daily_bars SELECT * FROM jsonb_to_recordset($1) AS b(${COLUMNS})`, [JSON.stringify(bars)]
  );
};

// Adds the present price to each day's bar, opening it if it is the first of the day
DailyBar.addPrices = async (date, prices) => {
  await db.query(
    `INSERT INTO daily_bars (symbol, date, open, high, low, close)
     SELECT symbol, $1, price, price, price, price FROM jsonb_to_recordset($2) AS p(symbol text, price float8)
     ON CONFLICT (symbol, date) DO UPDATE SET
       high = greatest(daily_bars.high, excluded.high), low = least(daily_bars.low, excluded.low), close = excluded.close`,
    [date, JSON.stringify(prices)]
  );
};

module.exports = DailyBar;
