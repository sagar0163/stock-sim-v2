// Sends the web app and larger API answers compressed, using only what Node brings with it
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');

const ENCODERS = {
  // Files are compressed once and kept, so they can take the slowest, smallest setting
  br: promisify(zlib.brotliCompress),
  gzip: promisify(zlib.gzip)
};

// Below this an answer fits in one packet either way
const MIN_BYTES = 1024;

const encodingFor = (req) => req.acceptsEncodings(['br', 'gzip', 'identity']);

// `files` maps a URL path to a file. Requests it cannot answer are left to the next handler.
const staticFiles = (files) => {
  const cache = new Map();

  const load = async (file, encoding) => {
    const { mtimeMs } = await fs.promises.stat(file);
    const key = `${encoding} ${file}`;
    const kept = cache.get(key);
    if (kept?.mtimeMs === mtimeMs) return kept.body;
    const body = fs.promises.readFile(file).then(ENCODERS[encoding]);
    cache.set(key, { mtimeMs, body });
    body.catch(() => cache.delete(key));
    return body;
  };

  return async (req, res, next) => {
    const file = files.get(req.path);
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
    res.vary('Accept-Encoding');
    const encoding = encodingFor(req);
    if (!ENCODERS[encoding]) return next();
    const body = await load(file, encoding);
    res.type(path.extname(file));
    res.set({ 'Content-Encoding': encoding, 'Cache-Control': 'public, max-age=0' });
    // Adds an ETag and answers 304 when the browser already has this version
    res.send(body);
  };
};

// Compresses large JSON answers. Fast settings: these are made afresh for every request.
const json = (req, res, next) => {
  const plain = res.json.bind(res);
  res.json = (value) => {
    const text = JSON.stringify(value);
    if (text === undefined || text.length < MIN_BYTES) return plain(value);
    res.vary('Accept-Encoding');
    if (req.acceptsEncodings(['gzip', 'identity']) !== 'gzip') return plain(value);
    res.type('json');
    zlib.gzip(text, { level: 4 }, (error, body) => {
      if (error) return plain(value);
      res.set('Content-Encoding', 'gzip');
      res.send(body);
    });
    return res;
  };
  next();
};

module.exports = { staticFiles, json };
