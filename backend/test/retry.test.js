// The database can ask for a whole transaction to be run again. Doing so must not add money twice.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const db = require('../db');
const bots = require('../services/botService');
const { BOTS, STARTING_BALANCE } = require('../config/game');

// Makes the first write to `table` fail as a conflict between transactions does. A sequence is
// not rolled back, so the next attempt goes through.
const conflictOnce = async (table, event) => {
  await db.query('DROP SEQUENCE IF EXISTS conflicts');
  await db.query('CREATE SEQUENCE conflicts');
  await db.query(`CREATE OR REPLACE FUNCTION conflict_once() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF nextval('conflicts') = 1 THEN RAISE EXCEPTION 'conflict made by a test' USING ERRCODE = '40001'; END IF;
    RETURN NEW;
  END $$`);
  await db.query(`CREATE TRIGGER conflict_once BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION conflict_once()`);
};
const attempts = async () => (await db.rows('SELECT last_value FROM conflicts'))[0].last_value;

describe('a transaction that is run again', () => {
  before(() => t.start('retry'));
  after(() => t.stop());
  beforeEach(async () => {
    await t.resetData();
    for (const table of ['users', 'transactions']) await db.query(`DROP TRIGGER IF EXISTS conflict_once ON ${table}`);
  });

  it('gives a new player the starting money once', async () => {
    // The update comes after the money has been added to the account in memory
    await conflictOnce('users', 'UPDATE');
    const player = await t.register();
    assert.equal(await attempts(), 2);
    assert.equal(player.user.balance, STARTING_BALANCE);
    assert.equal(await t.cashOf(player.id), STARTING_BALANCE);
    assert.equal(await t.LedgerEntry.countDocuments({ kind: 'grant' }), 1);
    await t.assertBalanced();
  });

  it('funds a new bot once', async () => {
    await conflictOnce('users', 'UPDATE');
    await bots.ensure();
    assert.equal(await attempts(), BOTS.count + 1);
    for (const bot of await t.User.find({ role: 'bot' })) assert.equal(bot.cash, BOTS.cash * 100);
    assert.equal(await t.LedgerEntry.countDocuments({ kind: 'grant' }), BOTS.count);
    await t.assertBalanced();
  });

  it('trades once', async () => {
    const player = await t.register();
    await conflictOnce('transactions', 'INSERT');
    const bought = await t.order(player, 'buy', 'AAPL', 2, 'request-retry');
    assert.equal(bought.status, 200);
    assert.equal(await attempts(), 2);
    assert.equal(bought.body.balance, await t.cashOf(player.id));
    assert.equal((await t.User.findById(player.id)).portfolio[0].quantity, 2);
    assert.equal(await t.Transaction.countDocuments(), 1);
    assert.equal(await t.LedgerEntry.countDocuments({ kind: 'trade' }), 1);
    await t.assertBalanced();
  });

  it('gives up in the end, saving nothing', async () => {
    await db.query(`CREATE OR REPLACE FUNCTION conflict_once() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'conflict made by a test' USING ERRCODE = '40001'; END $$`);
    await db.query('CREATE TRIGGER conflict_once BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION conflict_once()');
    const response = await t.request('/api/auth/register', {
      method: 'POST', body: { username: 'unlucky', email: 'unlucky@example.test', password: 'test-password-1' }
    });
    assert.equal(response.status, 409);
    assert.equal(await t.User.countDocuments(), 0);
    await t.assertBalanced();
  });
});
