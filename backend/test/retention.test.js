const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const t = require('./helpers');
const db = require('../db');
const retention = require('../services/retentionService');

const DAY = 24 * 60 * 60 * 1000;

const columns = async () => (await db.rows(
  `SELECT table_name || '.' || column_name || ' ' || data_type AS name FROM information_schema.columns
   WHERE table_schema = current_schema() ORDER BY 1`
)).map((r) => r.name);

describe('retention and upgrades', () => {
  before(() => t.start('retention'));
  after(() => t.stop());

  it('removes only old records, once a day', async () => {
    const player = await t.register();
    const old = new Date(Date.now() - 200 * DAY);
    await db.query('INSERT INTO snapshots (user_id, date, value) VALUES ($1, $2, 1)', [player.id, '2000-01-01']);
    await t.MarketEvent.create({ title: 'Old', description: 'x', startTime: old, endTime: old });
    await t.MarketEvent.create({ title: 'New', description: 'x', startTime: new Date() });

    assert.equal(await retention.maybeRun(), 2);
    assert.equal(await t.MarketEvent.countDocuments(), 1);
    assert.equal(await retention.maybeRun(), 0);
  });

  // `CREATE TABLE IF NOT EXISTS` leaves an existing table alone. A new column must also be added
  // to schema.sql as `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, or this fails.
  it('brings a database made by the first schema up to the present one', async () => {
    const fresh = await columns();
    const tables = await db.rows('SELECT tablename FROM pg_tables WHERE schemaname = current_schema()');
    await db.query(`DROP TABLE ${tables.map((r) => r.tablename).join(', ')} CASCADE`);
    await db.query(fs.readFileSync(path.join(__dirname, 'fixtures', 'schema-first.sql'), 'utf8'));
    await db.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
    assert.deepEqual(await columns(), fresh);
  });
});
