const mongoose = require('mongoose');
const { HttpError } = require('./errors');
const { MAX_ORDER_QUANTITY } = require('../config/game');

const fail = (message) => {
  throw new HttpError(400, message);
};

// Query strings can arrive as arrays or objects, which must not reach a database query
const text = (value, name, { max = 100, min = 1 } = {}) => {
  if (typeof value !== 'string') fail(`${name} is required`);
  const trimmed = value.trim();
  if (trimmed.length < min) fail(min === 1 ? `${name} is required` : `${name} must be at least ${min} characters`);
  if (trimmed.length > max) fail(`${name} must be at most ${max} characters`);
  return trimmed;
};

const optionalText = (value, name, options) =>
  (value === undefined || value === '' ? undefined : text(value, name, options));

const username = (value) => {
  const name = text(value, 'Username', { min: 3, max: 20 });
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) fail('Username can use letters, numbers, dots, dashes and underscores');
  return name;
};

const email = (value) => {
  const address = text(value, 'Email', { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) fail('Enter a valid email address');
  return address;
};

const newPassword = (value) => {
  if (typeof value !== 'string' || value.length < 8) fail('Password must be at least 8 characters');
  // bcrypt ignores everything after 72 bytes
  if (Buffer.byteLength(value) > 72) fail('Password is too long (72 bytes at most)');
  return value;
};

const symbol = (value) => {
  const code = text(value, 'Symbol', { max: 12 }).toUpperCase();
  if (!/^[A-Z0-9.-]+$/.test(code)) fail('Invalid symbol');
  return code;
};

const quantity = (value) => {
  if (!Number.isInteger(value) || value < 1 || value > MAX_ORDER_QUANTITY) {
    fail(`Quantity must be a whole number from 1 to ${MAX_ORDER_QUANTITY.toLocaleString('en-US')}`);
  }
  return value;
};

const integer = (value, name, { min, max, fallback }) => {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    fail(`${name} must be a whole number from ${min} to ${max}`);
  }
  return number;
};

const oneOf = (value, name, allowed, fallback) => {
  if (value === undefined || value === '') return fallback;
  if (!allowed.includes(value)) fail(`${name} must be one of: ${allowed.join(', ')}`);
  return value;
};

const date = (value, name) => {
  if (value === undefined || value === '') return undefined;
  const parsed = new Date(typeof value === 'string' ? value : NaN);
  if (Number.isNaN(parsed.getTime())) fail(`${name} is not a valid date`);
  return parsed;
};

const objectId = (value) => {
  if (!mongoose.isValidObjectId(value)) fail('Invalid id');
  return value;
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = {
  fail, text, optionalText, username, email, newPassword, symbol, quantity,
  integer, oneOf, date, objectId, escapeRegex
};
