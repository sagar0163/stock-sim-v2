const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');

const number = (name, fallback) => Number(process.env[name]) || fallback;

// Pages and sockets from other sites are refused unless listed in CORS_ORIGINS
const allowedOrigins = () =>
  (process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);

const limiter = (options) => rateLimit({
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many requests. Please wait a few minutes and try again.' },
  ...options
});

// Checking a password is slow on purpose, so sign-ins that succeed are limited too, far more loosely
const loginLimiter = () => limiter({
  windowMs: 15 * 60 * 1000,
  limit: () => number('LOGIN_RATE_LIMIT', 100)
});

// Only failed attempts count, so normal sign-ins are never blocked
const authLimiter = () => limiter({
  windowMs: 15 * 60 * 1000,
  limit: () => number('AUTH_RATE_LIMIT', 20),
  skipSuccessfulRequests: true
});

// Every new account is given starting money, so successful sign-ups are counted too
const registerLimiter = () => limiter({
  windowMs: 60 * 60 * 1000,
  limit: () => number('REGISTER_RATE_LIMIT', 10)
});

const apiLimiter = () => limiter({
  windowMs: 60 * 1000,
  limit: () => number('API_RATE_LIMIT', 600)
});

const headers = () => helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      // Vue compiles the page's template in the browser, which needs eval
      scriptSrc: ["'self'", "'unsafe-eval'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  // The app is often run over plain HTTP on a local network
  strictTransportSecurity: false
});

module.exports = { allowedOrigins, loginLimiter, authLimiter, registerLimiter, apiLimiter, headers };
