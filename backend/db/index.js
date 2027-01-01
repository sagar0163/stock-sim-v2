// The PostgreSQL connection. Every query made inside `transaction` uses that transaction's
// connection, so that no service can read or write outside it by mistake.
const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool, types } = require('pg');

// BIGINT and NUMERIC arrive as text. Every one here (cents, thousandths of a share, counts)
// is far inside what a JavaScript number holds exactly; anything else is refused.
const exact = (text) => {
  const value = Number(text);
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    throw new Error(`Number too large to hold exactly: ${text}`);
  }
  return value;
};
types.setTypeParser(types.builtins.INT8, exact);
types.setTypeParser(types.builtins.NUMERIC, exact);

const DEFAULT_URL = 'postgres://stocksim:stocksim@127.0.0.1:5432/stocksim';
const SCHEMA = path.join(__dirname, 'schema.sql');
// PostgreSQL asks for the whole transaction again after these
const RETRYABLE = new Set(['40001', '40P01']);
const ATTEMPTS = 10;

const context = new AsyncLocalStorage();
let pool = null;

// A connection in use that drops reports it as an event, which ends the process unless someone
// listens. The query that was using it fails by itself, and the connection is thrown away.
const checkout = async () => {
  const client = await pool.connect();
  let dropped;
  const lost = (error) => {
    dropped = error;
    console.error('Database connection lost:', error.message);
  };
  client.on('error', lost);
  const release = (broken) => {
    client.off('error', lost);
    client.release(broken || dropped);
  };
  return { client, release };
};

const connect = async (url = process.env.DATABASE_URL || DEFAULT_URL) => {
  pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_SIZE) || 10, connectionTimeoutMillis: 10000 });
  // A connection that drops while idle is replaced on the next query
  pool.on('error', (error) => console.error('Database connection lost:', error.message));
  const { client, release } = await checkout();
  try {
    // One process at a time, so that two starting together do not both create a table
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('stocksim schema'))");
    await client.query(fs.readFileSync(SCHEMA, 'utf8'));
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    release();
  }
  return { host: client.host };
};

const disconnect = async () => {
  const closing = pool;
  pool = null;
  await closing?.end();
};

// A connection runs one query at a time, so those sent together inside a transaction wait
const onClient = (store, sql, params) => {
  const result = store.tail.then(() => store.client.query(sql, params));
  store.tail = result.catch(() => {});
  return result;
};

const query = (sql, params) => {
  const store = context.getStore();
  if (store && !store.closed) return onClient(store, sql, params);
  if (!pool) return Promise.reject(new Error('The database is not connected'));
  return pool.query(sql, params);
};

const rows = async (sql, params) => (await query(sql, params)).rows;

const ping = async () => {
  try {
    if (!pool) return false;
    await pool.query({ text: 'SELECT 1', query_timeout: 2000 });
    return true;
  } catch {
    return false;
  }
};

// Runs `work` in one serializable transaction: all of it is saved, or none. It is run again
// after a conflict with another transaction, so it must read what it changes inside itself
// and have no effects outside the database. Inside another transaction it joins that one.
const transaction = async (work) => {
  if (context.getStore() && !context.getStore().closed) return work();
  for (let attempt = 1; ; attempt++) {
    const { client, release } = await checkout();
    const store = { client, tail: Promise.resolve(), closed: false };
    let broken;
    try {
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      const result = await context.run(store, work);
      await store.tail;
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await store.tail;
      await client.query('ROLLBACK').catch((failure) => { broken = failure; });
      if (!RETRYABLE.has(error.code) || attempt >= ATTEMPTS) throw error;
    } finally {
      store.closed = true;
      release(broken);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * attempt));
  }
};

// Ids are 24 hex characters that sort in the order they were made: the time, a number for
// this process, and a count
const processPart = crypto.randomBytes(5).toString('hex');
let count = crypto.randomInt(0x800000);
const newId = () => {
  count = (count + 1) % 0x1000000;
  return Math.floor(Date.now() / 1000).toString(16).padStart(8, '0') + processPart + count.toString(16).padStart(6, '0');
};

const isId = (value) => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);

module.exports = { connect, disconnect, query, rows, transaction, ping, newId, isId, DEFAULT_URL };
