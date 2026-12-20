// api/upload.js
const crypto = require('crypto');
const { obfuscate } = require('../lib/obfuscator');
const { generateLoader } = require('./loader');

function createUploadHandler(db, apiBase) {
  return (req, res) => {
    const source = req.body && req.body.source;
    if (!source || typeof source !== 'string') {
      return res.status(400).json({ error: 'missing source' });
    }

    const payloadId = crypto.randomBytes(8).toString('hex');
    const token = crypto.randomBytes(16).toString('hex');

    const obfuscated = obfuscate(source);

    db.set(payloadId, {
      payload: obfuscated,
      token,
      expires: Date.now() + 5 * 60 * 1000, // 5 min
    });

    const loader = generateLoader({ payloadId, token, apiBase });

    res.json({ payloadId, loader });
  };
}

module.exports = { createUploadHandler };
