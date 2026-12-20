// lib/anti_tamper.js
const crypto = require('crypto');

function addIntegrityMarker(luaCode) {
  const hash = crypto.createHash('sha256').update(luaCode).digest('hex');
  return `--INTEG:${hash}\n` + luaCode;
}

function verifyIntegrity(luaCode, expectedHash) {
  const actual = crypto.createHash('sha256').update(luaCode).digest('hex');
  return actual === expectedHash;
}

module.exports = { addIntegrityMarker, verifyIntegrity };
