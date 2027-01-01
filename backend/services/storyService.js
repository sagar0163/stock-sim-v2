// Stories: a hint, a report, a distraction and an ending, published over several days.
//
// A clue must teach something without being free money. So every time a story is published,
// prices move at once to the average of the endings still possible, given what has been said.
// The average move still to come is then zero: acting on a clue cannot expect to profit,
// though the player who weighs it well knows which way the risk lies.
const db = require('../db');
const { exclusive } = require('../utils/queue');
const Story = require('../models/Story');
const Stock = require('../models/Stock');
const TEMPLATES = require('./storyTemplates');
const policy = require('./policyService');
const pricing = require('./pricing');
const bankService = require('./bankService');
const Bank = require('../models/Bank');
const { STORIES, CENTRAL_BANK } = require('../config/game');

const BEATS = ['hint', 'report', 'noise', 'ending'];
const template = (key) => TEMPLATES.find((t) => t.key === key);

// What the market expects the story to be worth, as a percent of a weight-1 sector,
// after `step` beats. Before the report only the chances of each ending are known.
const expected = ({ template: key, outcome, signal }, step) => {
  const { size, outcomes } = template(key);
  if (step === 0) return 0;
  if (step >= BEATS.length) return size * outcomes.find((o) => o.name === outcome).value;
  const weights = outcomes.map((o) => {
    if (step === 1) return o.chance;
    return o.chance * (signal === 'strong' ? o.strong : 1 - o.strong);
  });
  const total = weights.reduce((sum, w) => sum + w, 0);
  return size * outcomes.reduce((sum, o, i) => sum + o.value * weights[i], 0) / total;
};

// The percent each sector moves when beat number `step` (from 1) is published
const movesAt = (story, step) => {
  const before = expected(story, step - 1);
  const after = expected(story, step);
  return story.targets.map(({ sector, symbol, weight }) => ({
    ...(symbol ? { symbol } : { sector }),
    percent: ((100 + after * weight) / (100 + before * weight) - 1) * 100
  }));
};

// What is said at beat number `step`
const wording = (story, step) => said(story, step).map((text) => text.replaceAll('{bank}', story.name || ''));

const said = (story, step) => {
  const t = template(story.template);
  const beat = BEATS[step - 1];
  if (beat === 'hint') return t.hint;
  if (beat === 'report') return t[story.signal];
  if (beat === 'noise') return t.noise;
  const [title, text] = t.outcomes.find((o) => o.name === story.outcome).text;
  return [title, `${text} How it unfolded: "${t.hint[0]}" was the first clue, and "${t[story.signal][0]}" `
    + `changed the odds. "${t.noise[0]}" told you nothing.`];
};

const pickOne = (list, random) => list[Math.floor(random() * list.length)];

// Draws the ending and the middle report, which stay on the server
const start = (chosen, targets, random, about = {}) => {
  let left = random();
  const outcome = chosen.outcomes.find((o) => (left -= o.chance) < 0) || chosen.outcomes[0];
  return Story.insert({
    ...about,
    template: chosen.key,
    targets,
    outcome: outcome.name,
    signal: random() < outcome.strong ? 'strong' : 'weak',
    nextAt: new Date()
  });
};

// A new story over sectors that have companies and no story of their own, or null
const create = async (random = Math.random) => {
  const [listed, running, { rate }] = await Promise.all([
    Stock.sectors(),
    Story.find('NOT done'),
    policy.current()
  ]);
  const busy = new Set(running.flatMap((s) => s.targets.map((t) => t.sector)).filter(Boolean));
  const told = new Set(running.map((s) => s.template));
  // No talk of a rise when the rate is as high as it goes, nor of a cut at its lowest
  const possible = (t) => !(t.leads > 0 && rate >= CENTRAL_BANK.maxRate) && !(t.leads < 0 && rate <= CENTRAL_BANK.minRate);
  const choices = TEMPLATES.filter((t) => !t.bank && !told.has(t.key) && possible(t)
    && Object.keys(t.targets).some((s) => listed.includes(s))
    && Object.keys(t.targets).every((s) => !busy.has(s)));
  if (!choices.length) return null;
  const chosen = pickOne(choices, random);

  return start(chosen, Object.entries(chosen.targets)
    .filter(([sector]) => listed.includes(sector))
    .map(([sector, weight]) => ({ sector, weight })), random);
};

// A story about one open bank, or null
const createForBank = async (random = Math.random) => {
  const open = await Bank.find('failed_at IS NULL', [], { order: 'id' });
  if (!open.length) return null;
  const bank = pickOne(open, random);
  const chosen = template(`bank-${bank.style}`) || template('bank-balanced');
  return start(chosen, [{ symbol: bank.symbol, weight: 1 }], random, { bank: bank._id, name: bank.name });
};

// The next beat of one story. Returns what `publish` gave back.
const tell = async (story, publish, now) => {
  const step = story.step + 1;
  const claimed = await Story.update('id = $1 AND step = $2', [story._id, story.step],
    { step, done: step >= BEATS.length, nextAt: new Date(now.getTime() + STORIES.beatMs) });
  if (!claimed.length) return null;
  const [title, description] = wording(story, step);
  const moves = movesAt(story, step);
  // A rates story ends with the committee's decision
  if (step >= BEATS.length) {
    const ending = template(story.template).outcomes.find((o) => o.name === story.outcome);
    const direction = ending.rate;
    if (direction) await policy.step(direction);
  }
  const announce = await publish({ title, description, moves });
  // After the news, so that the price has moved before the shares are written off
  if (step >= BEATS.length && story.bank) {
    const { bank } = template(story.template).outcomes.find((o) => o.name === story.outcome);
    if (bank) await bankService[`${bank}Now`](story.bank);
  }
  return announce;
};

// Publishes the next beat of every story that is due. `publish` moves prices and saves the news.
// The step is claimed first, so a beat cannot be published twice.
const advance = async (publish, now = new Date()) => {
  const due = await Story.find('NOT done AND next_at <= $1', [now]);
  for (const story of due) {
    // A step is saved whole or not at all, and one that fails does not hold up other stories
    try {
      const announce = await exclusive(() => db.transaction(() => tell(story, publish, now)));
      if (typeof announce === 'function') await announce();
    } catch (error) {
      console.error('Error telling a story:', error);
    }
  }
};

// Called once for every tick of the market
const maybeRun = async (publish, random = Math.random) => {
  if (pricing.isLive() || process.env.STORIES === 'false') return;
  const running = await Story.count('NOT done AND bank IS NULL');
  if (running < STORIES.atOnce) {
    // Spread the starts out, so that the endings do not all land together
    const recent = await Story.exists('bank IS NULL AND created_at > $1', [new Date(Date.now() - STORIES.beatMs / 2)]);
    if (!recent) await create(random);
  }
  const banked = await Story.exists('bank IS NOT NULL AND created_at > $1', [new Date(Date.now() - STORIES.beatMs * STORIES.bankEvery)]);
  if (!banked) await createForBank(random);
  await advance(publish);
};

module.exports = { create, createForBank, advance, maybeRun, expected, movesAt, BEATS };
