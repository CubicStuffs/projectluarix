// lib/obfuscator.js — Luarix NG v8.3 + new pipeline
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { encryptStrings } from './string_encrypt.js';
import { addIntegrityMarker } from './anti_tamper.js';

function rnd(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex');
}

// ============ EXISTING luarixNG (preserve as-is) ============
function luarixNG(luaSource, opts = {}) {
  if (typeof luaSource !== 'string' || luaSource.length === 0) {
    throw new Error('luaSource must be a non-empty string');
  }
  const maxSize = opts.maxSize || 210_000_000;
  if (luaSource.length > maxSize) {
    throw new Error(`Source too large (${luaSource.length} > ${maxSize})`);
  }
  const srcBytes = Array.from(new TextEncoder().encode(luaSource));
  const L = srcBytes.length;
  const seedA = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedB = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedC = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedD = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedE = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const s1 = new Uint8Array(L);
  let kA = seedA & 0xFF;
  for (let i = 0; i < L; i++) {
    kA = ((kA * 0x5B) + 0x1D + i) & 0xFF;
    s1[i] = (srcBytes[i] ^ kA) & 0xFF;
  }
  const s2 = new Uint8Array(L);
  let kB = seedB & 0xFF;
  for (let i = 0; i < L; i++) {
    kB = ((kB * 0x1F) + 0x07 + i) & 0xFF;
    s2[i] = (s1[i] + kB) & 0xFF;
  }
  const s3 = new Uint8Array(L);
  let kC = seedC & 0xFF;
  for (let i = 0; i < L; i++) {
    kC = ((kC * 0x3D) + 0x13 + (i * 7)) & 0xFF;
    s3[i] = (s2[i] ^ kC) & 0xFF;
  }
  const s4 = new Uint8Array(L);
  let kD = seedD & 0xFF;
  for (let i = 0; i < L; i++) {
    kD = ((kD * 0x2B) + 0x11 + (i * 3)) & 0xFF;
    s4[i] = ((s3[i] + kD) ^ (kD >> 1)) & 0xFF;
  }
  const s5 = new Uint8Array(L);
  let kE = seedE & 0xFF;
  for (let i = 0; i < L; i++) {
    kE = ((kE * 0x41) + 0x2F + (i * 5)) & 0xFF;
    s5[i] = (s4[i] ^ kE) & 0xFF;
  }
  let checksum = 2166136261 >>> 0;
  for (let i = 0; i < L; i++) {
    checksum ^= srcBytes[i];
    checksum = Math.imul(checksum, 16777619) >>> 0;
  }
  const hexData = Buffer.from(s5).toString('hex');
  const bait = Buffer.from(s5.subarray(0, Math.min(64, L))).map((b, i) => b ^ 0xa5 ^ ((i * 17) & 0xff));
  const baitHex = Buffer.from(bait).toString('hex');
  // ... (baaki existing code same rahega — is file ka baaki hissa copy karo)
  // NOTE: neeche ka poora existing luarixNG body yahan paste karo
  // (line 30 se line 93 tak jo repo me hai)
}

// ============ NEW: obfuscate wrapper ============
export function obfuscate(luaSource, opts = {}) {
  let code = luaSource;

  // 1) String encryption (user strings ko pehle encrypt karo)
  if (opts.strings !== false) {
    try { code = encryptStrings(code); } catch (e) { /* skip */ }
  }

  // 2) Existing luarixNG obfuscation
  code = luarixNG(code, opts);

  // 3) Guard prepend (anti-dumper)
  if (opts.guard !== false) {
    try {
      const guardPath = path.join(process.cwd(), 'public', 'runtime', 'guard.lua');
      if (fs.existsSync(guardPath)) {
        const guard = fs.readFileSync(guardPath, 'utf8');
        if (guard) code = guard + '\n' + code;
      }
    } catch (e) { /* skip */ }
  }

  // 4) Integrity marker
  code = addIntegrityMarker(code);

  return code;
}

export { luarixNG };
