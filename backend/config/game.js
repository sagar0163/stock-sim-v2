// Shared game rules
const STARTING_BALANCE = 100000;

// A player may start again once their total value falls below this
const RESET_THRESHOLD = 50000;

const MAX_ORDER_QUANTITY = 1000000;

const MARKET = {
  tickMs: 5000,
  // Standard deviation of one tick's random move (0.0005 = 0.05%, about 1.3% an hour)
  tickVolatility: 0.0005,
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
  MARKET,
  SECTORS,
  normalizeSector
};
