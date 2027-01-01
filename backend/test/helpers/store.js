// Lets the tests look at and change stored records by simple conditions, such as
// find({ role: 'bot' }) or updateOne({ symbol }, { $inc: { issued: -100 } }). It reads a whole
// table and filters here, which is fine for test data and never used by the game.

const isOperator = (value) => value !== null && typeof value === 'object'
  && Object.keys(value).some((key) => key.startsWith('$'));

const matchesValue = (actual, wanted) => {
  if (wanted instanceof RegExp) return wanted.test(actual);
  if (wanted === null) return actual === undefined || actual === null;
  if (!isOperator(wanted)) return actual === wanted;
  return Object.entries(wanted).every(([operator, value]) => {
    if (operator === '$in') return value.includes(actual);
    if (operator === '$ne') return actual !== value;
    if (operator === '$exists') return (actual !== undefined && actual !== null) === value;
    throw new Error(`Unknown test condition ${operator}`);
  });
};

const matches = (filter) => (doc) => Object.entries(filter).every(([field, wanted]) => matchesValue(doc[field], wanted));

const apply = (doc, change) => {
  const { $set, $inc, $unset, ...plain } = change;
  Object.assign(doc, plain, $set);
  for (const [field, by] of Object.entries($inc || {})) doc[field] += by;
  for (const field of Object.keys($unset || {})) doc[field] = undefined;
};

const pick = (fields) => (doc) => (fields
  ? Object.fromEntries(['_id', ...fields.split(' ')].filter((f) => doc[f] !== undefined).map((f) => [f, doc[f]]))
  : doc);

// A result that can be awaited as it is, or after .lean() and .sort()
const query = (read) => {
  let order = null;
  const run = async () => {
    const result = await read();
    if (order) {
      const [[field, way]] = Object.entries(order);
      result.sort((a, b) => way * ((a[field] > b[field]) - (a[field] < b[field])));
    }
    return result;
  };
  const self = {
    lean: () => self,
    sort: (spec) => { order = spec; return self; },
    cursor: () => (async function* () { yield* await run(); })(),
    then: (resolve, reject) => run().then(resolve, reject)
  };
  return self;
};

// all(), add(doc), write(doc) and remove(doc) are how one kind of record is kept
const store = ({ all, add, write, remove }) => {
  const where = async (filter = {}) => (await all()).filter(matches(filter));
  const one = async (filter) => (await where(filter))[0] || null;
  const change = async (docs, update) => {
    for (const doc of docs) {
      apply(doc, update);
      await write(doc);
    }
    return { matchedCount: docs.length, modifiedCount: docs.length };
  };
  const drop = async (docs) => {
    for (const doc of docs) await remove(doc);
    return { deletedCount: docs.length };
  };
  const create = async (docs) => {
    if (!Array.isArray(docs)) return add(docs);
    const made = [];
    for (const doc of docs) made.push(await add(doc));
    return made;
  };
  return {
    create,
    insertMany: create,
    find: (filter, fields) => query(async () => (await where(filter)).map(pick(fields))),
    findOne: (filter) => query(() => one(filter)),
    findById: (id) => query(() => one({ _id: id })),
    countDocuments: async (filter) => (await where(filter)).length,
    exists: async (filter) => one(filter),
    updateOne: async (filter, update) => change((await where(filter)).slice(0, 1), update),
    updateMany: async (filter, update) => change(await where(filter), update),
    deleteOne: async (filter) => drop((await where(filter)).slice(0, 1)),
    deleteMany: async (filter) => drop(await where(filter))
  };
};

// The records of one models/ table
const tableStore = (table) => store({
  all: () => table.find(),
  add: (doc) => table.insert(doc),
  write: (doc) => table.save(doc),
  remove: (doc) => table.delete(
    table.key.map((field, i) => `${table.column(field)} = $${i + 1}`).join(' AND '), table.key.map((field) => doc[field])
  )
});

module.exports = { store, tableStore };
