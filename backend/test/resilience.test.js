const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const db = require('../db');
const stories = require('../services/storyService');
const lifecycle = require('../services/lifecycleService');
const simulator = require('../services/marketSimulator');
const loans = require('../services/loanService');

describe('carrying on after a failure', () => {
  before(() => t.start('resilience'));
  after(() => t.stop());
  beforeEach(() => t.resetData());

  it('survives a database connection dropping in a transaction', async () => {
    const drop = async () => {
      const [{ pid }] = await db.rows('SELECT pg_backend_pid() AS pid');
      // From outside the transaction, as a restart of the database would
      const other = new (require('pg').Client)({ connectionString: process.env.DROP_URL });
      await other.connect();
      await other.query('SELECT pg_terminate_backend($1)', [pid]);
      await other.end();
      await new Promise((resolve) => setTimeout(resolve, 100));
    };
    const url = new URL(process.env.TEST_DATABASE_URL || db.DEFAULT_URL);
    process.env.DROP_URL = url.toString();
    await assert.rejects(db.transaction(drop));
    assert.equal((await db.rows('SELECT 1 AS one'))[0].one, 1);
  });

  it('keeps a story step for later when publishing it fails', async () => {
    const story = await stories.create(() => 0);
    await assert.doesNotReject(stories.advance(async () => { throw new Error('refused by a test'); }));
    assert.equal((await t.Story.findById(story._id).lean()).step, 0);

    await stories.advance((news) => simulator.publishStory(news));
    assert.equal((await t.Story.findById(story._id).lean()).step, 1);
    assert.equal(await t.MarketEvent.countDocuments({ source: 'story' }), 1);
  });

  it('tries the companies day again when it fails', async () => {
    process.env.LIFECYCLE = 'true';
    const day = async () => (await db.rows('SELECT day FROM lifecycle_state'))[0]?.day;
    try {
      await db.query("INSERT INTO lifecycle_state (id, day) VALUES ('state', '2000-01-01')");
      await db.query("UPDATE stocks SET status = 'distressed', distress_days = 0, ref = price, k = 0.001");
      await db.query(`CREATE OR REPLACE FUNCTION refuse_news() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'news refused by a test'; END $$`);
      await db.query("UPDATE stocks SET distress_days = 100");
      await db.query('CREATE TRIGGER refuse_news BEFORE INSERT ON market_events FOR EACH ROW EXECUTE FUNCTION refuse_news()');
      await assert.rejects(lifecycle.maybeRun(), /refused by a test/);
      assert.equal(await day(), '2000-01-01');
    } finally {
      process.env.LIFECYCLE = 'false';
      await db.query('DROP TRIGGER IF EXISTS refuse_news ON market_events');
    }
  });

  it('finishes a market tick when one of its steps fails', async (context) => {
    context.mock.method(console, 'error', () => {});
    context.mock.method(loans, 'maybeRun', async () => { throw new Error('refused by a test'); });
    const sent = context.mock.method(simulator, 'broadcast', async () => {});
    await simulator.tick();
    assert.equal(sent.mock.callCount(), 1);
  });

  it('counts a failed company as worth nothing in the comparison', async () => {
    const player = await t.register();
    const market = async () => (await t.request('/api/portfolio', { token: player.token })).body.comparison.marketPercent;
    assert.equal(await market(), -0.4);
    // One of six goes, so the average falls by a sixth
    await db.query("DELETE FROM stocks WHERE symbol = 'VZ'");
    assert.equal(await market(), -17);
  });
});
