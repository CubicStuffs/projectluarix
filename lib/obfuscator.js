// lib/obfuscator.js
const fs = require('fs');
const path = require('path');
const { encryptStrings } = require('./string_encrypt');
const { flatten } = require('./cff');
const { addIntegrityMarker } = require('./anti_tamper');

let _guardCache = null;
function loadGuard() {
  if (_guardCache !== null) return _guardCache;
  try {
    const p = path.join(__dirname, '..', 'public', 'runtime', 'guard.lua');
    _guardCache = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  } catch (e) {
    _guardCache = '';
  }
  return _guardCache;
}

function obfuscate(source, options = {}) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('obfuscate: source must be a non-empty string');
  }

  let body = source;

  // 1) CFF (sirf straight-line code pe safe)
  if (options.cff !== false) {
    try { body = flatten(body); } catch (e) { /* skip if breaks */ }
  }

  // 2) Guard prepend
  if (options.guard !== false) {
    const guard = loadGuard();
    if (guard) body = guard + '\n' + body;
  }

  // 3) String encryption (polymorphic)
  if (options.strings !== false) {
    body = encryptStrings(body);
  }

  // 4) Wrap in IIFE agar already function nahi hai
  const isFunc = /^\s*\(?\s*function\b/.test(body);
  if (!isFunc) {
    body = `(function()\n${body}\nend)()`;
  }

  // 5) Integrity marker
  body = addIntegrityMarker(body);

  return body;
}

module.exports = { obfuscate };
