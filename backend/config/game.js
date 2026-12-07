// Shared game rules
const STARTING_BALANCE = 100000;

// A player may start again once their total value falls below this
const RESET_THRESHOLD = 50000;

const MAX_ORDER_QUANTITY = 1000000;

// The closed economy. Money amounts are in dollars unless the name says cents.
const ECONOMY = {
  // Gap between what the market maker charges and what it pays, as a share of the price
  spread: 0.002,
  // Paid to the treasury on each side of a trade
  feeRate: 0.001,
  // How far one dollar of buying moves a price, as a share of it: $100,000 moves it 0.2%
  impactPerDollar: 2e-8,
  // Shares of each company the market maker starts with, by value
  makerSharesValue: 5000000,
  makerCash: 10000000,
  // The most a player may have paid for the shares they hold in one company
  positionLimit: 200000,
  resetWaitMs: 7 * 24 * 60 * 60 * 1000,
  checkIntervalMs: 60 * 1000
};

const MARKET = {
  tickMs: 5000,
  // Standard deviation of one tick's random move (0.00015 = 0.015%, about 2% a day)
  tickVolatility: 0.00015,
  // How much of a move is shared: by every company, and by companies in one sector.
  // The rest is the company's own.
  marketShare: 0.3,
  sectorShare: 0.2,
  // Days of invented history created for a simulated market that has none
  backfillDays: 365,
  // A price that moves this far from the day's open stops until the next day
  dailyLimit: 0.2,
  // About half an hour of price points at the default tick
  historyPoints: 360,
  sparkPoints: 30,
  // Simulated mode publishes a news event this often
  autoNewsMs: 4 * 60 * 1000
};

// Allowed stock sectors: the app's original names plus the remaining GICS sectors
const SECTORS = [
  'Technology', 'Finance', 'Healthcare', 'Energy', 'Retail', 'Automotive', 'Entertainment', 'Telecom',
  'Industrials', 'Materials', 'Utilities', 'Real Estate',
  'Consumer Discretionary', 'Consumer Staples', 'Communication Services'
];

// GICS names that mean the same as an existing sector
const SECTOR_ALIASES = {
  'Information Technology': 'Technology',
  'Financials': 'Finance',
  'Health Care': 'Healthcare'
};

const normalizeSector = (sector) => SECTOR_ALIASES[sector] || sector;

module.exports = {
  STARTING_BALANCE,
  RESET_THRESHOLD,
  MAX_ORDER_QUANTITY,
  ECONOMY,
  MARKET,
  SECTORS,
  normalizeSector
};
