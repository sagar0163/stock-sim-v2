const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const stories = require('../services/storyService');
const simulator = require('../services/marketSimulator');
const TEMPLATES = require('../services/storyTemplates');
const { Story } = t;
const { STORIES } = require('../config/game');

const later = (beats) => new Date(Date.now() + beats * STORIES.beatMs + 1000);
const publish = (news) => simulator.publishStory(news);
const priceOf = async (symbol) => (await t.Stock.findOne({ symbol }).lean()).price;

describe('stories', () => {
  before(() => t.start('stories'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('leaves nothing to expect after any clue, whatever has been said', () => {
    for (const template of TEMPLATES) {
      const chances = template.outcomes.reduce((sum, o) => sum + o.chance, 0);
      assert.ok(Math.abs(chances - 1) < 1e-9, template.key);
      // Every ending with every report, weighted by how often it happens
      const paths = template.outcomes.flatMap((o) => [
        { template: template.key, outcome: o.name, signal: 'strong', chance: o.chance * o.strong },
        { template: template.key, outcome: o.name, signal: 'weak', chance: o.chance * (1 - o.strong) }
      ]);
      const average = (list, value) => list.reduce((sum, p) => sum + p.chance * value(p), 0)
        / list.reduce((sum, p) => sum + p.chance, 0);
      const ending = (p) => stories.expected(p, stories.BEATS.length);

      // After the hint: the price already equals the average ending
      assert.ok(Math.abs(average(paths, ending) - stories.expected(paths[0], 1)) < 1e-9, template.key);
      // After the report, and after the distraction, for each way the report can read
      for (const signal of ['strong', 'weak']) {
        const seen = paths.filter((p) => p.signal === signal);
        for (const step of [2, 3]) {
          assert.ok(Math.abs(average(seen, ending) - stories.expected(seen[0], step)) < 1e-9, `${template.key} ${signal}`);
        }
      }
    }
  });

  it('favours no sector: each story has a twin the other way', () => {
    const leans = new Map();
    for (const { bank, size, outcomes, targets } of TEMPLATES) {
      if (bank) continue;
      const mean = size * outcomes.reduce((sum, o) => sum + o.chance * o.value, 0);
      for (const [sector, weight] of Object.entries(targets)) leans.set(sector, (leans.get(sector) || 0) + mean * weight);
    }
    for (const [sector, lean] of leans) assert.ok(Math.abs(lean) < 1e-9, `${sector} ${lean}`);
  });

  it('tells a story in four parts and moves prices to where it ends', async () => {
    const started = await stories.create(() => 0);
    assert.ok(started);
    const symbol = 'JPM';
    const before = await priceOf(symbol);

    for (let beat = 0; beat < 4; beat++) await stories.advance(publish, later(beat));
    await stories.advance(publish, later(10));

    const news = await t.MarketEvent.find({ source: 'story' }).sort({ startTime: 1 }).lean();
    assert.equal(news.length, 4);
    assert.match(news[3].description, /How it unfolded/);
    assert.equal((await Story.findById(started._id).lean()).done, true);

    const finance = started.targets.find((x) => x.sector === 'Finance');
    const end = stories.expected(started, 4) * finance.weight;
    assert.ok(Math.abs(await priceOf(symbol) / before - (1 + end / 100)) < 0.005);
    await t.assertBalanced();
  });

  it('publishes each part once, and nothing before it is due', async () => {
    await stories.create(() => 0);
    await stories.advance(publish);
    await stories.advance(publish);
    assert.equal(await t.MarketEvent.countDocuments({ source: 'story' }), 1);
  });

  it('never tells two stories about one sector at once', async () => {
    while (await stories.create()) { /* until no sector is free */ }
    const sectors = (await Story.find().lean()).flatMap((s) => s.targets.map((x) => x.sector));
    assert.equal(new Set(sectors).size, sectors.length);
  });

  it('never sends the ending to the browser early', async () => {
    const story = await stories.create(() => 0);
    await stories.advance(publish);
    const text = JSON.stringify((await t.request('/api/market/news')).body);
    assert.ok(!text.includes(story.outcome) && !text.includes('outcome') && !text.includes('signal'));
  });
});

describe('the policy rate', () => {
  before(() => t.start('policy'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  const rate = async () => (await t.request('/api/market/central-bank')).body.policyRate;
  const tell = async (template, outcome) => {
    await Story.create({ template, outcome, signal: 'strong', targets: [{ sector: 'Finance', weight: 1 }], nextAt: new Date() });
    for (let beat = 0; beat < 4; beat++) await stories.advance(publish, later(beat));
  };

  it('changes only when a rates story ends, by one step', async () => {
    assert.equal(await rate(), 6);
    await Story.create({ template: 'rates-up', outcome: 'confirmed', signal: 'strong', targets: [{ sector: 'Finance', weight: 1 }], nextAt: new Date() });
    for (let beat = 0; beat < 3; beat++) await stories.advance(publish, later(beat));
    assert.equal(await rate(), 6);
    await stories.advance(publish, later(3));
    assert.equal(await rate(), 6.25);
    await tell('rates-down', 'partly');
    assert.equal(await rate(), 6);
    await tell('rates-down', 'fizzled');
    assert.equal(await rate(), 6);
  });

  it('stays within its limits', async () => {
    const policy = require('../services/policyService');
    for (let i = 0; i < 40; i++) await policy.step(1);
    assert.equal(await rate(), 12);
    for (let i = 0; i < 60; i++) await policy.step(-1);
    assert.equal(await rate(), 2);
  });
});
