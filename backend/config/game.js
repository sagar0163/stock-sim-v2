// Shared game rules

// Every money amount below is written for a game where a player starts with $100,000 and
// is multiplied by this. The default of 0.001 gives a $100 start. Tests use 1.
const SCALE = Number(process.env.GAME_SCALE) || 0.001;
const scaled = (dollars) => Math.round(dollars * SCALE * 100) / 100;

const STARTING_BALANCE = scaled(100000);

// A player may start again once their total value falls below this
const RESET_THRESHOLD = scaled(50000);

// A year in the game, in real days. Interest, money growth and dividends run on it.
const GAME_YEAR_DAYS = Number(process.env.GAME_YEAR_DAYS) || 28;

// Yearly dividend, in percent of the price, paid a quarter at a time
const DIVIDENDS = {
  percent: 2,
  bySector: { Technology: 1, Entertainment: 1, Finance: 4, Energy: 4, Utilities: 4, Telecom: 5 }
};

// What a right answer to the day's lesson pays, from the central bank's vault, and the level
// below which the vault stops paying
const LESSON_PAY = scaled(5000);
const LESSON_VAULT_KEEPS = scaled(20000000);

const MAX_ORDER_QUANTITY = 1000000;
// Shares can be split into thousandths
const MIN_ORDER_QUANTITY = 0.001;

// The closed economy. Money amounts are in dollars unless the name says cents.
const ECONOMY = {
  // Gap between what the market maker charges and what it pays, as a share of the price
  spread: 0.002,
  // Paid to the bank on each side of a trade
  feeRate: 0.001,
  // How far one dollar of buying moves a price, as a share of it. At full scale $100,000
  // moves it 0.2%; a smaller economy moves prices as much for proportionally less money.
  impactPerDollar: 2e-8 / SCALE,
  // Shares of each company the market maker starts with, by value
  makerSharesValue: scaled(5000000),
  makerCash: scaled(10000000),
  // All the money there will ever be, set once when the market opens: the market maker's
  // cash plus a vault that funds 1,000 players. The central bank's vault holds whatever
  // players and the market maker do not.
  supply: scaled(110000000),
  // Added to the vault when an older market with a treasury is converted
  bankReserve: scaled(100000000),
  // The most a player may have paid for the shares they hold in one company
  positionLimit: scaled(200000),
  resetWaitMs: 7 * 24 * 60 * 60 * 1000,
  checkIntervalMs: 60 * 1000
};


// Each new player adds the starting cash to the money supply, once they have made this many
// trades, so that signing up alone creates nothing
const NEW_PLAYER_TRADES = 3;

// Quarterly company results (see services/resultsService.js)
const RESULTS = {
  // Price over a year's profit a share when a company is first seen
  priceToEarnings: { Technology: 30, Finance: 14, Healthcare: 22, Energy: 11, Utilities: 16 },
  usualPriceToEarnings: 20,
  // Typical distance of the profit from what was expected, as a share of it
  surpriseSpread: 0.08,
  // How much of the surprise the price moves by
  priceShare: 0.5,
  // What the market expects profit to grow by each quarter: about the 9% a year shares are
  // expected to earn, so that prices and profits stay in step
  growth: 0.022,
  // A price far from what the company's profit supports is pulled towards it: by this share of
  // the gap a game year, and the gap counts for no more than `widestGap` (as a log of the ratio).
  // Weak next to the random moves, and less than borrowing shares to sell short costs.
  pullPerYear: 0.12,
  widestGap: 0.5
};

// Short selling (see services/shortService.js)
const SHORT = {
  // Purchases and sales a player must have made before it opens up
  unlockTrades: 5,
  // The player's own money put up, as a share of what the sale fetched
  margin: 0.5,
  // Shares are bought back for the player once buying back costs more than held / callAt:
  // a price rise of about a quarter
  callAt: 1.2,
  // Yearly charge for borrowing the shares, in percent of what buying them back would cost
  feePercent: 8
};

// Rupees to a dollar, for showing amounts to players in India. The game's books stay in dollars.
const USD_INR_RATE = Number(process.env.USD_INR_RATE) || 93.5;

// The money supply grows by a yearly rate that follows India's real GDP growth, in percent.
// The starting value is a placeholder: an administrator replaces it with the latest published figure.
const GROWTH = {
  startPercent: 6.5,
  minPercent: 0,
  maxPercent: 10,
  maxStepPercent: 0.5
};

// The recharge shop. A player pays real money and the bank pays game dollars out of its vault.
// Nothing is created. The price in real money is set by how much is left in the vault.
const RECHARGE = {
  currency: 'usd',
  // Real money for one game dollar when the vault is at its reference level. A placeholder:
  // the owner sets the real price.
  baseRate: 0.01,
  // The price is baseRate x (reference vault / vault), so it doubles when half the vault is gone
  referenceVault: scaled(100000000),
  minOrder: scaled(50000),
  // How long a payment can be waited for
  pendingMs: 30 * 60 * 1000
};

// Bots that trade in a simulated market. count x maxHolding x impactPerDollar must stay below
// the cost of buying and selling straight back (spread plus both fees), or the bots could be
// milked by trading against what they hold.
const BOTS = {
  count: 15,
  cash: scaled(100000),
  maxHolding: scaled(10000),
  // Large enough that a fee rounded up to a cent is near its real rate, and just small enough
  // that it is not rounded up to two
  minTrade: scaled(5500),
  maxTrade: scaled(9500),
  // Share of its worth a bot keeps in cash, when all is well and when it is nearly bust
  keepCash: 0.15,
  keepCashWorried: 0.5,
  // A bot whose cash and shares would fetch less than this share of its starting money is bust.
  // It then looks at the market this many times a day, selling one holding each time.
  bustBelow: 0.25,
  bustLooks: 12,
  // How often a day a bot that holds no shares looks, whatever its kind
  emptyLooks: 48,
  // How long its place stays empty after that
  replaceAfterMs: 2 * 24 * 60 * 60 * 1000,
  // The vault is not used to fund bots once it is this low
  vaultKeeps: scaled(20000000)
};

// The central bank's rules (see services/policyService.js). Rates are percent a year.
const CENTRAL_BANK = {
  startRate: 6,
  step: 0.25,
  minRate: 2,
  maxRate: 12,
  // Banks borrow from the central bank this far above the policy rate
  lendingMargin: 1,
  // Share of deposits a commercial bank must keep as cash
  reservePercent: 10
};

// The commercial banks (see services/bankService.js). Names are invented.
const bankOf = (_id, name, symbol, style, price, depositMargin, loanMargin, lendsUpTo) => (
  { _id, name, symbol, style, price, depositMargin, loanMargin, lendsUpTo, capital: scaled(2000000) }
);
const COMMERCIAL_BANKS = Object.assign([
  bankOf('kestrel', 'Kestrel Bank', 'KSTB', 'aggressive', 48, 0.5, 5, 0.6),
  bankOf('harbour', 'Harbour Trust', 'HRBT', 'cautious', 72, 2.5, 2, 0.35),
  bankOf('meridian', 'Meridian Bank', 'MRDB', 'balanced', 55, 1.75, 3, 0.5),
  bankOf('northgate', 'Northgate Bank', 'NGTB', 'balanced', 61, 2, 2.75, 0.5),
  bankOf('pippal', 'Pippal Bank', 'PPLB', 'picky', 84, 1.75, 1.75, 0.5),
  // Licensed only when failures leave fewer than the minimum
  { ...bankOf('saffron', 'Saffron Bank', 'SFRB', 'cautious', 50, 2.25, 2.25, 0.4), reserve: true },
  { ...bankOf('cedar', 'Cedar Bank', 'CDRB', 'balanced', 58, 1.75, 3, 0.5), reserve: true }
], {
  // No bank is opened if it would leave the vault below this
  vaultKeeps: scaled(2000000),
  fewest: 4
});

// Borrowing from the commercial banks (see services/loanService.js)
const BANKING = {
  minLoan: scaled(1000),
  // The most one player can owe, and all players together against one company. The second
  // keeps what borrowed money can do to a price below the cost of buying and selling.
  // One player gets at most half of that, so that the first to borrow cannot take all of it
  maxLoan: scaled(75000),
  maxPerCompany: scaled(150000),
  // A warning when the debt passes this share of the pledged shares' value; after the grace
  // time enough shares are sold to bring it back to `restoreTo`
  warnAt: 0.7,
  restoreTo: 0.5,
  graceMs: 60 * 60 * 1000,
  // What the central bank guarantees of one player's savings in a bank that fails, and the
  // share of the failed bank's cash that is left to pay the rest
  protected: scaled(50000),
  recovery: 0.5
};

// News stories told in four parts (see services/storyService.js)
const STORIES = {
  atOnce: 3,
  // Time between the parts of a story: a day, or STORY_BEAT_MS to try it out faster
  beatMs: Number(process.env.STORY_BEAT_MS) || 24 * 60 * 60 * 1000,
  // At most one story about a bank in this many parts'-worth of time
  bankEvery: 7
};

const MARKET = {
  // Companies list and fail over the days. Odds are per company per day, and run once a day.
  lifecycle: {
    maxCompanies: 30,
    minCompanies: 12,
    listChance: 0.35,
    distressChance: 0.001,
    // Days under a cloud before the company fails or recovers, the fall each day, and the chance it fails
    distressDays: 3,
    distressDrop: 0.15,
    failChance: 0.7
  },
  // What holding shares is expected to earn in a game year, in percent: above what banks pay
  // on savings, and far from sure
  returnPercent: 9,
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
  // Simulated mode publishes a news event this often, moving its sector by this share of the
  // headline's size. Together a sector's day of news is worth about 2%, like its random moves:
  // more, and prices keep reaching the daily limit.
  autoNewsMs: 20 * 60 * 1000,
  autoNewsScale: 0.25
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
  SCALE,
  GAME_YEAR_DAYS,
  DIVIDENDS,
  SHORT,
  USD_INR_RATE,
  RESULTS,
  NEW_PLAYER_TRADES,
  LESSON_PAY,
  LESSON_VAULT_KEEPS,
  STARTING_BALANCE,
  RESET_THRESHOLD,
  MAX_ORDER_QUANTITY,
  MIN_ORDER_QUANTITY,
  ECONOMY,
  MARKET,
  STORIES,
  CENTRAL_BANK,
  COMMERCIAL_BANKS,
  BANKING,
  GROWTH,
  RECHARGE,
  BOTS,
  SECTORS,
  normalizeSector
};
