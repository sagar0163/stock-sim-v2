// The slow upward pull on simulated share prices. Without it shares only wander while failures
// take money away, and saving always beats investing. With it, holding companies is expected to
// earn MARKET.returnPercent a game year, with good years and bad ones.
const TEMPLATES = require('./storyTemplates');
const { MARKET, STORIES, GAME_YEAR_DAYS } = require('../config/game');

const DAY_MS = 24 * 60 * 60 * 1000;

// The share of its value a company is expected to lose to trouble in a game year
const failureDrag = () => {
  const { distressChance, distressDays, distressDrop, failChance } = MARKET.lifecycle;
  if (process.env.LIFECYCLE === 'false') return 0;
  const lost = failChance + (1 - failChance) * (1 - (1 - distressDrop) ** distressDays);
  return distressChance * GAME_YEAR_DAYS * lost;
};

// What a story about this bank is expected to do to its shares, as the factor they keep
const storyFactor = (style) => {
  const story = TEMPLATES.find((t) => t.key === `bank-${style}`) || TEMPLATES.find((t) => t.key === 'bank-balanced');
  return 1 + (story.size / 100) * story.outcomes.reduce((sum, o) => sum + o.chance * o.value, 0);
};

// The drift of one tick, as a fraction of the price. A bank does not fail by chance: its
// shares are instead paid for the risk of its own stories, which cost most at the riskiest.
const perTick = ({ bankStyle, banks = 1 } = {}) => {
  const year = (GAME_YEAR_DAYS * DAY_MS) / MARKET.tickMs;
  const expected = Math.log(1 + MARKET.returnPercent / 100);
  if (!bankStyle) return (expected - Math.log(1 - failureDrag())) / year;
  const between = (STORIES.beatMs * STORIES.bankEvery * banks) / MARKET.tickMs;
  const owed = process.env.STORIES === 'false' ? 0 : -Math.log(storyFactor(bankStyle)) / between;
  return expected / year + owed;
};

module.exports = { perTick };
