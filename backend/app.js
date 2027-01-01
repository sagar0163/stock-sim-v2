const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const db = require('./db');
const security = require('./middleware/security');
const compression = require('./middleware/compression');
const economy = require('./services/economyService');
const marketSimulator = require('./services/marketSimulator');
const { errorHandler } = require('./utils/errors');

const FRONTEND_DIR = path.join(__dirname, '../frontend');

const createApp = () => {
  const app = express();
  app.disable('x-powered-by');
  // Set TRUST_PROXY to the number of proxies in front of the app, so limits apply per visitor
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));

  app.use(security.headers());

  // The web app
  const vueDir = path.dirname(require.resolve('vue/package.json'));
  const vueFile = 'dist/vue.global.prod.js';
  const files = new Map(fs.readdirSync(FRONTEND_DIR).map((name) => [`/${name}`, path.join(FRONTEND_DIR, name)]));
  files.set('/', path.join(FRONTEND_DIR, 'index.html'));
  files.set('/vendor/vue.js', path.join(vueDir, vueFile));
  app.use(compression.staticFiles(files));
  // For browsers that ask for nothing compressed. The folder is given as the root, so that a
  // dot in its path (a hidden folder) does not stop the file being sent.
  app.get('/vendor/vue.js', (req, res) => res.sendFile(vueFile, { root: vueDir }));
  app.use(express.static(FRONTEND_DIR));

  // The API
  const api = express.Router();
  api.use(cors({ origin: security.allowedOrigins() }));
  api.use(security.apiLimiter());
  api.use(compression.json);
  // The raw body is kept so that the payment provider's signature can be checked
  api.use(express.json({ limit: '10kb', verify: (req, res, buf) => { req.rawBody = buf; } }));
  api.use((req, res, next) => {
    req.body = req.body || {};
    next();
  });

  api.get('/health', async (req, res) => {
    const connected = await db.ping();
    const sound = !economy.problem;
    const moving = !marketSimulator.stalled();
    res.status(connected && sound && moving ? 200 : 503).json({
      status: connected && sound && moving ? 'ok' : 'unavailable',
      database: connected ? 'connected' : 'disconnected',
      economy: sound ? 'balanced' : 'unbalanced',
      market: moving ? 'running' : 'stalled',
      timestamp: new Date().toISOString()
    });
  });

  api.use('/auth', require('./routes/auth'));
  api.use('/stocks', require('./routes/stocks'));
  api.use('/portfolio', require('./routes/portfolio'));
  api.use('/orders', require('./routes/orders'));
  api.use('/short', require('./routes/short'));
  api.use('/watchlist', require('./routes/watchlist'));
  api.use('/transactions', require('./routes/transactions'));
  api.use('/leaderboard', require('./routes/leaderboard'));
  api.use('/market', require('./routes/market'));
  api.use('/recharge', require('./routes/recharge'));
  api.use('/bank', require('./routes/bank'));
  api.use('/lessons', require('./routes/lessons'));
  api.use('/account', require('./routes/account'));
  api.use((req, res) => res.status(404).json({ message: 'Not found' }));

  app.use('/api', api);
  app.use(errorHandler);
  return app;
};

module.exports = createApp;
