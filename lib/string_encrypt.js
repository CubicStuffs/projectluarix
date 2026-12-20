// lib/string_encrypt.js
const crypto = require('crypto');

const _enc = new TextEncoder(); // UTF-8 encoder — emoji safe

function encryptStrings(source) {
  const key = crypto.randomBytes(1)[0];
  const salt = crypto.randomBytes(1)[0];
  const prefix = '_S' + crypto.randomBytes(3).toString('hex');
  const encrypted = [];
  let idx = 0;

  const re = /(["'])((?:\\.|(?!\1)[^\\])*)\1/g;
  const body = source.replace(re, (match, quote, content) => {
    const raw = content
      .replace(/\\n/g, '\n').replace(/\\t/g, '\t')
      .replace(/\\"/g, '"').replace(/\\'/g, "'")
      .replace(/\\\\/g, '\\');
    // UTF-8 bytes — emoji correctly handle hote hain
    const bytes = [..._enc.encode(raw)];
    if (bytes.length === 0) {
      encrypted.push({ id: idx, bytes: [] });
      return `${prefix}_${idx++}`;
    }
    const enc = [];
    for (let i = 0; i < bytes.length; i++) {
      enc.push(bytes[i] ^ key ^ ((i * 37 + salt) & 0xFF));
    }
    const id = idx++;
    encrypted.push({ id, bytes: enc });
    return `${prefix}_${id}`;
  });

  if (encrypted.length === 0) return source;

  let helper =
    `local function ${prefix}_d(t)\n` +
    `  if #t == 0 then return "" end\n` +
    `  local s, c = {}, string.char\n` +
    `  local bxor = (bit32 and bit32.bxor) or function(a, b)\n` +
    `    local r, p = 0, 1\n` +
    `    while a > 0 or b > 0 do\n` +
    `      if a % 2 ~= b % 2 then r = r + p end\n` +
    `      a, b, p = math.floor(a / 2), math.floor(b / 2), p * 2\n` +
    `    end\n` +
    `    return r\n` +
    `  end\n` +
    `  for i = 1, #t do\n` +
    `    local b = bxor(t[i], ${key})\n` +
    `    b = bxor(b, (${salt} + (i - 1) * 37) % 256)\n` +
    `    s[i] = c(b)\n` +
    `  end\n` +
    `  return table.concat(s)\n` +
    `end\n`;

  let decl = '';
  for (const e of encrypted) {
    decl += `local ${prefix}_${e.id} = ${prefix}_d({${e.bytes.join(',')}})\n`;
  }

  return helper + decl + '\n' + body;
}

module.exports = { encryptStrings };
