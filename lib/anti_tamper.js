// lib/anti_tamper.js
import crypto from 'crypto';

export function addIntegrityMarker(luaCode) {
  const hash = crypto.createHash('sha256').update(luaCode).digest('hex');
  return `--INTEG:${hash}\n` + luaCode;
}

export function verifyIntegrity(luaCode, expectedHash) {
  const actual = crypto.createHash('sha256').update(luaCode).digest('hex');
  return actual === expectedHash;
}
