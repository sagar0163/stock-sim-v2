// The payment provider. Only a test provider exists: no real money moves and no card details
// are handled. A real provider (Stripe, Razorpay) is added here by the owner, with live keys
// kept in the environment, and confirms payments through the signed webhook.
const crypto = require('crypto');
const { HttpError } = require('../utils/errors');

const mode = () => process.env.PAYMENT_PROVIDER || 'test';

// The test confirmation button hands out game money for nothing, so it must be asked for,
// and it never works in production
const canSimulate = () => mode() === 'test' && process.env.ALLOW_TEST_PAYMENTS === 'true' &&
  process.env.NODE_ENV !== 'production';

const createPayment = async () => {
  if (mode() !== 'test') throw new HttpError(501, 'Real payments are not connected yet');
  return { id: `test_${crypto.randomUUID()}` };
};

// The provider signs what it sends with a secret shared with the game: HMAC-SHA256 of the raw body, in hex
const sign = (rawBody, secret) => crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

const verifyWebhook = (rawBody, signature) => {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503, 'Payment confirmations are not set up');
  if (typeof signature !== 'string' || !rawBody) throw new HttpError(401, 'Invalid signature');
  const expected = Buffer.from(sign(rawBody, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    throw new HttpError(401, 'Invalid signature');
  }
};

module.exports = { mode, canSimulate, createPayment, verifyWebhook, sign };
