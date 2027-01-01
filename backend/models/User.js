const bcrypt = require('bcryptjs');
const db = require('../db');
const Table = require('../db/table');

// A player, administrator or bot. The row is in `users`; what a player holds is in tables of
// its own and is read into these lists and saved with it:
//   portfolio: shares owned; `cost` is what they cost in total, fees included, in cents
//   savings:   money with commercial banks; `settled` was there a day ago and earns interest
//   shorts:    shares borrowed and sold; `held` is the player's money locked until bought back
//   loan:      at most one: what is owed, and the shares pledged against it
// `cash` is whole cents and only changes together with a ledger entry. `moneyDue` is set at
// sign-up until the player has traded enough for their money to be added to the supply.
const users = new Table('users', {
  fields: ['_id', 'username', 'email', 'password', 'role', 'cash', 'moneyDue', 'lessonsDone', 'lessonDay',
    'lessonCents', 'watchlist', 'achievements', 'challenges', 'resets', 'lastResetAt', 'bustAt', 'goneAt',
    'createdAt', 'legacyBalance', 'legacyPortfolio'],
  types: { achievements: 'json', challenges: 'json', legacyPortfolio: 'json' },
  defaults: {
    role: 'player', cash: 0, lessonsDone: () => [], lessonCents: 0, watchlist: () => [], achievements: () => [],
    challenges: () => [], resets: 0, createdAt: () => new Date()
  },
  order: 'seq',
  revive: (user) => (user.achievements
    ? { ...user, achievements: user.achievements.map((a) => ({ ...a, earnedAt: new Date(a.earnedAt) })) }
    : user)
});

// What a trade or the bank can change. The rest (watchlist, badges, role) is changed by single
// statements of its own, so that saving an account never undoes them.
const SAVED = ['cash', 'moneyDue', 'lessonsDone', 'lessonDay', 'lessonCents', 'resets', 'lastResetAt', 'bustAt', 'goneAt'];

const LISTS = {
  portfolio: { table: 'holdings', columns: ['symbol', 'name', 'quantity', 'cost'] },
  savings: { table: 'savings', columns: ['bank', 'cents', 'settled', 'carry', 'day'] },
  shorts: { table: 'shorts', columns: ['symbol', 'name', 'quantity', 'margin', 'held', 'carry', 'day'] }
};
const LOAN = { bank: 'bank', symbol: 'symbol', quantity: 'quantity', cents: 'cents', carry: 'carry', day: 'day', warnedAt: 'warned_at' };

const entry = (row, columns) => Object.fromEntries(
  Object.entries(columns).filter(([, column]) => row[column] !== null).map(([field, column]) => [field, row[column]])
);

// Adds the lists and the loan to accounts read from `users`
const complete = async (list) => {
  if (!list.length) return list;
  const ids = list.map((u) => u._id);
  const byId = new Map(list.map((u) => [u._id, u]));
  for (const [field, { table, columns }] of Object.entries(LISTS)) {
    for (const user of list) user[field] = [];
    const names = Object.fromEntries(columns.map((c) => [c, c]));
    for (const row of await db.rows(`SELECT * FROM ${table} WHERE user_id = ANY($1) ORDER BY user_id, pos`, [ids])) {
      byId.get(row.user_id)[field].push(entry(row, names));
    }
  }
  for (const row of await db.rows('SELECT * FROM loans WHERE user_id = ANY($1)', [ids])) {
    byId.get(row.user_id).loan = entry(row, LOAN);
  }
  return list;
};

const saveLists = async (user) => {
  for (const [field, { table, columns }] of Object.entries(LISTS)) {
    await db.query(`DELETE FROM ${table} WHERE user_id = $1`, [user._id]);
    for (const [pos, item] of (user[field] || []).entries()) {
      await db.query(
        `INSERT INTO ${table} (user_id, pos, ${columns.join(', ')})
         VALUES ($1, $2, ${columns.map((c, i) => `$${i + 3}`).join(', ')})`,
        [user._id, pos, ...columns.map((c) => item[c] ?? (c === 'carry' ? 0 : null))]
      );
    }
  }
  await db.query('DELETE FROM loans WHERE user_id = $1', [user._id]);
  const { loan } = user;
  if (loan?.bank) {
    const fields = Object.keys(LOAN);
    await db.query(
      `INSERT INTO loans (user_id, ${Object.values(LOAN).join(', ')})
       VALUES ($1, ${fields.map((f, i) => `$${i + 2}`).join(', ')})`,
      [user._id, ...fields.map((f) => loan[f] ?? (f === 'carry' ? 0 : null))]
    );
  }
};

const User = {
  table: users,

  find: async (where, params, options) => complete(await users.find(where, params, options)),

  findById: async (id) => (await complete(await users.find('id = $1', [id])))[0] || null,

  // Without the lists, for when only the account itself is wanted
  row: (id, options) => users.get(id, options),

  // Adds a new account. The password must already be hashed.
  insert: (user) => db.transaction(async () => {
    const saved = await users.insert(user);
    const full = { portfolio: [], savings: [], shorts: [], ...user, ...saved };
    await saveLists(full);
    return full;
  }),

  // Writes back an account that was read and then changed, inside the same transaction
  save: (user) => db.transaction(async () => {
    const patch = Object.fromEntries(SAVED.map((field) => [field, user[field]]));
    if (!(await users.updateById(user._id, patch)).length) throw new Error(`Account ${user._id} was not found`);
    await saveLists(user);
    return user;
  }),

  hashPassword: (password) => bcrypt.hash(password, 10),
  comparePassword: (user, candidate) => bcrypt.compare(candidate, user.password)
};

module.exports = User;
