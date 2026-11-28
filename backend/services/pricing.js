// The market maker's prices. No database access: see tradeService for the saving.
//
//   mid = ref × e^(k·q)    ref moves at random and with news; q is the shares the maker has sold
//
// An order is priced along that curve, so splitting it up never makes it cheaper.
const { ECONOMY, MARKET } = require('../config/game');
const { roundMoney } = require('../utils/money');
const marketDataService = require('./marketDataService');

// Allows for floating point error when rounding to whole cents
const EPSILON = 1e-6;

// With real prices, orders do not move them and cost nothing extra
const isLive = () => marketDataService.isEnabled();

const dayKey = (date = new Date()) => date.toISOString().slice(0, 10);

// A stock is open for trading once it has shares and a reference price
const isListed = (stock) => stock.ref > 0;

const netSold = (stock) => stock.issued - stock.makerShares;
const midOf = (stock) => stock.ref * Math.exp(stock.k * netSold(stock));
const refFor = (mid, k, sold) => mid / Math.exp(k * sold);
const priceOf = (mid) => Math.max(0.01, roundMoney(mid));

const impactFor = (price) => ECONOMY.impactPerDollar * price;
const sharesToList = (price) => Math.ceil(ECONOMY.makerSharesValue / price);

const limits = (dayOpen) => ({
  upper: roundMoney(dayOpen * (1 + MARKET.dailyLimit)),
  lower: roundMoney(dayOpen * (1 - MARKET.dailyLimit))
});

// The price the day's change is measured from. Before the first tick of a day it is the last price.
const openOf = (stock, date = dayKey()) => (stock.dayDate === date && stock.dayOpen > 0 ? stock.dayOpen : stock.price);

// A price that has reached the daily limit stops all trading until the next day
const isHalted = (stock, date = dayKey()) => {
  if (isLive()) return false;
  const { upper, lower } = limits(openOf(stock, date));
  return stock.dayDate === date && (stock.price >= upper || stock.price <= lower);
};

// What an order costs (buy) or pays (sell), in whole cents, rounded in the maker's favour
const quote = (stock, side, quantity) => {
  const live = isLive() || !isListed(stock);
  const mid = live ? stock.price : midOf(stock);
  const k = live ? 0 : stock.k;
  const spread = live ? 0 : ECONOMY.spread;
  const feeRate = live ? 0 : ECONOMY.feeRate;
  const direction = side === 'buy' ? 1 : -1;

  // The number of shares at the present price that cost the same as this order along the curve
  const units = k ? (direction * Math.expm1(direction * k * quantity)) / k : quantity;
  const exact = mid * units * (1 + (direction * spread) / 2) * 100;
  const gross = side === 'buy' ? Math.ceil(exact - EPSILON) : Math.floor(exact + EPSILON);
  const fee = feeRate ? Math.max(0, Math.ceil(gross * feeRate - EPSILON)) : 0;

  return {
    gross,
    fee,
    // What the player pays, or receives
    total: gross + direction * fee,
    midAfter: mid * Math.exp(direction * k * quantity)
  };
};

// The spread and fee that apply to orders now
const costs = () => (isLive() ? { spread: 0, feeRate: 0 } : { spread: ECONOMY.spread, feeRate: ECONOMY.feeRate });

// What the web app is told about a stock
const listing = (stock) => ({ ...stock, halted: isHalted(stock) });

module.exports = {
  costs, listing, isLive, isListed, dayKey, netSold, midOf, refFor, priceOf, impactFor, sharesToList,
  limits, openOf, isHalted, quote
};
