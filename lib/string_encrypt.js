// lib/string_encrypt.js
const crypto = require('crypto');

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
    const bytes = [];
    for (let i = 0; i < raw.length; i++) {
      bytes.push(raw.charCodeAt(i) ^ key ^ ((i * 37 + salt) & 0xFF));
    }
    const id = idx++;
    encrypted.push({ id, bytes });
    return `${prefix}_${id}`;
  });

  if (encrypted.length === 0) return source;

  let helper =
    `local function ${prefix}_d(t)\n` +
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
