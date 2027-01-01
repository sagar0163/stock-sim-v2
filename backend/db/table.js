// A little help for plain SQL: turns rows into objects and objects into parameterised inserts
// and updates. Conditions are written as SQL by the caller. Column names come only from the
// definitions in models/, never from a request.
const db = require('./index');

const snake = (name) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

// How a value is turned into a column and back
const TYPES = {
  json: { out: (v) => JSON.stringify(v), in: (v) => v },
  // Kept as whole cents, used as dollars
  money: { out: (v) => Math.round(v * 100), in: (v) => v / 100 }
};

class Table {
  // fields: names of the object's properties. columns: properties whose column is not the
  // snake_case name. types: properties that need converting. defaults: values (or functions)
  // for a new row that the database cannot give. fixed: properties every object read has.
  constructor(name, { fields, key = ['_id'], columns = {}, types = {}, defaults = {}, fixed = {}, order, revive }) {
    this.name = name;
    this.key = key;
    this.types = types;
    this.defaults = defaults;
    this.fixed = fixed;
    this.revive = revive;
    this.order = order;
    this.columns = new Map(fields.map((field) => [field, columns[field] || (field === '_id' ? 'id' : snake(field))]));
  }

  column(field) {
    const column = this.columns.get(field);
    if (!column) throw new Error(`${this.name} has no field ${field}`);
    return `"${column}"`;
  }

  value(field, value) {
    if (value === undefined || value === null) return null;
    return this.types[field] ? TYPES[this.types[field]].out(value) : value;
  }

  // An empty column is a property the object does not have
  read(row) {
    const doc = {};
    for (const [field, column] of this.columns) {
      const value = row[column];
      if (value === null || value === undefined) continue;
      doc[field] = this.types[field] ? TYPES[this.types[field]].in(value) : value;
    }
    Object.assign(doc, this.fixed);
    return this.revive ? this.revive(doc) : doc;
  }

  // where: SQL after WHERE. tail: SQL after that (ORDER BY, LIMIT)
  async find(where, params = [], { fields, order = this.order, tail = '' } = {}) {
    const list = fields ? fields.map((f) => this.column(f)).join(', ') : '*';
    const rows = await db.rows(
      `SELECT ${list} FROM ${this.name}${where ? ` WHERE ${where}` : ''}${order ? ` ORDER BY ${order}` : ''} ${tail}`, params
    );
    return rows.map((row) => this.read(row));
  }

  async findOne(where, params, options) {
    return (await this.find(where, params, { ...options, tail: 'LIMIT 1' }))[0] || null;
  }

  get(id, options) {
    return this.findOne(`${this.column(this.key[0])} = $1`, [id], options);
  }

  async count(where, params = []) {
    return (await db.rows(`SELECT count(*) AS n FROM ${this.name}${where ? ` WHERE ${where}` : ''}`, params))[0].n;
  }

  async exists(where, params = []) {
    return (await db.rows(`SELECT 1 FROM ${this.name}${where ? ` WHERE ${where}` : ''} LIMIT 1`, params)).length > 0;
  }

  prepare(doc) {
    const full = { ...doc };
    if (this.columns.has('_id') && !full._id) full._id = db.newId();
    for (const [field, value] of Object.entries(this.defaults)) {
      if (full[field] === undefined) full[field] = typeof value === 'function' ? value() : value;
    }
    return full;
  }

  // Returns the saved object. `conflict` is SQL after ON CONFLICT; null if nothing was added.
  async insert(doc, { conflict } = {}) {
    const full = this.prepare(doc);
    const fields = [...this.columns.keys()].filter((f) => full[f] !== undefined && full[f] !== null);
    const [row] = await db.rows(
      `INSERT INTO ${this.name} (${fields.map((f) => this.column(f)).join(', ')})
       VALUES (${fields.map((f, i) => `$${i + 1}`).join(', ')})${conflict ? ` ON CONFLICT ${conflict}` : ''} RETURNING *`,
      fields.map((f) => this.value(f, full[f]))
    );
    return row ? this.read(row) : null;
  }

  // Sets the given properties (null or undefined empties one) on every row matching `where`,
  // and returns the rows as they are now
  async update(where, params, patch) {
    const fields = Object.keys(patch);
    const sets = fields.map((f, i) => `${this.column(f)} = $${params.length + i + 1}`).join(', ');
    const rows = await db.rows(
      `UPDATE ${this.name} SET ${sets}${where ? ` WHERE ${where}` : ''} RETURNING *`,
      [...params, ...fields.map((f) => this.value(f, patch[f]))]
    );
    return rows.map((row) => this.read(row));
  }

  updateById(id, patch) {
    return this.update(`${this.column(this.key[0])} = $1`, [id], patch);
  }

  // Writes back an object that was read and then changed
  async save(doc) {
    const patch = {};
    for (const field of this.columns.keys()) if (!this.key.includes(field)) patch[field] = doc[field];
    const where = this.key.map((f, i) => `${this.column(f)} = $${i + 1}`).join(' AND ');
    const saved = await this.update(where, this.key.map((f) => doc[f]), patch);
    if (!saved.length) throw new Error(`${this.name} row to save was not found`);
    return doc;
  }

  async delete(where, params = []) {
    return (await db.query(`DELETE FROM ${this.name}${where ? ` WHERE ${where}` : ''}`, params)).rowCount;
  }
}

module.exports = Table;
