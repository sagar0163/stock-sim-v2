const express = require('express');
const db = require('../db');
const router = express.Router();
const results = require('../services/resultsService');
const MarketEvent = require('../models/MarketEvent');
const Stock = require('../models/Stock');
const marketSimulator = require('../services/marketSimulator');
const economy = require('../services/economyService');
const policy = require('../services/policyService');
const banks = require('../services/bankService');
const pricing = require('../services/pricing');
const growth = require('../services/growthService');
const { auth, requireAdmin } = require('../middleware/auth');
const { SECTORS, MARKET, STARTING_BALANCE, GROWTH, GAME_YEAR_DAYS, USD_INR_RATE } = require('../config/game');
const { HttpError, asyncHandler } = require('../utils/errors');
const { roundMoney } = require('../utils/money');
const validate = require('../utils/validate');

const MIN_DURATION = 60 * 1000;
const MAX_DURATION = 7 * 24 * 60 * 60 * 1000;

const latest = (where, params, limit) =>
  MarketEvent.find(where, params, { order: 'start_time DESC, id DESC', tail: `LIMIT ${limit}` });

// Where prices come from, so that the app can say so
router.get('/status', (req, res) => {
  res.json({
    mode: marketSimulator.mode, tickMs: MARKET.tickMs, sectors: SECTORS, costs: pricing.costs(),
    startingBalance: STARTING_BALANCE, gameYearDays: GAME_YEAR_DAYS, usdInr: USD_INR_RATE
  });
});

// Which companies report their results next
router.get('/calendar', asyncHandler(async (req, res) => {
  res.json({ calendar: await results.calendar() });
}));

// The central bank's policy rate and rules
router.get('/central-bank', asyncHandler(async (req, res) => {
  res.json(await policy.status());
}));

// The commercial banks and what they offer
router.get('/banks', asyncHandler(async (req, res) => {
  res.json(await banks.offers());
}));

// Where the money is
router.get('/economy', asyncHandler(async (req, res) => {
  res.json(await economy.summary());
}));

// Get active market events
router.get('/events', asyncHandler(async (req, res) => {
  res.json(await latest('active AND end_time > $1', [new Date()], 50));
}));

// Latest news, including events that have ended
router.get('/news', asyncHandler(async (req, res) => {
  res.json(await latest('', [], 20));
}));

// How fast the money supply grows, and where that figure comes from
router.get('/growth', asyncHandler(async (req, res) => {
  const state = await growth.current();
  const { totalSupply } = await economy.summary();
  res.json({
    ratePercent: state.ratePercent,
    source: state.source,
    setAt: state.setAt || null,
    lastIssuedDay: state.lastIssuedDay || null,
    // What one day's issue comes to at the present supply
    dailyIssue: growth.dailyCents(Math.round(totalSupply * 100), state.ratePercent) / 100,
    limits: { min: GROWTH.minPercent, max: GROWTH.maxPercent, maxStep: GROWTH.maxStepPercent }
  });
}));

// Set the yearly growth rate from the latest published GDP figure (admin only)
router.put('/growth', auth, requireAdmin, asyncHandler(async (req, res) => {
  const source = validate.text(req.body.source, 'Source', { max: 300 });
  const state = await growth.setRate(req.body.ratePercent, source);
  res.json({ ratePercent: state.ratePercent, source: state.source, setAt: state.setAt });
}));

// Create market event (admin only)
router.post('/events', auth, requireAdmin, asyncHandler(async (req, res) => {
  const { sectors = [], impact = 0, duration = 60 * 60 * 1000 } = req.body;
  const title = validate.text(req.body.title, 'Title', { max: 120 });
  const description = validate.text(req.body.description, 'Description', { max: 500 });
  const type = validate.oneOf(req.body.type, 'type', ['positive', 'negative', 'neutral'], 'neutral');

  if (!Array.isArray(sectors) || sectors.some((s) => !SECTORS.includes(s))) {
    throw new HttpError(400, 'sectors must be a list of known sectors');
  }
  if (typeof impact !== 'number' || !Number.isFinite(impact) || Math.abs(impact) > 20) {
    throw new HttpError(400, 'impact must be a number from -20 to 20');
  }
  if (!Number.isInteger(duration) || duration < MIN_DURATION || duration > MAX_DURATION) {
    throw new HttpError(400, 'duration must be from 1 minute to 7 days, in milliseconds');
  }

  const event = await marketSimulator.createEvent({
    title, description, type, impact, sectors: [...new Set(sectors)], durationMs: duration
  });
  res.status(201).json(event);
}));

// End event (admin only)
router.delete('/events/:id', auth, requireAdmin, asyncHandler(async (req, res) => {
  const [event] = await MarketEvent.updateById(validate.objectId(req.params.id), { active: false, endTime: new Date() });
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  res.json({ message: 'Event ended' });
}));

// Get market stats
router.get('/stats', asyncHandler(async (req, res) => {
  const groups = await db.rows(
    'SELECT sector AS _id, count(*) AS count, sum(change_percent) AS total FROM stocks GROUP BY sector ORDER BY sector'
  );
  const totalStocks = groups.reduce((sum, g) => sum + g.count, 0);
  const totalChange = groups.reduce((sum, g) => sum + g.total, 0);

  res.json({
    totalStocks,
    marketChange: totalStocks ? roundMoney(totalChange / totalStocks) : 0,
    sectors: Object.fromEntries(groups.map((g) => [g._id, { count: g.count, avgChange: roundMoney(g.total / g.count) }]))
  });
}));

module.exports = router;
