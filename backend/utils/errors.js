// An error whose message is safe to show to the player
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

// Express 4 does not catch rejected promises on its own
const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const errorHandler = (error, req, res, next) => { // eslint-disable-line no-unused-vars
  if (error instanceof HttpError) {
    return res.status(error.status).json({ message: error.message });
  }
  if (error instanceof URIError) {
    return res.status(400).json({ message: 'The address is not valid' });
  }
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Request body is not valid JSON' });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Request body is too large' });
  }
  // PostgreSQL error codes. 22: a value the database cannot take; 23514: it breaks a rule
  const code = typeof error.code === 'string' ? error.code : '';
  if (/^22[0-9A-Z]{3}$/.test(code) || code === '23514') {
    return res.status(400).json({ message: 'Invalid input' });
  }
  if (code === '23505') {
    return res.status(409).json({ message: 'That already exists' });
  }
  // A transaction was rolled back because other changes to the account kept winning
  if (code === '40001' || code === '40P01') {
    return res.status(409).json({ message: 'System busy, please try again' });
  }
  console.error(`${req.method} ${req.originalUrl} failed:`, error);
  return res.status(500).json({ message: 'Something went wrong. Please try again.' });
};

module.exports = { HttpError, asyncHandler, errorHandler };
