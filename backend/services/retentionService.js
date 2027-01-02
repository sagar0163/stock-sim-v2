// Clears away old records that nothing reads any more, once a day. Money is never involved:
// the ledger, players' own history and purchases are all kept.
const db = require('../db');
const { dayKey } = require('./valuationService');

// Opening values are read back to the start of the week; news and finished orders are only
// ever listed newest first
const KEEP_DAYS = { snapshots: 35, news: 90, orders: 90 };
const DAY_MS = 24 * 60 * 60 * 1000;

let done = null;

const maybeRun = async (now = new Date()) => {
  if (done === dayKey(now)) return 0;
  const before = (days) => new Date(now.getTime() - days * DAY_MS);
  const removed = await Promise.all([
    db.query('DELETE FROM snapshots WHERE date < $1', [dayKey(before(KEEP_DAYS.snapshots))]),
    db.query('DELETE FROM market_events WHERE coalesce(end_time, start_time) < $1', [before(KEEP_DAYS.news)]),
    db.query("DELETE FROM orders WHERE status <> 'open' AND created_at < $1", [before(KEEP_DAYS.orders)])
  ]);
  done = dayKey(now);
  return removed.reduce((sum, r) => sum + r.rowCount, 0);
};

module.exports = { maybeRun, KEEP_DAYS };
