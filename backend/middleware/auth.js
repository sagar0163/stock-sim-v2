const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { HttpError, asyncHandler } = require('../utils/errors');

const auth = asyncHandler(async (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) {
    throw new HttpError(401, 'No token, authorization denied');
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    throw new HttpError(401, 'Token is not valid');
  }

  // The account may have been removed since the token was issued
  if (!(await User.table.exists('id = $1', [String(decoded.id)]))) {
    throw new HttpError(401, 'Account no longer exists');
  }

  req.user = decoded;
  next();
});

// Use after auth. The role is read from the database so that revoking it takes effect at once.
const requireAdmin = asyncHandler(async (req, res, next) => {
  const user = await User.row(req.user.id, { fields: ['role'] });
  if (user?.role !== 'admin') {
    throw new HttpError(403, 'Administrator access required');
  }
  next();
});

const generateToken = (userId) => {
  return jwt.sign({ id: userId }, process.env.JWT_SECRET, { expiresIn: '7d', algorithm: 'HS256' });
};

module.exports = { auth, requireAdmin, generateToken };
